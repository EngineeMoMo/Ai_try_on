/**
 * The colours of the app for the places CSS variables cannot reach: icons are drawn as pictures, and uni-app controls take a plain colour.
 * The same values stand in tokens.css; tests/design.test.ts compares the two.
 */
export const PALETTE = { ink: '#1A1A1A', muted: '#666666', faint: '#999999', brand: '#D9291C', success: '#1A7F4B', white: '#FFFFFF' } as const
export type Tone = keyof typeof PALETTE
