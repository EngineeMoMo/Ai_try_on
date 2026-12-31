/** Several things in one sentence: “外套、上装和下装”. */
export const inWords = (words: readonly string[]): string => (words.length > 1 ? `${words.slice(0, -1).join('、')}和${words.at(-1)}` : words[0] ?? '')
