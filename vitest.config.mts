import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

/**
 * Tests run in plain Node, which means modules importing `server-only` cannot
 * be loaded — that package throws by design outside a server component. That is
 * deliberate and not worked around here: the pure logic worth testing
 * (`match`, `dedupe`, `isrc`, `seed`, `share`, `round-view`, `validate`) is kept
 * free of the directive precisely so it stays reachable.
 */
export default defineConfig({
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  test: {
    include: ['src/**/*.test.ts'],
  },
});
