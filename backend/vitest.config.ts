import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    // node:sqlite is a Node 22+ builtin; keep it external to Vite's pipeline.
    server: { deps: { external: [/^node:/] } },
  },
});
