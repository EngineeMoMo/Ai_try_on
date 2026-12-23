import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: { environment: 'node', include: ['docs/reviews/2026-11-23/full-chain/repro_frontend.test.ts'] },
})
