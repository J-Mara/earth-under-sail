import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Relative base so the built site works from any path (e.g. GitHub Pages).
  base: './',
  server: { port: 5173, strictPort: true },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    // Many tests sail a boat for simulated minutes. With every file running at once that can take
    // a few real seconds each, more than the usual five-second allowance on a busy machine.
    testTimeout: 30_000,
  },
});
