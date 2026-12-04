// Shared HTTP error mapping for the API clients (storage, AI, decisions).
// `call()` runs one openapi-fetch request and turns failures into typed errors.
import { AuthExpiredError } from './client';

export class StorageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StorageError';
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

/** Saving must report "unavailable" within 2 seconds when the API cannot be reached (Req 17.6). */
export const STORAGE_TIMEOUT_MS = 2000;

export function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null;
}

/** Reads the error envelope `{ error: { code, message, retryAfterSeconds? } }`. */
export function errorInfo(body: unknown): { code: string; message: string; retryAfterSeconds?: number } {
  const e = isRecord(body) && isRecord(body.error) ? body.error : null;
  const retry = e && typeof e.retryAfterSeconds === 'number' ? e.retryAfterSeconds : undefined;
  return {
    code: e && typeof e.code === 'string' ? e.code : 'unknown',
    message: e && typeof e.message === 'string' ? e.message : 'The server could not complete the request.',
    retryAfterSeconds: retry,
  };
}

export interface Result<T> {
  data?: T;
  error?: unknown;
  response: Response;
}

export interface HttpFailure {
  status: number;
  code: string;
  message: string;
  retryAfterSeconds?: number;
  response: Response;
}

/**
 * Runs a request. Fetch failures become NetworkError (AuthExpiredError passes through).
 * `onFailure` may return a specific error for a non-2xx answer; otherwise 404, 401 and the
 * generic ApiRequestError apply.
 */
export async function call<T>(
  run: (signal?: AbortSignal) => Promise<Result<T>>,
  onFailure?: (failure: HttpFailure) => Error | undefined,
  timeoutMs?: number,
): Promise<T | undefined> {
  let res: Result<T>;
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    if (timeoutMs === undefined) {
      res = await run();
    } else {
      // Give up after timeoutMs: abort the request and report the server as unreachable.
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new NetworkError());
        }, timeoutMs);
      });
      res = await Promise.race([run(controller.signal), timeout]);
    }
  } catch (e) {
    if (e instanceof AuthExpiredError) throw e;
    throw new NetworkError();
  } finally {
    clearTimeout(timer);
  }
  const { status } = res.response;
  if (status >= 200 && status < 300) return res.data;
  const info = errorInfo(res.error);
  const custom = onFailure?.({ status, ...info, response: res.response });
  if (custom) throw custom;
  if (status === 404) throw new NotFoundError();
  if (status === 401) throw new AuthExpiredError();
  throw new ApiRequestError(status, info.code, info.message);
}

export function need<T>(data: T | undefined): T {
  if (data === undefined) throw new ApiRequestError(500, 'empty_response', 'The server sent an empty answer.');
  return data;
}
