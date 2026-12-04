// Task 18.3: ApiStorageAdapter against a fake fetch (Req 12.2, 12.18, 12.19, 18.13).
// storageAdapter.test.ts already covers get/save/list/remove basics and the main error types, and
// features/projects/unreachable.test.ts covers the 2 s timeout on get. This file adds the request each
// remaining method sends, the error mapping for every method, the auth refresh paths through the
// adapter, and the timeout on save. The fake fetch is passed into the client, so nothing leaves the test.
// The "in-memory Project unchanged" checks live in features/projects/saveController.api.test.ts,
// because api/ may not import the store (dependency rules).
import { afterEach, describe, expect, it, vi, type Mock } from 'vitest';
import type { ProjectDocument } from '../domain/types';
import { AuthExpiredError, createApiClient } from './client';
import { STORAGE_TIMEOUT_MS } from './httpCall';
import {
  ApiRequestError,
  ApiStorageAdapter,
  ConflictError,
  InvalidDocumentError,
  NameConflictError,
  NetworkError,
  NotFoundError,
} from './storageAdapter';

const ID = '11111111-1111-4111-8111-111111111111';
const COPY_ID = '22222222-2222-4222-8222-222222222222';
const BASE = 'http://x';
const STAMP = '2025-01-01T00:00:00Z';

const steps = (on: number[]) => Array.from({ length: 16 }, (_, i) => on.includes(i));

/** A populated document with fixed ids: a drum track with steps and a bass track with notes. */
const doc = (bpm = 120): ProjectDocument => ({
  schemaVersion: 1,
  settings: { bpm, key: 9, scale: 'natural_minor', loop: { bars: 2, enabled: true } },
  tracks: [
    {
      id: 'd1',
      name: 'Drums',
      type: 'drums',
      voicePreset: 'drums',
      mixer: { volume: 0.9, mute: false, solo: false },
      notes: [],
      drumPattern: {
        stepCount: 16,
        steps: { kick: steps([0, 8]), snare: steps([4, 12]), closed_hat: steps([0, 2, 4, 6]), open_hat: steps([]) },
      },
    },
    {
      id: 'b1',
      name: 'Bass',
      type: 'bass',
      voicePreset: 'bass',
      mixer: { volume: 0.7, mute: true, solo: false },
      notes: [
        { id: 'n1', pitch: 45, startTick: 0, durationTick: 240, velocity: 100 },
        { id: 'n2', pitch: 52, startTick: 960, durationTick: 120, velocity: 80 },
      ],
    },
  ],
});

const wire = (document: unknown = doc(), revision = 1, name = 'Song', id = ID) => ({
  id,
  name,
  revision,
  createdAt: STAMP,
  updatedAt: STAMP,
  document,
});

