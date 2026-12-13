import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

// Two projects: server tests in Node, web component tests in jsdom. Both keep the global PCO write guard.
export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: 'server',
          testTimeout: 15000,
          environment: 'node',
          setupFiles: ['test/setup.ts'],
          include: ['test/**/*.test.ts'],
          exclude: ['test/contract/**', 'test/web/**', 'node_modules/**'],
        },
      },
      {
        plugins: [react()],
        test: {
          name: 'web',
          testTimeout: 15000,
          environment: 'jsdom',
          setupFiles: ['test/setup.ts', 'test/web/setup.ts'],
          include: ['test/web/**/*.test.ts', 'test/web/**/*.test.tsx'],
        },
      },
    ],
  },
});
