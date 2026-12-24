/**
 * The colours of the app for the places CSS variables cannot reach: icons are drawn as pictures, and uni-app controls take a plain colour.
 * The same values stand in tokens.css; tests/design.test.ts compares the two.
 */
export const PALETTE = {
  ink: '#16243A', rail: '#1D2F57', muted: '#53627A', faint: '#8794A8', tape: '#E9B73B', tile: '#EEF2F5', line: '#DFE5EA',
  danger: '#B3293D', success: '#2B6E54', white: '#FFFFFF',
} as const
export type Tone = keyof typeof PALETTE
