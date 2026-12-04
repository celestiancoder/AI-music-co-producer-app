// Test-only network guard (Req 18.6, 18.20). No test may reach a real Gemini or Supabase host.
// Calls to those hosts throw right away. They are also recorded, so the test fails in afterEach
// even if the code under test catches the error.

const BLOCKED_HOST = /(^|\.)(supabase\.co|supabase\.in|googleapis\.com)$/i;

export function isBlockedHost(host: string): boolean {
  return BLOCKED_HOST.test(host);
}

function hostOf(input: unknown): string | null {
  try {
    const raw =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.href
          : typeof input === 'object' && input !== null && 'url' in input
            ? String((input as { url: unknown }).url)
            : String(input);
    return new URL(raw, 'http://localhost').hostname;
  } catch {
    return null;
  }
}

const violations: string[] = [];

export function takeViolations(): string[] {
  return violations.splice(0, violations.length);
}

function currentTestName(): string {
  return (globalThis as { expect?: { getState(): { currentTestName?: string } } }).expect?.getState().currentTestName ?? '(unknown test)';
}

export function assertAllowed(input: unknown, kind: string): void {
  const host = hostOf(input);
  if (host !== null && isBlockedHost(host)) {
    const message = `Network blocked: test "${currentTestName()}" made a real ${kind} call to ${host}. Use a mock or inject a fake fetch.`;
    violations.push(message);
    throw new Error(message);
  }
}

export function installNetworkGuard(): void {
  const g = globalThis as Record<string, unknown>;
  if (g.__networkGuardInstalled) return;
  g.__networkGuardInstalled = true;

  const realFetch = globalThis.fetch?.bind(globalThis);
  if (realFetch) {
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      assertAllowed(input, 'fetch');
      return realFetch(input, init);
    }) as typeof fetch;
  }

  if (typeof XMLHttpRequest !== 'undefined') {
    const realOpen = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function (this: XMLHttpRequest, method: string, url: string | URL, ...rest: unknown[]) {
      assertAllowed(url, 'XMLHttpRequest');
      return (realOpen as (...a: unknown[]) => void).call(this, method, url, ...rest);
    } as typeof XMLHttpRequest.prototype.open;
  }

  if (typeof WebSocket !== 'undefined') {
    const RealWebSocket = WebSocket;
    const Guarded = function (url: string | URL, protocols?: string | string[]) {
      assertAllowed(url, 'WebSocket');
      return new RealWebSocket(url, protocols);
    } as unknown as typeof WebSocket;
    Object.assign(Guarded, {
      CONNECTING: RealWebSocket.CONNECTING,
      OPEN: RealWebSocket.OPEN,
      CLOSING: RealWebSocket.CLOSING,
      CLOSED: RealWebSocket.CLOSED,
    });
    Guarded.prototype = RealWebSocket.prototype;
    globalThis.WebSocket = Guarded;
  }
}
