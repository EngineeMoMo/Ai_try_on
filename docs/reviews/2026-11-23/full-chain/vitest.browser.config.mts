import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: { environment: 'node', include: ['docs/reviews/2026-11-23/full-chain/repro_browser.e2e.ts'], testTimeout: 60_000, hookTimeout: 60_000, fileParallelism: false },
})
