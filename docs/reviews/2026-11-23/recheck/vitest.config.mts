import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  root: fileURLToPath(new URL('../../../../', import.meta.url)),
  test: { environment: 'node', include: ['docs/reviews/2026-11-23/recheck/repro_frontend.test.ts'] },
})
