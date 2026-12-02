// Storage adapter (Req 12.1, 12.13, 12.17, 12.18, 12.19, 14.12).
// The UI talks to this interface only. The API version maps wire projects to domain types, turns HTTP
// failures into typed errors, and never returns a document that fails validateDocument.
import type { ProjectDocument, StoredProject } from '../domain/types';
import { validateDocument } from '../domain/validation';
import { AuthExpiredError, getApiClient, type ApiClient } from './client';
import type { components } from './generated/schema';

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

export interface StorageAdapter {
  list(page: number, pageSize: number): Promise<Page<ProjectSummary>>;
  get(id: string): Promise<StoredProject>;
  create(name: string, doc: ProjectDocument): Promise<StoredProject>;
  /** 409 revision_conflict -> ConflictError */
  save(id: string, doc: ProjectDocument, expectedRevision: number): Promise<StoredProject>;
  rename(id: string, name: string, expectedRevision: number): Promise<StoredProject>;
  duplicate(id: string): Promise<StoredProject>;
  remove(id: string): Promise<void>;
}

// ---- Typed errors ----------------------------------------------------------------------------

export class StorageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StorageError';
  }
}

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

export class NotFoundError extends StorageError {
  constructor(message = 'Project not found.') {
    super(message);
    this.name = 'NotFoundError';
  }
}

/** The server could not be reached. The UI shows "saving unavailable". */
export class NetworkError extends StorageError {
  constructor(message = 'Saving unavailable. Check your connection.') {
    super(message);
    this.name = 'NetworkError';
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

/** Any other non-success answer (422, 413, 5xx...). */
export class ApiRequestError extends StorageError {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'ApiRequestError';
    this.status = status;
    this.code = code;
  }
}

// ---- Mapping and validation -------------------------------------------------------------------

type WireProject = components['schemas']['StoredProject'];

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null;
}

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

function errorCode(body: unknown): { code: string; message: string } {
  const e = isRecord(body) && isRecord(body.error) ? body.error : null;
  return {
    code: e && typeof e.code === 'string' ? e.code : 'unknown',
    message: e && typeof e.message === 'string' ? e.message : 'The server could not complete the request.',
  };
}

interface Result<T> {
  data?: T;
  error?: unknown;
  response: Response;
}

/** Runs a request, mapping thrown fetch failures and HTTP errors to typed errors. */
async function call<T>(run: () => Promise<Result<T>>): Promise<T | undefined> {
  let res: Result<T>;
  try {
    res = await run();
  } catch (e) {
    if (e instanceof AuthExpiredError) throw e;
    throw new NetworkError();
  }
  const { status } = res.response;
  if (status >= 200 && status < 300) return res.data;
  const { code, message } = errorCode(res.error);
  if (status === 404) throw new NotFoundError();
  if (status === 409) {
    if (code === 'name_conflict') throw new NameConflictError();
    if (code === 'revision_conflict') throw new ConflictError();
  }
  if (status === 401) throw new AuthExpiredError();
  throw new ApiRequestError(status, code, message);
}

function need<T>(data: T | undefined): T {
  if (data === undefined) throw new ApiRequestError(500, 'empty_response', 'The server sent an empty answer.');
  return data;
}

// ---- Adapter ----------------------------------------------------------------------------------

export class ApiStorageAdapter implements StorageAdapter {
  private readonly getClient: () => ApiClient;

  constructor(client?: ApiClient) {
    this.getClient = client ? () => client : getApiClient;
  }

  async list(page: number, pageSize: number): Promise<Page<ProjectSummary>> {
    const api = this.getClient();
    const data = need(await call(() => api.GET('/api/v1/projects', { params: { query: { page, pageSize } } })));
    return {
      items: data.items.map((p) => ({ id: p.id, name: p.name, revision: p.revision, updatedAt: p.updatedAt })),
      total: data.total,
      page: data.page,
      pageSize: data.pageSize,
    };
  }

  async get(id: string): Promise<StoredProject> {
    const api = this.getClient();
    const data = need(await call(() => api.GET('/api/v1/projects/{project_id}', { params: { path: { project_id: id } } })));
    return toStoredProject(data);
  }

  async create(name: string, doc: ProjectDocument): Promise<StoredProject> {
    const api = this.getClient();
    const data = need(
      await call(() => api.POST('/api/v1/projects', { body: { name, document: doc as WireProject['document'] } })),
    );
    return toStoredProject(data);
  }

  async save(id: string, doc: ProjectDocument, expectedRevision: number): Promise<StoredProject> {
    const api = this.getClient();
    const data = need(
      await call(() =>
        api.PUT('/api/v1/projects/{project_id}', {
          params: { path: { project_id: id } },
          body: { document: doc as WireProject['document'], expectedRevision },
        }),
      ),
    );
    return toStoredProject(data);
  }

  async rename(id: string, name: string, expectedRevision: number): Promise<StoredProject> {
    const api = this.getClient();
    const data = need(
      await call(() =>
        api.PATCH('/api/v1/projects/{project_id}', {
          params: { path: { project_id: id } },
          body: { name, expectedRevision },
        }),
      ),
    );
    return toStoredProject(data);
  }

  async duplicate(id: string): Promise<StoredProject> {
    const api = this.getClient();
    const data = need(
      await call(() => api.POST('/api/v1/projects/{project_id}/duplicate', { params: { path: { project_id: id } } })),
    );
    return toStoredProject(data);
  }

  async remove(id: string): Promise<void> {
    const api = this.getClient();
    await call(() => api.DELETE('/api/v1/projects/{project_id}', { params: { path: { project_id: id } } }));
  }
}
