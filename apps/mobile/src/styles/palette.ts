/**
 * The colours of the day, for the places a style sheet cannot reach: marks drawn into a photo, the picture of an outfit that is saved or shared,
 * and the questions the App asks in its own dialogs.
 * Everything else, icons too, takes its colour from tokens.css by name, where each has a second value for the night.
 * tests/design.test.ts compares these with the day's values there.
 */
export const PALETTE = { ink: '#1A1A1A', muted: '#666666', faint: '#999999', brand: '#D9291C', success: '#1A7F4B', white: '#FFFFFF', tile: '#F6F6F6' } as const
export type Tone = keyof typeof PALETTE
