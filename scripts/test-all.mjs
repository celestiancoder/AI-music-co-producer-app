// Single test command: runs every check, keeps going after failures, prints a summary.
// Usage: npm test   (from the repo root)
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const win = process.platform === 'win32';
const py = win
  ? join(root, 'backend', '.venv', 'Scripts', 'python.exe')
  : join(root, 'backend', '.venv', 'bin', 'python');

// Read only POSTGRES_PORT from the root .env (default 5433). Nothing else is read or printed.
function postgresPort() {
  if (process.env.POSTGRES_PORT) return process.env.POSTGRES_PORT;
  try {
    const m = readFileSync(join(root, '.env'), 'utf8').match(/^\s*POSTGRES_PORT\s*=\s*"?(\d+)"?\s*$/m);
    if (m) return m[1];
  } catch {
    /* no root .env */
  }
  return '5433';
}
const port = postgresPort();
const env = { ...process.env, POSTGRES_PORT: port };

function run(cmd, args, cwd, extraEnv = {}, capture = false) {
  return new Promise((done) => {
    const child = spawn(cmd, args, {
      cwd,
      env: { ...env, ...extraEnv },
      shell: win && /\.cmd$|^npm$|^npx$/.test(cmd),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    const onData = (d) => {
      out += d;
      process.stdout.write(d);
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('error', (e) => done({ code: 1, out: out + String(e) }));
    child.on('close', (code) => done({ code: code ?? 1, out }));
  });
}

const results = [];
const record = (name, ok, note = '') => {
  results.push({ name, ok, note });
};
const header = (t) => console.log(`\n=== ${t} ===`);

async function ensurePostgres() {
  header(`Postgres (docker compose, port ${port})`);
  const up = await run('docker', ['compose', 'up', '-d', 'postgres'], root);
  if (up.code !== 0) return false;
  for (let i = 0; i < 30; i++) {
    const r = spawnSync('docker', ['compose', 'ps', '--format', '{{.Health}}', 'postgres'], {
      cwd: root,
      env,
      encoding: 'utf8',
    });
    if (r.stdout.trim() === 'healthy') return true;
    await new Promise((r2) => setTimeout(r2, 2000));
  }
  console.log('Postgres did not become healthy in 60s.');
  return false;
}

async function backend() {
  header('Backend pytest');
  if (!existsSync(py)) {
    console.log(`Missing backend venv python: ${py}`);
    return record('backend pytest', false, 'venv missing');
  }
  // CI=true makes the suite fail (not skip) when the database is unreachable.
  const r = await run(py, ['-m', 'pytest', '-rfEs'], join(root, 'backend'), { CI: 'true' });
  const skippedDb = /SKIPPED.*(Postgres|database)/i.test(r.out);
  if (r.code === 0 && skippedDb) return record('backend pytest', false, 'DB tests were skipped');
  const m = r.out.match(/(\d+ passed[^\n=]*|\d+ failed[^\n=]*)\s+in\s/);
  record('backend pytest', r.code === 0, m ? m[1].trim() : '');
}

async function frontendVitest() {
  header('Frontend Vitest');
  const r = await run('npx', ['vitest', '--run', '--pool=threads', '--reporter=default'], join(root, 'frontend'));
  record('frontend vitest', r.code === 0);
}

async function lintDeps() {
  header('Frontend lint:deps');
  const r = await run('npm', ['run', 'lint:deps'], join(root, 'frontend'));
  record('frontend lint:deps', r.code === 0);
}

// Contract test (Req 18.12): the same script as `npm run test:contract` in frontend/.
// It regenerates types in a temp folder and compares them with the committed schema.d.ts.
async function contract() {
  header('Contract: OpenAPI -> schema.d.ts');
  const r = await run(process.execPath, ['scripts/check-api.mjs'], join(root, 'frontend'));
  const note = { 0: '', 1: 'schema.d.ts differs' }[r.code] ?? 'export or generation failed';
  record('contract (openapi types)', r.code === 0, note);
}

const dbOk = await ensurePostgres();
if (!dbOk) record('postgres up', false, 'docker compose failed or unhealthy');
if (dbOk) await backend();
else record('backend pytest', false, 'skipped: no database');
await frontendVitest();
await lintDeps();
await contract();

console.log('\n=== Summary ===');
for (const r of results) {
  console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.note ? `  (${r.note})` : ''}`);
}
const failed = results.filter((r) => !r.ok).length;
console.log(failed ? `\n${failed} step(s) failed. See failure lists above.` : '\nAll steps passed.');
process.exit(failed ? 1 : 0);
