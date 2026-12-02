/**
 * Module boundary rules from design.md ("Frontend folder layout and module boundaries").
 * Run with `npm run lint:deps`. Any violation exits non-zero.
 * Requirements 14.9, 14.10.
 */
const NPM_UI_AUDIO_NET = 'node_modules/(react|react-dom|tone|@supabase/supabase-js|openapi-fetch)/';

module.exports = {
  forbidden: [
    {
      name: 'domain-imports-nothing-in-app',
      comment: 'domain is pure types and math. It imports nothing else in the app.',
      severity: 'error',
      from: { path: '^src/domain/' },
      to: { path: '^src/(theory|store|audio|api|auth|features|app)/' },
    },
    {
      name: 'domain-no-ui-audio-network',
      severity: 'error',
      from: { path: '^src/domain/' },
      to: { path: NPM_UI_AUDIO_NET, dependencyTypesNot: ['type-only'] },
    },
    {
      name: 'theory-only-domain',
      comment: 'theory imports only domain (Req 14.10).',
      severity: 'error',
      from: { path: '^src/theory/' },
      to: { path: '^src/(store|audio|api|auth|features|app)/' },
    },
    {
      name: 'theory-no-react-tone-fetch-supabase',
      comment: 'theory has no UI, audio, network or Supabase code (Req 14.10).',
      severity: 'error',
      from: { path: '^src/theory/' },
      to: { path: NPM_UI_AUDIO_NET },
    },
    {
      name: 'store-imports-domain-theory-only',
      severity: 'error',
      from: { path: '^src/store/' },
      to: { path: '^src/(audio|api|auth|features|app)/' },
    },
    {
      name: 'store-no-react-components',
      severity: 'error',
      from: { path: '^src/store/' },
      to: { path: 'node_modules/(react|react-dom)/' },
    },
    {
      name: 'audio-no-other-layers',
      severity: 'error',
      from: { path: '^src/audio/' },
      to: { path: '^src/(api|auth|features|app)/' },
    },
    {
      name: 'audio-store-selectors-only',
      comment: 'audio reads the store through selectors and never calls store actions.',
      severity: 'error',
      from: { path: '^src/audio/', pathNot: '[.](test|spec)[.]tsx?$' },
      to: { path: '^src/store/', pathNot: '^src/store/selectors[.]ts$' },
    },
    {
      name: 'audio-no-react',
      severity: 'error',
      from: { path: '^src/audio/' },
      to: { path: 'node_modules/(react|react-dom)/' },
    },
    {
      name: 'api-imports-domain-auth-only',
      severity: 'error',
      from: { path: '^src/api/' },
      to: { path: '^src/(store|audio|theory|features|app)/' },
    },
    {
      name: 'api-no-react',
      severity: 'error',
      from: { path: '^src/api/' },
      to: { path: 'node_modules/(react|react-dom)/' },
    },
    {
      name: 'auth-no-store-audio',
      comment: 'auth only feeds api; it must not reach into store or audio.',
      severity: 'error',
      from: { path: '^src/auth/' },
      to: { path: '^src/(store|audio|features|app)/' },
    },
    {
      name: 'features-no-other-feature-internals',
      severity: 'error',
      from: { path: '^src/features/([^/]+)/' },
      to: { path: '^src/features/([^/]+)/', pathNot: '^src/features/$1/' },
    },
    {
      name: 'lower-layers-not-import-features-or-app',
      severity: 'error',
      from: { path: '^src/(domain|theory|store|audio|api|auth)/' },
      to: { path: '^src/(features|app)/' },
    },
  ],
  options: {
    tsConfig: { fileName: 'tsconfig.json' },
    doNotFollow: { path: 'node_modules' },
    exclude: { path: '/generated/' },
    tsPreCompilationDeps: true,
  },
};

