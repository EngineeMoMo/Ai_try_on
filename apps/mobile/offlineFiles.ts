import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'

export interface BuiltFile { path: string, content: string | Uint8Array }

const WORKER = 'sw.js'
/**
 * The pictures an iPhone or iPad shows while the app starts. The phone fetches the one for its own screen when the app is put on the home
 * screen; storing all of them on every device would be for nothing.
 */
const STARTUP = 'startup/'
/** The address a browser asks for, spelled the way it spells it. */
const address = (path: string) => (path === 'index.html' ? '/' : new URL('/' + path.replace(/[%?#]/g, encodeURIComponent), 'https://any.invalid').pathname)

/**
 * Write the complete file list of one build into its service worker. The worker used to know only the start page and
 * the icons, so the app could claim to open offline while its scripts and styles were never stored.
 */
export function withOfflineFiles(worker: string, files: BuiltFile[]): string {
  const listed = files.filter((file) => file.path !== WORKER && !file.path.startsWith(STARTUP)).sort((a, b) => (a.path < b.path ? -1 : 1))
  if (!listed.some((file) => file.path === 'index.html')) throw new Error('The build has no index.html, so there is nothing to open offline.')
  const fingerprint = createHash('sha256')
  for (const file of listed) fingerprint.update(`${file.path}\n${file.content.length}\n`).update(file.content)
  const lines = { VERSION: `'yixu-shell-${fingerprint.digest('hex').slice(0, 16)}'`, FILES: JSON.stringify(listed.map((file) => address(file.path))) }
  return Object.entries(lines).reduce((source, [name, value]) => {
    const line = new RegExp(`^const ${name} = .*$`, 'gm')
    if (source.match(line)?.length !== 1) throw new Error(`${WORKER} must contain exactly one line "const ${name} = …".`)
    return source.replace(line, () => `const ${name} = ${value}`)
  }, worker)
}

export function writeOfflineFiles(folder: string): void {
  const files = readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .map((file) => ({ path: relative(folder, file).split(sep).join('/'), content: readFileSync(file) }))
  writeFileSync(join(folder, WORKER), withOfflineFiles(readFileSync(join(folder, WORKER), 'utf8'), files))
}
