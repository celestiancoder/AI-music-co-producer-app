// Req 8.10, 8.11, 8.13, 17.8, 17.9, 11.1, 11.8: AI and decisions clients with a mocked fetch.
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CompositionSnapshot } from '../domain/types';
import {
  AI_TIMEOUT_MS,
  AiCancelledError,
  AiTimeoutError,
  AiUnavailableError,
  MemoryExhaustedError,
  RateLimitedError,
  RequestInProgressError,
  feedback,
  recommend,
  refine,
} from './aiClient';
import { AuthExpiredError, createApiClient, type AuthLike } from './client';
import { clearDecisions, createDecision, listDecisions, newDecision } from './decisionsClient';
import { NetworkError, NotFoundError } from './httpCall';

const PID = '11111111-1111-4111-8111-111111111111';
const RID = '22222222-2222-4222-8222-222222222222';

const snapshot: CompositionSnapshot = {
  snapshotVersion: 1,
  bpm: 120,
  key: 0,
  scale: 'major',
  loopBars: 4,
  tracks: [],
  chordsPerBar: [[], [], [], []],
  drumSteps: { kick: [], snare: [], closed_hat: [], open_hat: [] },
  missingLayers: ['drums', 'bass', 'chords', 'melody'],
};

const json = (status: number, body: unknown = {}, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
const err = (code: string, extra: Record<string, unknown> = {}) => ({
  error: { code, message: 'm', requestId: 'r', ...extra },
});

const wireResponse = {
  requestId: RID,
  provider: 'rule_based',
  model: null,
  promptVersion: null,
  targetLayer: 'drums',
  suggestions: [
    {
      id: 's1',
      layer: 'drums',
      title: 'Steady beat',
      plainDescription: 'A simple kick and snare.',
      rationale: 'Your song at 120 BPM has no drums.',
      pattern: { kind: 'drums', stepCount: 16, steps: { kick: [0, 8], snare: [4], closed_hat: [], open_hat: [] } },
      provider: 'rule_based',
    },
    {
      id: 's2',
      layer: 'drums',
      title: 'Other',
      plainDescription: 'Notes.',
      rationale: 'r',
      citedDecisionIds: ['d1'],
      pattern: { kind: 'notes', notes: [{ pitch: 40, startTick: 0, durationTick: 120, velocity: 90 }] },
      provider: 'rule_based',
    },
  ],
  notices: [{ code: 'fallback', cause: 'timeout', message: 'Used the built-in helper.' }],
};

function setup(f: (req: Request) => Promise<Response>) {
  const spy = vi.fn(f);
  const auth: AuthLike = {
    getSession: async () => ({ data: { session: { access_token: 'tok' } } }),
    refreshSession: async () => ({ data: { session: null }, error: new Error('x') }),
    signOut: async () => ({}),
  };
  const client = createApiClient({ baseUrl: 'http://x', auth: () => auth, fetch: spy as unknown as typeof fetch });
  return { client, spy };
}

afterEach(() => vi.useRealTimers());

describe('recommend', () => {
  it('maps the wire response to domain types and sends the snapshot', async () => {
    const { client, spy } = setup(async () => json(200, wireResponse));
    const r = await recommend(PID, snapshot, { client, bypassCache: true });
    expect(r.provider).toBe('rule_based');
    expect(r.targetLayer).toBe('drums');
    expect(r.model).toBeNull();
    expect(r.suggestions).toHaveLength(2);
    expect(r.suggestions[0]).toMatchObject({ id: 's1', citedDecisionIds: [], pattern: { kind: 'drums' } });
    expect(r.suggestions[1]?.citedDecisionIds).toEqual(['d1']);
    expect(r.notices).toEqual([{ code: 'fallback', cause: 'timeout', message: 'Used the built-in helper.' }]);
    const req = spy.mock.calls[0]![0];
    expect(req.url).toBe(`http://x/api/v1/projects/${PID}/ai/recommend`);
    expect(await req.json()).toMatchObject({ bypassCache: true, snapshot: { bpm: 120 } });
  });

  it('sends only the bearer token, no secret headers', async () => {
    const { client, spy } = setup(async () => json(200, wireResponse));
    await recommend(PID, snapshot, { client });
    const names = [...spy.mock.calls[0]![0].headers.keys()].map((k) => k.toLowerCase());
    expect(names.filter((n) => /key|secret|x-goog|service/.test(n))).toEqual([]);
    expect(spy.mock.calls[0]![0].headers.get('Authorization')).toBe('Bearer tok');
  });

  it('maps rate_limited with retryAfterSeconds from the body', async () => {
    const { client } = setup(async () => json(429, err('rate_limited', { retryAfterSeconds: 12 })));
    await expect(recommend(PID, snapshot, { client })).rejects.toMatchObject({
      name: 'RateLimitedError',
      retryAfterSeconds: 12,
    });
  });

  it('falls back to the Retry-After header', async () => {
    const { client } = setup(async () => json(429, err('rate_limited'), { 'Retry-After': '30' }));
    const e = await recommend(PID, snapshot, { client }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(RateLimitedError);
    expect((e as RateLimitedError).retryAfterSeconds).toBe(30);
  });

  it('maps request_in_progress, 502, memory_exhausted, 404, 401 and network failure', async () => {
    const cases: Array<[Response | Error, unknown]> = [
      [json(429, err('request_in_progress')), RequestInProgressError],
      [json(502, err('ai_unavailable')), AiUnavailableError],
      [json(409, err('memory_exhausted')), MemoryExhaustedError],
      [json(404, err('not_found')), NotFoundError],
      [new TypeError('fail'), NetworkError],
    ];
    for (const [answer, type] of cases) {
      const { client } = setup(async () => {
        if (answer instanceof Error) throw answer;
        return answer.clone();
      });
      await expect(recommend(PID, snapshot, { client })).rejects.toBeInstanceOf(type as never);
    }
    const { client } = setup(async () => json(401, err('unauthorized')));
    await expect(recommend(PID, snapshot, { client })).rejects.toBeInstanceOf(AuthExpiredError);
  });

  it('times out after AI_TIMEOUT_MS and aborts the fetch', async () => {
    vi.useFakeTimers();
    let aborted = false;
    const { client } = setup(
      (req) =>
        new Promise<Response>((_res, rej) => {
          req.signal.addEventListener('abort', () => {
            aborted = true;
            rej(new DOMException('aborted', 'AbortError'));
          });
        }),
    );
    const p = recommend(PID, snapshot, { client }).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(AI_TIMEOUT_MS - 1);
    expect(aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(2);
    expect(await p).toBeInstanceOf(AiTimeoutError);
    expect(aborted).toBe(true);
  });

  it('aborts the fetch when the caller cancels', async () => {
    let aborted = false;
    const { client, spy } = setup(
      (req) =>
        new Promise<Response>((_res, rej) => {
          req.signal.addEventListener('abort', () => {
            aborted = true;
            rej(new DOMException('aborted', 'AbortError'));
          });
        }),
    );
    const ctl = new AbortController();
    const p = recommend(PID, snapshot, { client, signal: ctl.signal }).catch((e: unknown) => e);
    await vi.waitFor(() => expect(spy).toHaveBeenCalled());
    ctl.abort();
    expect(await p).toBeInstanceOf(AiCancelledError);
    expect(aborted).toBe(true);
  });

  it('rejects at once when the signal is already aborted', async () => {
    const { client, spy } = setup(async () => json(200, wireResponse));
    const ctl = new AbortController();
    ctl.abort();
    await expect(recommend(PID, snapshot, { client, signal: ctl.signal })).rejects.toBeInstanceOf(AiCancelledError);
    expect(spy).not.toHaveBeenCalled();
  });
});

describe('decisionsClient', () => {
  const wireDecision = {
    id: RID,
    projectId: PID,
    suggestionId: 's1',
    layer: 'drums',
    outcome: 'accepted',
    provider: 'rule_based',
    features: { density: 'low', span: 'none', register: 'none', rhythm: 'four_on_floor' },
    citedDecisionIds: [],
    editSummary: null,
    createdAt: '2025-01-01T00:00:00Z',
  };
  const input = () =>
    newDecision({
      suggestionId: 's1',
      layer: 'drums',
      outcome: 'accepted',
      provider: 'rule_based',
      pattern: { kind: 'drums', stepCount: 16, steps: { kick: [0], snare: [], closed_hat: [], open_hat: [] } },
      citedDecisionIds: [],
      requestId: RID,
    });

  it('newDecision generates a uuid and an ISO time', () => {
    const d = input();
    expect(d.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(Number.isNaN(Date.parse(d.createdAt))).toBe(false);
  });

  it('creates a decision and maps the record', async () => {
    const { client, spy } = setup(async () => json(201, wireDecision));
    const d = input();
    const r = await createDecision(PID, d, client);
    expect(r.alreadySaved).toBe(false);
    expect(r.record).toMatchObject({ id: RID, outcome: 'accepted', editSummary: null });
    expect(await spy.mock.calls[0]![0].json()).toMatchObject({ id: d.id, requestId: RID, layer: 'drums' });
  });

  it('treats 409 on create as already saved', async () => {
    const { client } = setup(async () => json(409, err('conflict')));
    await expect(createDecision(PID, input(), client)).resolves.toEqual({ alreadySaved: true, record: null });
  });

  it('types other create errors', async () => {
    const { client } = setup(async () => json(404, err('not_found')));
    await expect(createDecision(PID, input(), client)).rejects.toBeInstanceOf(NotFoundError);
    const { client: c2 } = setup(async () => {
      throw new TypeError('x');
    });
    await expect(createDecision(PID, input(), c2)).rejects.toBeInstanceOf(NetworkError);
  });

  it('lists decisions mapped to domain records', async () => {
    const { client, spy } = setup(async () => json(200, [wireDecision]));
    const list = await listDecisions(PID, 5, client);
    expect(list).toHaveLength(1);
    expect(list[0]?.features.rhythm).toBe('four_on_floor');
    expect(spy.mock.calls[0]![0].url).toContain('limit=5');
  });

  it('clears decisions', async () => {
    const { client, spy } = setup(async () => new Response(null, { status: 204 }));
    await expect(clearDecisions(PID, client)).resolves.toBeUndefined();
    expect(spy.mock.calls[0]![0].method).toBe('DELETE');
  });
});

describe('refine (Req 8.7, 22.8)', () => {
  it('posts snapshot, base suggestion and instruction, then maps the response', async () => {
    const { client, spy } = setup(async () => json(200, wireResponse));
    const base = (await recommend(PID, snapshot, { client })).suggestions[0]!;
    const r = await refine(PID, snapshot, base, 'make it simpler', { client });
    expect(r.suggestions).toHaveLength(2);
    const req = spy.mock.calls[1]![0];
    expect(req.url).toBe(`http://x/api/v1/projects/${PID}/ai/refine`);
    expect(await req.json()).toMatchObject({
      instruction: 'make it simpler',
      baseSuggestion: { id: 's1', layer: 'drums' },
      snapshot: { bpm: 120 },
    });
  });
  it('maps a 422 to an ApiRequestError and a 429 request_in_progress to its typed error', async () => {
    const { client } = setup(async () => json(422, err('validation_error')));
    const base = (await recommend(PID, snapshot, { client: setup(async () => json(200, wireResponse)).client }))
      .suggestions[0]!;
    await expect(refine(PID, snapshot, base, 'x'.repeat(201), { client })).rejects.toMatchObject({
      name: 'ApiRequestError',
    });
    const busy = setup(async () => json(429, err('request_in_progress')));
    await expect(refine(PID, snapshot, base, 'busier', { client: busy.client })).rejects.toBeInstanceOf(
      RequestInProgressError,
    );
  });
});

describe('feedback (Req 20.2)', () => {
  it('posts the rating and resolves on 204', async () => {
    const { client, spy } = setup(async () => new Response(null, { status: 204 }));
    await expect(feedback(PID, 'r1', 's1', 'up', { client })).resolves.toBeUndefined();
    const req = spy.mock.calls[0]![0];
    expect(req.url).toBe(`http://x/api/v1/projects/${PID}/ai/feedback`);
    expect(await req.json()).toEqual({ requestId: 'r1', suggestionId: 's1', rating: 'up' });
  });
  it('maps a 404 to NotFoundError', async () => {
    const { client } = setup(async () => json(404, err('not_found')));
    await expect(feedback(PID, 'r1', 's1', 'down', { client })).rejects.toBeInstanceOf(NotFoundError);
  });
});
