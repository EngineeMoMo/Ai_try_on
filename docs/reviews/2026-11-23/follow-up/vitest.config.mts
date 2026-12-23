import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: { environment: 'node', include: ['docs/reviews/2026-11-23/follow-up/repro_frontend.test.ts'] },
})
