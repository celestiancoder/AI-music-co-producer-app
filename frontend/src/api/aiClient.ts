// AI client (Req 8.1, 8.10, 8.11, 8.13). Calls the server's recommend endpoint only. The browser
// never talks to Gemini and never sees a Gemini key. One overall timeout (AI_TIMEOUT_MS) covers the server's
// own retry and fallback; the UI's Cancel button aborts the HTTP request through `signal`.
import type {
  AiRecommendResponse,
  CandidatePattern,
  CompositionSnapshot,
  Notice,
  Suggestion,
} from '../domain/types';
import { getApiClient, type ApiClient } from './client';
import type { components } from './generated/schema';
import { StorageError, call, need, type HttpFailure } from './httpCall';

export { AuthExpiredError } from './client';
export { ApiRequestError, NetworkError, NotFoundError } from './httpCall';

/**
 * Overall client timeout for one AI request. It must stay above the server's AI_TIMEOUT_SECONDS
 * (backend default 1000 s) plus the rule-based fallback, so the server answers first. Keep it at
 * least 10 s higher than AI_TIMEOUT_SECONDS.
 */
export const AI_TIMEOUT_MS = 1_010_000;

// ---- Typed errors ----------------------------------------------------------------------------

export class AiError extends StorageError {
  constructor(message: string) {
    super(message);
    this.name = 'AiError';
  }
}

