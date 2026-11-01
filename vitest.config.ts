import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

// Tests run on Electron's bundled Node (see `npm test`) so the better-sqlite3
// native module ABI matches the one the desktop app uses.
export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@shared': resolve(__dirname, 'src/shared'),
      '@renderer': resolve(__dirname, 'src/renderer/src'),
    },
  },
  test: {
    include: process.env.FRIDAY_LIVE === '1' ? ['tests/live/**/*.test.ts'] : ['tests/**/*.test.ts', 'tests/**/*.test.tsx'],
    exclude: process.env.FRIDAY_LIVE === '1' ? [] : ['tests/live/**', 'node_modules/**'],
    environment: 'node',
    setupFiles: ['tests/setup.ts'],
    testTimeout: process.env.FRIDAY_LIVE === '1' ? 180_000 : 20_000,
    pool: 'forks',
  },
});