const json = (status: number, body: unknown = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const errBody = (code: string, message = 'x') => ({ error: { code, message, requestId: 'r' } });

type FetchFn = (req: Request) => Promise<Response>;

/** A fake Supabase auth. The token can change between requests; refresh succeeds only if `refreshed` is set. */
function makeAuth(opts: { token?: string; refreshed?: string } = {}) {
  let token = opts.token ?? 'tok-1';
  return {
    getSession: vi.fn(async () => ({ data: { session: { access_token: token } } })),
    refreshSession: vi.fn(async () =>
      opts.refreshed
        ? { data: { session: { access_token: opts.refreshed } }, error: null }
        : { data: { session: null }, error: new Error('refresh failed') },
    ),
    signOut: vi.fn(async () => ({})),
    setToken(next: string) {
      token = next;
    },
  };
}

function setup(fetchFn: FetchFn, auth = makeAuth()) {
  const f: Mock<FetchFn> = vi.fn(fetchFn);
  const client = createApiClient({ baseUrl: BASE, auth: () => auth, fetch: f as unknown as typeof fetch });
  return { adapter: new ApiStorageAdapter(client), f, auth };
}

const sent = (f: Mock<FetchFn>, i = 0): Request => {
  const c = f.mock.calls[i];
  if (!c) throw new Error(`no request #${i}`);
  return c[0];
};

type Call = (a: ApiStorageAdapter) => Promise<unknown>;
const METHODS: Record<string, Call> = {
  list: (a) => a.list(1, 20),
  get: (a) => a.get(ID),
  create: (a) => a.create('Song', doc()),
  save: (a) => a.save(ID, doc(), 1),
  rename: (a) => a.rename(ID, 'New name', 1),
  duplicate: (a) => a.duplicate(ID),
  remove: (a) => a.remove(ID),
};
const ALL = Object.keys(METHODS);
const BY_ID = ['get', 'save', 'rename', 'duplicate', 'remove'];
const RETURNS_PROJECT = ['create', 'save', 'rename', 'duplicate'];

async function failure(name: string, fetchFn: FetchFn, auth = makeAuth()) {
  const { adapter, f } = setup(fetchFn, auth);
  const err = await METHODS[name]!(adapter).then(
    () => new Error(`${name} resolved but should have failed`),
    (e: unknown) => e,
  );
  return { err, f };
}

describe('ApiStorageAdapter requests and results', () => {
  it('create POSTs the name and the document and returns the stored project', async () => {
    const { adapter, f } = setup(async () => json(201, wire(doc(), 1)));
    const p = await adapter.create('Song', doc());
    expect(p).toEqual({ id: ID, name: 'Song', revision: 1, createdAt: STAMP, updatedAt: STAMP, document: doc() });
    const req = sent(f);
    expect(req.method).toBe('POST');
    expect(req.url).toBe(`${BASE}/api/v1/projects`);
    expect(await req.json()).toEqual({ name: 'Song', document: doc() });
  });

  it('rename PATCHes the new name with the expected revision and returns the new revision', async () => {
    const { adapter, f } = setup(async () => json(200, wire(doc(), 6, 'New name')));
    const p = await adapter.rename(ID, 'New name', 5);
    expect(p).toMatchObject({ id: ID, name: 'New name', revision: 6 });
    expect(p.document).toEqual(doc());
    const req = sent(f);
    expect(req.method).toBe('PATCH');
    expect(req.url).toBe(`${BASE}/api/v1/projects/${ID}`);
    expect(await req.json()).toEqual({ name: 'New name', expectedRevision: 5 });
  });

  it('duplicate POSTs to /duplicate and returns the copy with its own id and the same content', async () => {
    const { adapter, f } = setup(async () => json(201, wire(doc(), 1, 'Song (copy)', COPY_ID)));
    const p = await adapter.duplicate(ID);
    expect(p).toMatchObject({ id: COPY_ID, name: 'Song (copy)', revision: 1 });
    expect(p.document).toEqual(doc());
    const req = sent(f);
    expect(req.method).toBe('POST');
    expect(req.url).toBe(`${BASE}/api/v1/projects/${ID}/duplicate`);
  });

  it('remove sends DELETE for the project id', async () => {
    const { adapter, f } = setup(async () => new Response(null, { status: 204 }));
    await adapter.remove(ID);
    expect(sent(f).method).toBe('DELETE');
    expect(sent(f).url).toBe(`${BASE}/api/v1/projects/${ID}`);
  });

  it('save PUTs the whole document with the expected revision', async () => {
    const { adapter, f } = setup(async () => json(200, wire(doc(130), 8)));
    const p = await adapter.save(ID, doc(130), 7);
    expect(p.revision).toBe(8);
    expect(p.document).toEqual(doc(130));
    expect(await sent(f).json()).toEqual({ document: doc(130), expectedRevision: 7 });
  });

  it('reads the current token from the auth client on every request and keeps no copy (Req 12.19)', async () => {
    const auth = makeAuth({ token: 'tok-1' });
    const { adapter, f } = setup(async (req) => json(200, wire(doc(), req.method === 'PUT' ? 2 : 1)), auth);
    await adapter.get(ID);
    auth.setToken('tok-2');
    await adapter.save(ID, doc(), 1);
    expect(sent(f, 0).headers.get('Authorization')).toBe('Bearer tok-1');
    expect(sent(f, 1).headers.get('Authorization')).toBe('Bearer tok-2');
    expect(auth.getSession).toHaveBeenCalledTimes(2);
  });
});

describe('ApiStorageAdapter failures', () => {
  afterEach(() => vi.useRealTimers());

  it.each(ALL)('%s: a fetch that fails -> NetworkError', async (name) => {
    const { err } = await failure(name, async () => Promise.reject(new TypeError('Failed to fetch')));
    expect(err).toBeInstanceOf(NetworkError);
  });

  it.each(ALL)('%s: 401 and a failed refresh -> AuthExpiredError, no retry', async (name) => {
    const auth = makeAuth();
    const { err, f } = await failure(name, async () => json(401, errBody('unauthorized')), auth);
    expect(err).toBeInstanceOf(AuthExpiredError);
    expect(f).toHaveBeenCalledTimes(1);
    expect(auth.refreshSession).toHaveBeenCalledTimes(1);
    expect(auth.signOut).toHaveBeenCalledTimes(1);
  });

  it.each(BY_ID)('%s: 404 -> NotFoundError', async (name) => {
    const { err } = await failure(name, async () => json(404, errBody('not_found')));
    expect(err).toBeInstanceOf(NotFoundError);
  });

  it.each(ALL)('%s: 500 -> ApiRequestError with the status and code', async (name) => {
    const { err } = await failure(name, async () => json(500, errBody('internal_error')));
    expect(err).toBeInstanceOf(ApiRequestError);
    expect(err).toMatchObject({ status: 500, code: 'internal_error' });
  });

  it.each([
    ['save', 'revision_conflict', 'ConflictError', ConflictError, NameConflictError],
    ['rename', 'revision_conflict', 'ConflictError', ConflictError, NameConflictError],
    ['create', 'name_conflict', 'NameConflictError', NameConflictError, ConflictError],
    ['rename', 'name_conflict', 'NameConflictError', NameConflictError, ConflictError],
  ] as const)('%s: 409 %s -> %s', async (name, code, _label, Expected, Other) => {
    const { err } = await failure(name, async () => json(409, errBody(code)));
    expect(err).toBeInstanceOf(Expected);
    expect(err).not.toBeInstanceOf(Other);
  });

  it('a 409 with another code is not treated as a revision conflict', async () => {
    const { err } = await failure('save', async () => json(409, errBody('conflict')));
    expect(err).toBeInstanceOf(ApiRequestError);
    expect(err).not.toBeInstanceOf(ConflictError);
    expect(err).toMatchObject({ status: 409, code: 'conflict' });
  });

  it('422 -> ApiRequestError carrying the server message that names the bad fields', async () => {
    const body = {
      error: {
        code: 'validation_error',
        message: 'Invalid request. Check these fields: name.',
        requestId: 'r',
        details: [{ field: 'name', message: 'String should have at most 100 characters' }],
      },
    };
    const { err } = await failure('rename', async () => json(422, body));
    expect(err).toBeInstanceOf(ApiRequestError);
    expect(err).toMatchObject({ status: 422, code: 'validation_error' });
    expect((err as ApiRequestError).message).toContain('name');
  });

  it('500 document_invalid on get keeps the code and the message naming the field', async () => {
    const message = "Stored project document is invalid at 'settings.bpm': out of range";
    const { err } = await failure('get', async () => json(500, errBody('document_invalid', message)));
    expect(err).toBeInstanceOf(ApiRequestError);
    expect(err).toMatchObject({ status: 500, code: 'document_invalid', message });
  });

  it('an error body that is not the envelope -> ApiRequestError with code "unknown"', async () => {
    const { err } = await failure('save', async () => new Response('<html>Bad gateway</html>', { status: 502 }));
    expect(err).toBeInstanceOf(ApiRequestError);
    expect(err).toMatchObject({ status: 502, code: 'unknown' });
  });

  it.each(RETURNS_PROJECT)('%s: a returned document that fails validation -> InvalidDocumentError', async (name) => {
    const { err } = await failure(name, async () => json(200, wire(doc(999))));
    expect(err).toBeInstanceOf(InvalidDocumentError);
    expect((err as InvalidDocumentError).field).toBe('settings.bpm');
  });

  it('save: 401, refresh ok, retry ok -> resolves; the retry has the new token and the same body', async () => {
    const auth = makeAuth({ token: 'old', refreshed: 'new' });
    const responses = [json(401, errBody('unauthorized')), json(200, wire(doc(), 2))];
    const { adapter, f } = setup(async () => responses.shift()!, auth);
    const p = await adapter.save(ID, doc(), 1);
    expect(p.revision).toBe(2);
    expect(f).toHaveBeenCalledTimes(2);
    expect(sent(f, 1).method).toBe('PUT');
    expect(sent(f, 1).headers.get('Authorization')).toBe('Bearer new');
    expect(await sent(f, 1).json()).toEqual({ document: doc(), expectedRevision: 1 });
    expect(auth.signOut).not.toHaveBeenCalled();
  });

  it('save: 401, refresh ok, retry 401 -> AuthExpiredError after one retry and a sign-out', async () => {
    const auth = makeAuth({ token: 'old', refreshed: 'new' });
    const { err, f } = await failure('save', async () => json(401, errBody('unauthorized')), auth);
    expect(err).toBeInstanceOf(AuthExpiredError);
    expect(f).toHaveBeenCalledTimes(2);
    expect(auth.refreshSession).toHaveBeenCalledTimes(1);
    expect(auth.signOut).toHaveBeenCalledTimes(1);
  });

  it('save: no answer within the storage timeout -> NetworkError and the request is aborted', async () => {
    vi.useFakeTimers();
    const { adapter, f } = setup(
      (req) =>
        new Promise<Response>((_, reject) => {
          req.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        }),
    );
    const result = adapter.save(ID, doc(), 1).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(STORAGE_TIMEOUT_MS);
    expect(await result).toBeInstanceOf(NetworkError);
    expect(sent(f).signal.aborted).toBe(true);
  });
});

describe('ApiStorageAdapter clears the home list cache', () => {
  const mutations: Array<[string, number]> = [
    ['create', 201],
    ['save', 200],
    ['rename', 200],
    ['duplicate', 201],
    ['remove', 204],
  ];
  it.each(mutations)('%s clears the saved recent list on success only', async (name, status) => {
    localStorage.setItem('loopmate:recent:u1', '{"savedAt":1,"items":[]}');
    const bad = setup(async () => json(500, errBody('server_error')));
    await METHODS[name]!(bad.adapter).catch(() => undefined);
    expect(localStorage.getItem('loopmate:recent:u1')).not.toBeNull();
    const ok = setup(async () => (status === 204 ? new Response(null, { status }) : json(status, wire())));
    await METHODS[name]!(ok.adapter);
    expect(localStorage.getItem('loopmate:recent:u1')).toBeNull();
  });
});
