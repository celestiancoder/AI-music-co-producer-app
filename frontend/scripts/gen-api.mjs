// Generates src/api/generated/schema.d.ts from the backend OpenAPI schema.
// Default source: the running server. Set OPENAPI_FILE to use a local openapi.json instead.
import { spawnSync } from 'node:child_process';

const source = process.env.OPENAPI_FILE || 'http://localhost:8000/openapi.json';
const bin = process.platform === 'win32' ? 'npx.cmd' : 'npx';
const result = spawnSync(bin, ['openapi-typescript', source, '-o', 'src/api/generated/schema.d.ts'], {
  stdio: 'inherit',
  shell: process.platform === 'win32',
});
process.exit(result.status ?? 1);
