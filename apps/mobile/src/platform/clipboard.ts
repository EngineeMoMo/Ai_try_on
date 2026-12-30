import { copyInShell, inShell } from './shell'

/**
 * Puts a text on the clipboard. Call it straight from the tap: a browser takes a text for the clipboard at no other time.
 * In the Android app the shell does it (see shell.ts). Throws when the text was not taken.
 */
export async function copyText(text: string): Promise<void> {
  if (inShell()) { if (!copyInShell(text)) throw new Error('没有复制成功。'); return }
  await navigator.clipboard.writeText(text)
}
