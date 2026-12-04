// Plain-language texts for the co-producer panel (Req 8.11, 10.3, 10.4, 17.8, 17.9).
import {
  AiTimeoutError,
  AiUnavailableError,
  AuthExpiredError,
  MemoryExhaustedError,
  NetworkError,
  RateLimitedError,
  RequestInProgressError,
} from '../../api/aiClient';
import type { Layer, Notice, Provider } from '../../domain/types';

export const MEMORY_EXHAUSTED_MESSAGE =
  'Your past choices rule out every idea for this layer. Clear decision memory or try another layer.';

export interface AiFailure {
  message: string;
  /** Seconds until the next request is allowed (rate limit only). */
  retryAfterSeconds: number | null;
}

export const rateLimitMessage = (seconds: number): string =>
  `You have reached the AI request limit. You can ask again in ${seconds} ${seconds === 1 ? 'second' : 'seconds'}.`;

export function describeAiFailure(e: unknown): AiFailure {
  if (e instanceof RateLimitedError) {
    const s = e.retryAfterSeconds;
    return {
      message: s === null ? 'You have reached the AI request limit. Please wait a moment.' : rateLimitMessage(s),
      retryAfterSeconds: s,
    };
  }
  let message: string;
  if (e instanceof RequestInProgressError) message = 'An AI request for this project is already in progress.';
  else if (e instanceof AiUnavailableError) message = 'The AI helper is unavailable right now. Please try again.';
  else if (e instanceof MemoryExhaustedError) message = MEMORY_EXHAUSTED_MESSAGE;
  else if (e instanceof AiTimeoutError) message = 'The AI took too long to answer. Please try again.';
  else if (e instanceof NetworkError) message = 'Could not reach the server. Check your connection and try again.';
  else if (e instanceof AuthExpiredError) message = 'Your session expired. Please sign in again.';
  else message = 'The request failed. Please try again.';
  return { message, retryAfterSeconds: null };
}

export const providerLabel = (p: Provider): string => (p === 'gemini' ? 'Gemini' : 'Rule-based');

const LAYER_WORDS: Record<Layer, string> = {
  drums: 'drums',
  bass: 'a bass line',
  chords: 'chords',
  melody: 'a melody',
};
export const layerWords = (l: Layer): string => LAYER_WORDS[l];

/** Fixed wording per notice code. The server's own message text is not shown. */
export function noticeText(n: Notice): string {
  switch (n.code) {
    case 'fallback':
      return 'The AI helper could not answer, so these ideas came from the built-in helper.';
    case 'suggestion_discarded':
      return 'Some ideas were left out because they did not fit your song.';
    case 'cache_hit':
      return 'These are recent ideas for the same song, shown again.';
    case 'memory_exhausted':
      return MEMORY_EXHAUSTED_MESSAGE;
  }
}

/** Confirmation after Accept (Req 8.25). Track names are plain text, never markup. */
export function acceptConfirmation(trackName: string, drums: boolean): string {
  return `Added to "${trackName}". ${drums ? 'Click any step to turn it on or off.' : 'Click and drag the notes to change them.'}`;
}
