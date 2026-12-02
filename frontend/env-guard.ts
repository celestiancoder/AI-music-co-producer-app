/** Startup check: refuse to start if a secret key is exposed through a VITE_ variable (Req 21.23, 10.5). */

const SECRET_NAME = /(SERVICE_?ROLE|SECRET_KEY|JWT_SECRET|GEMINI|DATABASE|DB_PASSWORD)/i;
// Supabase new-style secret keys start with "sb_secret_".
const SECRET_VALUE = /^sb_secret_/;
const JWT_LIKE = /^eyJ[\w-]+\.eyJ[\w-]+\.[\w-]+$/;

function jwtRole(token: string): string | undefined {
  try {
    const payload = token.split('.')[1] ?? '';
    const json = atob(payload.replace(/-/g, '+').replace(/_/g, '/'));
    return (JSON.parse(json) as { role?: string }).role;
  } catch {
    return undefined;
  }
}

/** Returns the names of offending variables. Values are never returned or printed. */
export function findExposedSecrets(env: Record<string, string | undefined>): string[] {
  const bad: string[] = [];
  for (const [name, value] of Object.entries(env)) {
    if (!name.startsWith('VITE_')) continue;
    const v = (value ?? '').trim();
    if (SECRET_NAME.test(name) && v !== '') bad.push(name);
    else if (SECRET_VALUE.test(v)) bad.push(name);
    else if (JWT_LIKE.test(v) && jwtRole(v) === 'service_role') bad.push(name);
  }
  return bad;
}

export function assertNoExposedSecrets(env: Record<string, string | undefined>): void {
  const bad = findExposedSecrets(env);
  if (bad.length > 0) {
    throw new Error(
      `Refusing to start: a secret key is exposed through VITE_ variable(s): ${bad.join(', ')}. ` +
        'Remove it from the frontend env file. Only the public publishable key may use VITE_.',
    );
  }
}