/** 429 rate_limited. `retryAfterSeconds` is from the body, else the Retry-After header. */
export class RateLimitedError extends AiError {
  readonly retryAfterSeconds: number | null;
  constructor(retryAfterSeconds: number | null, message = 'AI request limit reached. Please wait a moment.') {
    super(message);
    this.name = 'RateLimitedError';
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

/** 429 request_in_progress: another AI request for this project is still running. */
export class RequestInProgressError extends AiError {
  constructor(message = 'An AI request for this project is already in progress.') {
    super(message);
    this.name = 'RequestInProgressError';
  }
}

/** 502: the server could not produce any suggestion. */
export class AiUnavailableError extends AiError {
  constructor(message = 'No suggestions could be produced right now. Please try again.') {
    super(message);
    this.name = 'AiUnavailableError';
  }
}

/** 409 memory_exhausted: past rejections rule out every option for this layer. */
export class MemoryExhaustedError extends AiError {
  constructor(message = 'Your past rejections rule out every option for this layer.') {
    super(message);
    this.name = 'MemoryExhaustedError';
  }
}

/** The request took longer than the client timeout (AI_TIMEOUT_MS). */
export class AiTimeoutError extends AiError {
  constructor(message = 'The AI took too long to answer. Please try again.') {
    super(message);
    this.name = 'AiTimeoutError';
  }
}

/** The caller aborted the request (Cancel). */
export class AiCancelledError extends AiError {
  constructor(message = 'The AI request was cancelled.') {
    super(message);
    this.name = 'AiCancelledError';
  }
}

// ---- Mapping ---------------------------------------------------------------------------------

type WireSuggestion = components['schemas']['Suggestion'];
type WireResponse = components['schemas']['AiRecommendResponse'];

export function mapPattern(p: WireSuggestion['pattern']): CandidatePattern {
  if (p.kind === 'drums') {
    const s = p.steps;
    return {
      kind: 'drums',
      stepCount: p.stepCount,
      steps: { kick: [...s.kick], snare: [...s.snare], closed_hat: [...s.closed_hat], open_hat: [...s.open_hat] },
    };
  }
  return { kind: 'notes', notes: p.notes.map((n) => ({ ...n })) };
}

function mapSuggestion(s: WireSuggestion): Suggestion {
  return {
    id: s.id,
    layer: s.layer,
    title: s.title,
    plainDescription: s.plainDescription,
    rationale: s.rationale,
    citedDecisionIds: s.citedDecisionIds ?? [],
    pattern: mapPattern(s.pattern),
    provider: s.provider,
  };
}

export function mapResponse(w: WireResponse): AiRecommendResponse {
  return {
    requestId: w.requestId,
    provider: w.provider,
    model: w.model ?? null,
    promptVersion: w.promptVersion ?? null,
    targetLayer: w.targetLayer,
    suggestions: w.suggestions.map(mapSuggestion),
    notices: (w.notices ?? []).map(
      (n): Notice => ({
        code: n.code,
        ...(n.cause ? { cause: n.cause } : {}),
        message: n.message,
      }),
    ),
  };
}

// ---- Errors from HTTP ------------------------------------------------------------------------

function retryAfter(f: HttpFailure): number | null {
  if (typeof f.retryAfterSeconds === 'number') return f.retryAfterSeconds;
  const h = Number.parseInt(f.response.headers.get('Retry-After') ?? '', 10);
  return Number.isFinite(h) && h >= 0 ? h : null;
}

function aiFailure(f: HttpFailure): Error | undefined {
  if (f.status === 429 && f.code === 'request_in_progress') return new RequestInProgressError();
  if (f.status === 429) return new RateLimitedError(retryAfter(f), f.message);
  if (f.status === 409 && f.code === 'memory_exhausted') return new MemoryExhaustedError(f.message);
  if (f.status === 502) return new AiUnavailableError();
  return undefined;
}

// ---- Calls -----------------------------------------------------------------------------------

export interface RecommendOptions {
  bypassCache?: boolean;
  /** Abort to cancel the HTTP request (Req 8.10). */
  signal?: AbortSignal;
  /** Tests only. */
  timeoutMs?: number;
  client?: ApiClient;
}

/** Runs `run` with a signal that fires on the AI_TIMEOUT_MS timeout or when the caller aborts. */
async function withAbort<T>(
  options: Pick<RecommendOptions, 'signal' | 'timeoutMs'>,
  run: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const caller = options.signal;
  if (caller?.aborted) throw new AiCancelledError();
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, options.timeoutMs ?? AI_TIMEOUT_MS);
  const onAbort = () => controller.abort();
  caller?.addEventListener('abort', onAbort, { once: true });
  try {
    return await run(controller.signal);
  } catch (e) {
    if (caller?.aborted) throw new AiCancelledError();
    if (timedOut) throw new AiTimeoutError();
    throw e;
  } finally {
    clearTimeout(timer);
    caller?.removeEventListener('abort', onAbort);
  }
}

/** Asks the server for 1..3 suggestions for the best next layer. */
export async function recommend(
  projectId: string,
  snapshot: CompositionSnapshot,
  options: RecommendOptions = {},
): Promise<AiRecommendResponse> {
  const api = (options.client ? () => options.client as ApiClient : getApiClient)();
  return withAbort(options, async (signal) => {
    const data = need(
      await call(
        () =>
          api.POST('/api/v1/projects/{project_id}/ai/recommend', {
            params: { path: { project_id: projectId } },
            body: {
              snapshot: snapshot as components['schemas']['CompositionSnapshot'],
              bypassCache: options.bypassCache ?? false,
            },
            signal,
          }),
        aiFailure,
      ),
    );
    return mapResponse(data);
  });
}

/**
 * Asks the server to adjust one suggestion by a short instruction (1 to 200 characters).
 * The server keeps the base suggestion's layer unless the instruction names another layer.
 */
export async function refine(
  projectId: string,
  snapshot: CompositionSnapshot,
  baseSuggestion: Suggestion,
  instruction: string,
  options: RecommendOptions = {},
): Promise<AiRecommendResponse> {
  const api = (options.client ? () => options.client as ApiClient : getApiClient)();
  return withAbort(options, async (signal) => {
    const data = need(
      await call(
        () =>
          api.POST('/api/v1/projects/{project_id}/ai/refine', {
            params: { path: { project_id: projectId } },
            body: {
              snapshot: snapshot as components['schemas']['CompositionSnapshot'],
              baseSuggestion: baseSuggestion as components['schemas']['Suggestion'],
              instruction,
            },
            signal,
          }),
        aiFailure,
      ),
    );
    return mapResponse(data);
  });
}

/** Sends a thumbs up or down for a suggestion. Resolves when the server stores it (204). */
export async function feedback(
  projectId: string,
  requestId: string,
  suggestionId: string,
  rating: 'up' | 'down',
  options: { client?: ApiClient } = {},
): Promise<void> {
  const api = (options.client ? () => options.client as ApiClient : getApiClient)();
  await call(
    () =>
      api.POST('/api/v1/projects/{project_id}/ai/feedback', {
        params: { path: { project_id: projectId } },
        body: { requestId, suggestionId, rating },
      }),
    aiFailure,
  );
}
