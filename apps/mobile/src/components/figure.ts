/** Two figures on the same 300 x 640 sheet: the dress form in the studio, and the pose a photo of oneself should have. */
const BODY = 'M139 70c0 16 1 26-6 33-5 5-14 7-22 10-9 3-13 9-13 19 0 18 6 33 10 51 4 21 5 41 4 62-2 24-12 44-15 71-4 34 3 86 8 136 3 40 6 86 9 122-5 12-12 24-8 33 6 5 24 5 32 0 2-12-1-22-2-32 2-36 6-78 7-126 1-34 3-68 7-98 4 30 6 64 7 98 1 48 5 90 7 126-1 10-4 20-2 32 8 5 26 5 32 0 4-9-3-21-8-33 3-36 6-82 9-122 5-50 12-102 8-136-3-27-13-47-15-71-1-21 0-41 4-62 4-18 10-33 10-51 0-10-4-16-13-19-8-3-17-5-22-10-7-7-6-17-6-33Z'
const ARMS = 'M100 123c-13 5-17 24-21 48-4 28-7 54-13 78-6 28-10 52-13 76-3 17-6 32-2 40 5 5 10-4 13-15 2-9 5-15 7-22 6-28 14-52 19-78 5-28 10-54 15-76Z'
const mirrored = `<path d="${ARMS}"/><path transform="matrix(-1 0 0 1 300 0)" d="${ARMS}"/>`
const draw = (arms: boolean) => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 640"><defs><linearGradient id="b" x1="0" y1="0" x2="1" y2="0"><stop stop-color="#FFFFFF"/><stop offset=".55" stop-color="#F1F1F1"/><stop offset="1" stop-color="#DCDCDC"/></linearGradient></defs><ellipse cx="150" cy="619" rx="78" ry="7" fill="#000" opacity=".07"/><g fill="url(#b)" stroke="#D2D2D2" stroke-width="1.2" stroke-linejoin="round">${arms ? mirrored : ''}<path d="${BODY}"/><ellipse cx="150" cy="47" rx="22" ry="29"/></g></svg>`)}`
/** Without arms, like a tailor's: sleeves of any cut can hang the way they were photographed. */
export const dressForm = draw(false)
export const posture = draw(true)
