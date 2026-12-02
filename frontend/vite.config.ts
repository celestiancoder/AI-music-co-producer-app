/// <reference types="vitest/config" />
import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv } from 'vite';
import { assertNoExposedSecrets } from './env-guard.ts';

export default defineConfig(({ mode }) => {
  // Refuse to start (dev, build, test) if a secret is exposed through a VITE_ variable.
  assertNoExposedSecrets(loadEnv(mode, '.', 'VITE_'));

  return {
    plugins: [react()],
    test: {
      environment: 'jsdom',
      globals: true,
      setupFiles: ['./vitest.setup.ts'],
      include: ['src/**/*.test.{ts,tsx}'],
    },
  };
});
