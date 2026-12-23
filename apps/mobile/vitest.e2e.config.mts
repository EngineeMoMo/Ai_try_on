import { defineConfig } from 'vitest/config'

// Browser end-to-end tests: real Edge/Chrome driving the built app served by the real API on one origin.
export default defineConfig({
  test: { environment: 'node', include: ['e2e/**/*.e2e.ts'], testTimeout: 120_000, hookTimeout: 60_000, fileParallelism: false },
})
