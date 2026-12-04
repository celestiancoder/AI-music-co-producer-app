// Task 18.3 (Req 12.2, 12.18, 12.19): the save controller with the real ApiStorageAdapter and a fake
// fetch. When the adapter reports any failure, the in-memory Project, its revision and its unsaved-changes
// state stay exactly as they were. On success only the revision and the dirty flag change.
// The fake fetch is passed into the client, so no request leaves the test.
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { createApiClient, type AuthLike } from '../../api/client';
import { ApiStorageAdapter } from '../../api/storageAdapter';
import { createDemoDocument } from '../../domain/demoProject';
import type { ProjectDocument } from '../../domain/types';
import { loadProject, newProject, setBpm } from '../../store/actions';
import { getState, isDirty } from '../../store/projectStore';
import { createSaveController, type SavePhase } from './saveController';

const ID = '11111111-1111-4111-8111-111111111111';
const STAMP = '2025-01-01T00:00:00Z';

const json = (status: number, body: unknown = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const errBody = (code: string, message = 'x') => ({ error: { code, message, requestId: 'r' } });
const wire = (document: unknown, revision: number, name = 'Song') => ({
  id: ID,
  name,
  revision,
  createdAt: STAMP,
  updatedAt: STAMP,
  document,
});

/** The refresh always fails, so a 401 ends the session. */
const auth: AuthLike = {
  getSession: async () => ({ data: { session: { access_token: 't' } } }),
  refreshSession: async () => ({ data: { session: null }, error: new Error('refresh failed') }),
  signOut: async () => ({}),
};

type FetchFn = (req: Request) => Promise<Response>;

function controllerWith(fetchFn: FetchFn) {
  const f: Mock<FetchFn> = vi.fn(fetchFn);
  const client = createApiClient({ baseUrl: 'http://x', auth: () => auth, fetch: f as unknown as typeof fetch });
  return { controller: createSaveController(new ApiStorageAdapter(client)), f };
}

const sent = (f: Mock<FetchFn>, i = 0): Request => {
  const c = f.mock.calls[i];
  if (!c) throw new Error(`no request #${i}`);
  return c[0];
};

const invalidDoc = (): ProjectDocument => {
  const d = createDemoDocument();
  d.settings.bpm = 999;
  return d;
};

const validationBody = {
  error: {
    code: 'validation_error',
    message: 'Invalid request. Check these fields: document.settings.bpm.',
    requestId: 'r',
    details: [{ field: 'document.settings.bpm', message: 'out of range' }],
  },
};

// [label, expected save phase, expected authExpired, fake answer]
const SAVE_FAILURES: Array<[string, SavePhase, boolean, FetchFn]> = [
  ['409 revision_conflict', 'conflict', false, async () => json(409, errBody('revision_conflict'))],
  ['a network failure', 'unavailable', false, async () => Promise.reject(new TypeError('Failed to fetch'))],
  ['401 and a failed refresh', 'failed', true, async () => json(401, errBody('unauthorized'))],
  ['404', 'failed', false, async () => json(404, errBody('not_found'))],
  ['422', 'failed', false, async () => json(422, validationBody)],
  ['500', 'failed', false, async () => json(500, errBody('internal_error'))],
  ['an invalid returned document', 'failed', false, async () => json(200, wire(invalidDoc(), 4))],
];

describe('save through ApiStorageAdapter keeps the in-memory Project on failure', () => {
  beforeEach(() => {
    // A stored project at revision 3 with one unsaved edit.
    const loaded = loadProject({ id: ID, name: 'Song', revision: 3, createdAt: STAMP, updatedAt: STAMP, document: createDemoDocument() });
    expect(loaded.ok).toBe(true);
    expect(setBpm(getState().doc.settings.bpm === 100 ? 101 : 100).ok).toBe(true);
    expect(isDirty()).toBe(true);
  });

  it.each(SAVE_FAILURES)('save fails on %s: phase %s, Project unchanged and still unsaved', async (_label, phase, authExpired, respond) => {
    const before = getState();
    const localDoc = structuredClone(before.doc);
    const { controller, f } = controllerWith(respond);

    await controller.save();

    expect(controller.getSnapshot()).toMatchObject({ phase, authExpired });
    expect(getState()).toBe(before); // no store action ran
    expect(getState().doc).toEqual(localDoc);
    expect(getState().meta.revision).toBe(3);
    expect(isDirty()).toBe(true);
    // The PUT carried the local document and the local revision, so the server can refuse a stale save.
    expect(sent(f).method).toBe('PUT');
    expect(await sent(f).json()).toEqual({ document: localDoc, expectedRevision: 3 });
  });

  it('save succeeds: the document stays, the revision moves on and the Project is no longer unsaved', async () => {
    const before = getState();
    const { controller } = controllerWith(async () => json(200, wire(before.doc, 4)));

    await controller.save();

    expect(controller.getSnapshot().phase).toBe('idle');
    expect(getState().doc).toBe(before.doc);
    expect(getState().meta.revision).toBe(4);
    expect(isDirty()).toBe(false);
  });

  it('first save of a new project fails on 409 name_conflict: nothing changes and it stays unsaved', async () => {
    newProject();
    expect(setBpm(100).ok).toBe(true);
    const before = getState();
    const { controller, f } = controllerWith(async () => json(409, errBody('name_conflict')));

    await controller.save();

    expect(controller.getSnapshot().phase).toBe('failed');
    expect(controller.getSnapshot().message).toMatch(/already have a project with that name/);
    expect(getState()).toBe(before);
    expect(getState().meta.projectId).toBeNull();
    expect(isDirty()).toBe(true);
    expect(sent(f).method).toBe('POST');
  });
});

// [label, fake answer for GET]
const OPEN_FAILURES: Array<[string, FetchFn]> = [
  ['an invalid stored document', async () => json(200, wire(invalidDoc(), 9, 'Other'))],
  ['a newer schema version', async () => json(200, wire({ ...createDemoDocument(), schemaVersion: 2 }, 9, 'Other'))],
  ['500 document_invalid', async () => json(500, errBody('document_invalid', "invalid at 'settings.bpm'"))],
  ['404', async () => json(404, errBody('not_found'))],
  ['401 and a failed refresh', async () => json(401, errBody('unauthorized'))],
  ['a network failure', async () => Promise.reject(new TypeError('Failed to fetch'))],
];

describe('open through ApiStorageAdapter loads nothing on failure', () => {
  beforeEach(() => {
    loadProject({ id: ID, name: 'Song', revision: 3, createdAt: STAMP, updatedAt: STAMP, document: createDemoDocument() });
    setBpm(100);
  });

  it.each(OPEN_FAILURES)('open fails on %s: the current Project stays as it is', async (_label, respond) => {
    const before = getState();
    const { controller } = controllerWith(respond);

    expect(await controller.open('33333333-3333-4333-8333-333333333333')).toBe(false);

    expect(getState()).toBe(before);
    expect(controller.getSnapshot().message).not.toBeNull();
  });
});
