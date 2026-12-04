import '@testing-library/jest-dom/vitest';
import { afterEach } from 'vitest';
import { installNetworkGuard, takeViolations } from './network-guard.ts';

installNetworkGuard();

// Fail the test that tried a real Gemini or Supabase call, even if it swallowed the error.
afterEach(() => {
  const found = takeViolations();
  if (found.length > 0) throw new Error(found.join('\n'));
});
