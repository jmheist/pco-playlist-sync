import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['dist/', 'node_modules/', 'coverage/', 'test-results/', 'playwright-report/', 'tmpdata/', 'reporter/'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
    },
  },
  // Network ban: "never write to Planning Center" is enforced partly by keeping all
  // outbound HTTP inside a few allow-listed places. Anything else in src/ that
  // reaches for fetch or an HTTP library fails lint. Tests are exempt.
  {
    files: ['src/**/*.ts', 'src/**/*.tsx'],
    ignores: [
      'src/server/pco/**',
      'src/server/spotify/**',
      'src/server/matching/videoTitles.ts',
      'src/server/updates/check.ts',
      'src/server/reporting/send.ts',
      'src/web/**', // browser code only calls our own API
    ],
    rules: {
      'no-restricted-globals': [
        'error',
        { name: 'fetch', message: 'Outbound HTTP is only allowed in allow-listed modules (see eslint.config.js).' },
        { name: 'Request', message: 'Outbound HTTP is only allowed in allow-listed modules.' },
        { name: 'XMLHttpRequest', message: 'Outbound HTTP is only allowed in allow-listed modules.' },
      ],
      'no-restricted-imports': [
        'error',
        {
          paths: ['node:http', 'node:https', 'http', 'https', 'undici', 'axios', 'node-fetch'].map((name) => ({
            name,
            message: 'Outbound HTTP is only allowed in allow-listed modules (see eslint.config.js).',
          })),
        },
      ],
    },
  },
);
