// Req 12.1, 12.13, 12.17, 12.18, 12.19, 14.12: typed errors, validation on load, schema version check.
import { describe, expect, it, vi } from 'vitest';
import type { ProjectDocument } from '../domain/types';
import { AuthExpiredError, createApiClient, type AuthLike } from './client';
import {
  ApiStorageAdapter,
  ConflictError,
  InvalidDocumentError,
  NameConflictError,
  NetworkError,
  NotFoundError,
} from './storageAdapter';

const ID = '11111111-1111-4111-8111-111111111111';

const doc = (over: Partial<ProjectDocument> = {}): ProjectDocument => ({
  schemaVersion: 1,
  settings: { bpm: 120, key: 0, scale: 'major', loop: { bars: 4, enabled: true } },
  tracks: [
    {
      id: 't1',
      name: 'Bass',
      type: 'bass',
      voicePreset: 'bass',
      mixer: { volume: 0.8, mute: false, solo: false },
      notes: [{ id: 'n1', pitch: 40, startTick: 0, durationTick: 120, velocity: 90 }],
    },
  ],
  ...over,
});

const wire = (document: unknown = doc(), revision = 1) => ({
  id: ID,
  name: 'Song',
  revision,
  createdAt: '2025-01-01T00:00:00Z',
  updatedAt: '2025-01-01T00:00:00Z',
  document,
});

const json = (status: number, body: unknown = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const errBody = (code: string) => ({ error: { code, message: 'x', requestId: 'r' } });

function setup(f: ReturnType<typeof vi.fn>, auth?: Partial<AuthLike>) {
  const fullAuth: AuthLike = {
    getSession: async () => ({ data: { session: { access_token: 't' } } }),
    refreshSession: async () => ({ data: { session: null }, error: new Error('x') }),
    signOut: async () => ({}),
    ...auth,
  };
  const client = createApiClient({ baseUrl: 'http://x', auth: () => fullAuth, fetch: f as unknown as typeof fetch });
  return new ApiStorageAdapter(client);
}

describe('ApiStorageAdapter', () => {
  it('get returns the mapped StoredProject', async () => {
    const a = setup(vi.fn(async () => json(200, wire())));
    const p = await a.get(ID);
    expect(p).toMatchObject({ id: ID, name: 'Song', revision: 1 });
    expect(p.document).toEqual(doc());
  });

  it('save sends expectedRevision and returns the new revision', async () => {
    const f = vi.fn(async () => json(200, wire(doc(), 4)));
    const a = setup(f);
    const p = await a.save(ID, doc(), 3);
    expect(p.revision).toBe(4);
    const req = (f.mock.calls as unknown as Request[][])[0]![0]!;
    expect(req.method).toBe('PUT');
    expect((await req.json()).expectedRevision).toBe(3);
  });

  it('list maps a page of summaries', async () => {
    const f = vi.fn(async () =>
      json(200, { items: [{ id: ID, name: 'Song', revision: 2, updatedAt: '2025-01-01T00:00:00Z' }], total: 1, page: 1, pageSize: 20 }),
    );
    const page = await setup(f).list(1, 20);
    expect(page.items[0]).toMatchObject({ id: ID, revision: 2 });
    expect(((f.mock.calls as unknown as Request[][])[0]![0]!).url).toBe('http://x/api/v1/projects?page=1&pageSize=20');
  });

  it('remove succeeds on 204', async () => {
    const a = setup(vi.fn(async () => new Response(null, { status: 204 })));
    await expect(a.remove(ID)).resolves.toBeUndefined();
  });

  it('409 revision_conflict -> ConflictError', async () => {
    const a = setup(vi.fn(async () => json(409, errBody('revision_conflict'))));
    await expect(a.save(ID, doc(), 1)).rejects.toBeInstanceOf(ConflictError);
  });

  it('409 name_conflict -> NameConflictError (not ConflictError)', async () => {
    const a = setup(vi.fn(async () => json(409, errBody('name_conflict'))));
    const err = await a.rename(ID, 'Dup', 1).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(NameConflictError);
    expect(err).not.toBeInstanceOf(ConflictError);
  });

  it('404 -> NotFoundError', async () => {
    const a = setup(vi.fn(async () => json(404, errBody('not_found'))));
    await expect(a.get(ID)).rejects.toBeInstanceOf(NotFoundError);
  });

  it('network failure -> NetworkError', async () => {
    const a = setup(vi.fn(async () => Promise.reject(new TypeError('Failed to fetch'))));
    await expect(a.create('Song', doc())).rejects.toBeInstanceOf(NetworkError);
  });

  it('401 that cannot be refreshed propagates AuthExpiredError', async () => {
    const a = setup(vi.fn(async () => json(401, errBody('unauthorized'))));
    await expect(a.get(ID)).rejects.toBeInstanceOf(AuthExpiredError);
  });

  it('an invalid stored document -> InvalidDocumentError naming the field', async () => {
    const bad = doc({ settings: { bpm: 999, key: 0, scale: 'major', loop: { bars: 4, enabled: true } } });
    const a = setup(vi.fn(async () => json(200, wire(bad))));
    const err = await a.get(ID).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(InvalidDocumentError);
    expect((err as InvalidDocumentError).field).toBe('settings.bpm');
  });

  it('a structurally broken document is rejected, not returned', async () => {
    const a = setup(vi.fn(async () => json(200, wire({ schemaVersion: 1 }))));
    await expect(a.get(ID)).rejects.toBeInstanceOf(InvalidDocumentError);
  });

  it('a newer schemaVersion is refused', async () => {
    const a = setup(vi.fn(async () => json(200, wire(doc({ schemaVersion: 2 })))));
    const err = await a.get(ID).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(InvalidDocumentError);
    expect((err as InvalidDocumentError).field).toBe('schemaVersion');
  });
});

