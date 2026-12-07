import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';

const root = import.meta.dirname;

export default defineConfig({
  resolve: {
    alias: {
      '@wmc/shared': resolve(root, 'packages/shared/src/index.ts'),
      '@wmc/plugin-sdk': resolve(root, 'packages/plugin-sdk/src/index.ts'),
      '@wmc/plugin-webmcp-subagent': resolve(root, 'plugins/webmcp-subagent/src/index.ts'),
    },
  },
  test: {
    environment: 'node',
    include: ['packages/**/src/**/*.test.ts', 'plugins/**/src/**/*.test.ts'],
    passWithNoTests: false,
  },
});
