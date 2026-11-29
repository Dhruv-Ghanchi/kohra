// ESLint flat config. `npm run lint` runs it locally and in CI.
import js from '@eslint/js';
import globals from 'globals';

const shared = {
  'no-unused-vars': ['error', { args: 'after-used', caughtErrors: 'none' }],
  eqeqeq: ['error', 'smart'],
  'prefer-const': 'error',
  'no-var': 'error',
  'object-shorthand': ['error', 'properties'],
  'max-depth': ['error', 4],
  // ESLint's default ceiling, enforced with no per-function exemptions.
  complexity: ['error', 20],
};

export default [
  { ignores: ['node_modules/', 'vercel-static/', '.vercel/'] },
  js.configs.recommended,
  {
    files: ['**/*.js', '**/*.mjs'],
    languageOptions: { ecmaVersion: 2025, sourceType: 'module' },
    rules: shared,
  },
  // Server, serverless entry, config and unit tests run in Node only.
  {
    files: ['server.js', 'server/**', 'api/**', 'eslint.config.js', 'test/**'],
    languageOptions: { globals: globals.node },
  },
  // Frontend modules run in the browser only. engine.js is also imported by the server,
  // so keeping it browser-only here stops Node APIs leaking into shared code.
  {
    files: ['public/**'],
    languageOptions: { globals: globals.browser },
  },
  // Playwright scripts pass callbacks into page.evaluate(), which run in the page.
  {
    files: ['test/*.playwright.mjs', 'test/a11y-live.mjs', 'test/sim-users.mjs'],
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
  },
];
