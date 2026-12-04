// Contract test (Req 18.12): exports the backend OpenAPI schema without starting the server,
// regenerates the TypeScript types in a temp folder with openapi-typescript, and fails if they
// differ from the committed src/api/generated/schema.d.ts. The committed file is never written.
//
// Run: `npm run test:contract` (from frontend/). The root `npm test` runs this same script.
// Optional argument: another .d.ts file to compare against instead of the committed one.
// Exit codes: 0 match, 1 differs, 2 the export or the generation step failed.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const frontend = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const backend = resolve(frontend, '..', 'backend');
const win = process.platform === 'win32';
const py = join(backend, '.venv', win ? 'Scripts' : 'bin', win ? 'python.exe' : 'python');
const cli = join(frontend, 'node_modules', 'openapi-typescript', 'bin', 'cli.js');
const committed = resolve(process.argv[2] ?? join(frontend, 'src', 'api', 'generated', 'schema.d.ts'));

// No shell, so paths with spaces are passed through unchanged.
const step = (cmd, args, cwd) => spawnSync(cmd, args, { cwd, stdio: 'inherit' }).status === 0;
const lines = (p) => readFileSync(p, 'utf8').replace(/\r\n/g, '\n').trimEnd().split('\n');

function check() {
  if (!existsSync(py)) {
    console.log(`Missing backend venv python: ${py}`);
    return 2;
  }
  if (!existsSync(committed)) {
    console.log(`Missing types file: ${committed}`);
    return 2;
  }
  const dir = mkdtempSync(join(tmpdir(), 'contract-'));
  try {
    const spec = join(dir, 'openapi.json');
    const fresh = join(dir, 'schema.d.ts');
    if (!step(py, ['scripts/export_openapi.py', spec], backend)) {
      console.log('OpenAPI export failed.');
      return 2;
    }
    if (!step(process.execPath, [cli, spec, '-o', fresh], frontend)) {
      console.log('Type generation failed.');
      return 2;
    }
    const a = lines(fresh);
    const b = lines(committed);
    const n = Math.max(a.length, b.length);
    let i = 0;
    while (i < n && a[i] === b[i]) i++;
    if (i === n) {
      console.log(`Contract OK: ${committed} matches the backend OpenAPI schema.`);
      return 0;
    }
    console.log(`Contract FAILED: ${committed} differs from the regenerated types at line ${i + 1}.`);
    console.log(`  regenerated: ${a[i] ?? '<end of file>'}`);
    console.log(`  committed:   ${b[i] ?? '<end of file>'}`);
    console.log('Fix: start the API and run `npm run gen:api` in frontend/, then commit schema.d.ts.');
    return 1;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

process.exit(check());
