// Storage adapter (Req 12.1, 12.13, 12.17, 12.18, 12.19, 14.12).
// The UI talks to this interface only. The API version maps wire projects to domain types, turns HTTP
// failures into typed errors, and never returns a document that fails validateDocument.
import type { ProjectDocument, StoredProject } from '../domain/types';
import { validateDocument } from '../domain/validation';
import { getApiClient, type ApiClient } from './client';
import {
  ApiRequestError,
  NetworkError,
  NotFoundError,
  StorageError,
  STORAGE_TIMEOUT_MS,
  call as sharedCall,
  isRecord,
  need,
  type HttpFailure,
  type Result,
} from './httpCall';
import type { components } from './generated/schema';
import { clearAllRecentCaches } from './recentProjectsCache';

/** The newest document schema version this client understands (matches the store's SCHEMA_VERSION). */
export const SUPPORTED_SCHEMA_VERSION = 1;

export interface ProjectSummary {
  id: string;
  name: string;
  revision: number;
  updatedAt: string;
}

export interface Page<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

/** Read-only list calls may wait longer than the 2 s save limit (e.g. a cold server on the home page). */
export interface ListOptions {
  timeoutMs?: number;
}

export interface StorageAdapter {
  list(page: number, pageSize: number, options?: ListOptions): Promise<Page<ProjectSummary>>;
  get(id: string): Promise<StoredProject>;
  create(name: string, doc: ProjectDocument): Promise<StoredProject>;
  /** 409 revision_conflict -> ConflictError */
  save(id: string, doc: ProjectDocument, expectedRevision: number): Promise<StoredProject>;
  rename(id: string, name: string, expectedRevision: number): Promise<StoredProject>;
  duplicate(id: string): Promise<StoredProject>;
  remove(id: string): Promise<void>;
}

// ---- Typed errors ----------------------------------------------------------------------------

export { StorageError, NotFoundError, NetworkError, ApiRequestError };

/** The stored revision is newer than the one the client expected (409 revision_conflict). */
export class ConflictError extends StorageError {
  constructor(message = 'This project was changed somewhere else.') {
    super(message);
    this.name = 'ConflictError';
  }
}

/** Another project of this user already has that name (409 name_conflict). */
export class NameConflictError extends StorageError {
  constructor(message = 'You already have a project with that name.') {
    super(message);
    this.name = 'NameConflictError';
  }
}

/** The stored document is invalid or too new. `field` names the first bad field when known. */
export class InvalidDocumentError extends StorageError {
  readonly field?: string;
  constructor(message: string, field?: string) {
    super(message);
    this.name = 'InvalidDocumentError';
    this.field = field;
  }
}

// ---- Mapping and validation -------------------------------------------------------------------

type WireProject = components['schemas']['StoredProject'];

/** Checks the version and the whole document. Throws InvalidDocumentError, never returns a bad one. */
function checkDocument(raw: unknown): ProjectDocument {
  if (!isRecord(raw)) throw new InvalidDocumentError('The saved project is not a valid document.');
  const version = raw.schemaVersion;
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) {
    throw new InvalidDocumentError('The saved project has no valid schema version.', 'schemaVersion');
  }
  if (version > SUPPORTED_SCHEMA_VERSION) {
    throw new InvalidDocumentError(
      'This project was saved by a newer version of the app. Please reload the page to update.',
      'schemaVersion',
    );
  }
  if (!isRecord(raw.settings) || !Array.isArray(raw.tracks)) {
    throw new InvalidDocumentError('The saved project is missing settings or tracks.', isRecord(raw.settings) ? 'tracks' : 'settings');
  }
  const doc = raw as unknown as ProjectDocument;
  let problem;
  try {
    problem = validateDocument(doc);
  } catch {
    throw new InvalidDocumentError('The saved project has a malformed structure.');
  }
  if (problem) throw new InvalidDocumentError(problem.message, problem.field);
  return doc;
}

export function toStoredProject(wire: WireProject): StoredProject {
  return {
    id: wire.id,
    name: wire.name,
    revision: wire.revision,
    createdAt: wire.createdAt,
    updatedAt: wire.updatedAt,
    document: checkDocument(wire.document),
  };
}

/** Storage-specific 409 mapping for the shared call(). */
function storageFailure(f: HttpFailure): Error | undefined {
  if (f.status === 409 && f.code === 'name_conflict') return new NameConflictError();
  if (f.status === 409 && f.code === 'revision_conflict') return new ConflictError();
  return undefined;
}

function call<T>(
  run: (signal?: AbortSignal) => Promise<Result<T>>,
  timeoutMs: number = STORAGE_TIMEOUT_MS,
): Promise<T | undefined> {
  return sharedCall(run, storageFailure, timeoutMs);
}

// ---- Adapter ----------------------------------------------------------------------------------

export class ApiStorageAdapter implements StorageAdapter {
  private readonly getClient: () => ApiClient;

  constructor(client?: ApiClient) {
    this.getClient = client ? () => client : getApiClient;
  }

  async list(page: number, pageSize: number, options?: ListOptions): Promise<Page<ProjectSummary>> {
    const api = this.getClient();
    const data = need(
      await call(
        (signal) => api.GET('/api/v1/projects', { params: { query: { page, pageSize } }, signal }),
        options?.timeoutMs,
      ),
    );
    return {
      items: data.items.map((p) => ({ id: p.id, name: p.name, revision: p.revision, updatedAt: p.updatedAt })),
      total: data.total,
      page: data.page,
      pageSize: data.pageSize,
    };
  }

  async get(id: string): Promise<StoredProject> {
    const api = this.getClient();
    const data = need(await call((signal) => api.GET('/api/v1/projects/{project_id}', { params: { path: { project_id: id } }, signal })));
    return toStoredProject(data);
  }

  async create(name: string, doc: ProjectDocument): Promise<StoredProject> {
    const api = this.getClient();
    const data = need(
      await call((signal) => api.POST('/api/v1/projects', { body: { name, document: doc as WireProject['document'] }, signal })),
    );
    clearAllRecentCaches();
    return toStoredProject(data);
  }

  async save(id: string, doc: ProjectDocument, expectedRevision: number): Promise<StoredProject> {
    const api = this.getClient();
    const data = need(
      await call((signal) =>
        api.PUT('/api/v1/projects/{project_id}', {
          params: { path: { project_id: id } },
          body: { document: doc as WireProject['document'], expectedRevision },
          signal,
        }),
      ),
    );
    clearAllRecentCaches();
    return toStoredProject(data);
  }

  async rename(id: string, name: string, expectedRevision: number): Promise<StoredProject> {
    const api = this.getClient();
    const data = need(
      await call((signal) =>
        api.PATCH('/api/v1/projects/{project_id}', {
          params: { path: { project_id: id } },
          body: { name, expectedRevision },
          signal,
        }),
      ),
    );
    clearAllRecentCaches();
    return toStoredProject(data);
  }

  async duplicate(id: string): Promise<StoredProject> {
    const api = this.getClient();
    const data = need(
      await call((signal) => api.POST('/api/v1/projects/{project_id}/duplicate', { params: { path: { project_id: id } }, signal })),
    );
    clearAllRecentCaches();
    return toStoredProject(data);
  }

  async remove(id: string): Promise<void> {
    const api = this.getClient();
    await call((signal) => api.DELETE('/api/v1/projects/{project_id}', { params: { path: { project_id: id } }, signal }));
    clearAllRecentCaches();
  }
}
