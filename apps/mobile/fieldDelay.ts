/**
 * uni-app hands the text of a field to the page at most once in 100 ms: a change that comes sooner than that after the one before
 * waits for the rest of the time. A form sent inside that wait goes out with the text from before the last keys, while the field
 * shows all of it: Enter right after fast typing, a password manager or a scanner that types and confirms.
 * A browser needs no such wait, so the build takes it out, and a change reaches the page at once, as with any Vue field.
 *
 * This is a change to the framework's own file, made while the app is built. Should a later version of uni-app write that part
 * differently, the build and `tests/fieldDelay.test.ts` stop with the message below; `e2e/fields.e2e.ts` tests the built app.
 */
const HELD = /const triggerInputFn = throttle\(\(event, detail\) => \{(\s+valueChangeFn\.cancel\(\);\s+emit2\("update:modelValue", detail\.value\);\s+emit2\("update:value", detail\.value\);\s+trigger\("input", event, detail\);\s+)\}, 100\);/g

/** The file of uni-app's browser runtime that the fields are in. */
export const isFieldCode = (id: string): boolean => /[\\/]@dcloudio[\\/]uni-h5[\\/]dist[\\/]uni-h5\.es\.js$/.test(id.split('?')[0]!)

/** uni-app's browser runtime with the wait of the fields taken out. The two things the framework calls on it besides (`cancel`, `flush`) have nothing left to do. */
export function withoutFieldDelay(code: string): string {
  const places = code.match(HELD)?.length ?? 0
  if (places !== 1) throw new Error(`uni-app's code for fields is not as it was (the part that holds a change back was found ${places} times, not once). Look at useValueSync in @dcloudio/uni-h5/dist/uni-h5.es.js and bring apps/mobile/fieldDelay.ts up to date.`)
  return code.replace(HELD, (_all, body: string) => `const triggerInputFn = Object.assign((event, detail) => {${body}}, { cancel() {}, flush() {} });`)
}
