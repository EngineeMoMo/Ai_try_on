import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    environment: 'node',
    include: ['docs/reviews/2026-12-02/full-chain-security/repro_frontend.test.ts'],
  },
})
