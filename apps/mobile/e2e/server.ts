import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { createServer } from 'node:net'
import { fileURLToPath } from 'node:url'

export const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
export const WEB = join(ROOT, 'apps', 'mobile', 'dist', 'build', 'h5')
export const PYTHON = [join(ROOT, 'services/api/.venv/Scripts/python.exe'), join(ROOT, 'services/api/.venv/bin/python')].find(existsSync)!
export const ADMIN_PASSWORD = 'admin password for tests'

export interface Server { base: string, dataDir: string, token: string, stop: () => void, cli: (args: string[], stdin?: string) => string }

export async function acceptFixtureAgreement(base: string, token: string): Promise<void> {
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }
  const profile = await fetch(`${base}/api/me`, { headers })
  if (!profile.ok) throw new Error(`Cannot read test agreement: ${profile.status}`)
  const { agreement } = await profile.json()
  if (agreement.accepted_at) return
  const response = await fetch(`${base}/api/me/agreement`, { method: 'POST', headers, body: JSON.stringify({ version: agreement.version, accepted: true }) })
  if (!response.ok) throw new Error(`Cannot confirm test agreement: ${response.status}`)
}

/**
 * A real API (not the smoke-test one): its own temporary data directory, household token, accounts enabled, and
 * first administrator `root` created through the command line exactly as an operator would. Optional extra env.
 */
export async function startServer(port: number, extraEnv: Record<string, string> = {}): Promise<Server> {
  // YIXU_E2E_BASE: use a server that is already running (for example the Docker deployment) whose administrator `root` has the
  // test password. Tests that need the command line (creating users) cannot run in this mode.
  const external = (process.env.YIXU_E2E_BASE ?? '').replace(/\/+$/, '')
  if (external) return { base: external, dataDir: '', token: '', stop: () => undefined, cli: () => { throw new Error('This test needs a locally started server (unset YIXU_E2E_BASE).') } }
  if (!PYTHON) throw new Error('Backend environment missing: create services/api/.venv.')
  if (!existsSync(join(WEB, 'index.html'))) throw new Error('Build the app first: npm run build.')
  await new Promise<void>((accept, reject) => {
    const probe = createServer()
    probe.once('error', reject)
    probe.listen(port, '127.0.0.1', () => probe.close(error => error ? reject(error) : accept()))
  })
  const dataDir = mkdtempSync(join(tmpdir(), 'yixu-e2e-data-'))
  const cleanup = () => {
    const directory = resolve(dataDir)
    if (dirname(directory).toLowerCase() !== resolve(tmpdir()).toLowerCase() || !basename(directory).startsWith('yixu-e2e-data-')) throw new Error('Unexpected temporary test directory')
    rmSync(directory, { recursive: true, force: true })
  }
  const token = 'e2e-household-token-0123456789abcdef'
  const env = { ...process.env, YIXU_DATA_DIR: dataDir, YIXU_ACCESS_TOKEN: token, YIXU_WEB_ROOT: WEB, PYTHONPATH: join(ROOT, 'services/api'), YIXU_RATE_LIMIT_PER_MINUTE: '5000', YIXU_UPLOAD_LIMIT_PER_MINUTE: '5000', ...extraEnv }
  const cli = (args: string[], stdin = '') => {
    const run = spawnSync(PYTHON, ['-m', 'app.admin_cli', ...args], { cwd: join(ROOT, 'services/api'), env, input: stdin, encoding: 'utf8', windowsHide: true })
    if (run.status !== 0) throw new Error(`admin_cli ${args[0]} failed: ${run.stderr || run.stdout}`)
    return run.stdout
  }
  cli(['create-admin', 'root', '--password-stdin'], ADMIN_PASSWORD + '\n')
  const child: ChildProcess = spawn(PYTHON, [join(ROOT, 'tools/run-api.py'), '--port', String(port)], { cwd: ROOT, env, stdio: 'ignore', windowsHide: true })
  const stop = () => {
    if (child.exitCode !== null || child.signalCode !== null) cleanup()
    else { child.once('exit', cleanup); child.kill() }
  }
  const base = `http://127.0.0.1:${port}`
  for (let attempt = 0; attempt < 80; attempt++) {
    if (child.exitCode !== null) break
    try { if ((await fetch(`${base}/api/health`)).ok) return { base, dataDir, token, cli, stop } } catch {}
    await new Promise((accept) => setTimeout(accept, 400))
  }
  stop()
  throw new Error('The isolated test API did not start.')
}
