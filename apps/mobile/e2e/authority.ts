/**
 * HTTPS for a server on this computer, as the phone of an emulator sees it: an authority made here for two days, a certificate signed by
 * it, and the place on the device where the authority is trusted for the time of a test. A package built for testing trusts such an
 * authority (network_security_config.xml); a normal package does not. adb has to be root for this, which only an emulator with a plain
 * "default" system image allows, and openssl has to be there, as YIXU_OPENSSL or on the PATH (Git for Windows has one in mingw64\bin).
 */
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { adb, root } from './android'

/** The computer the emulator runs on, as the emulator's phone sees it. */
export const HOST = '10.0.2.2'
const AUTHORITIES = '/data/misc/user/0/cacerts-added', START = 'yixu-android-tls-'

export class Authority {
  /** Why there is none, in the words for the one who runs the tests. Empty when it is there. */
  unavailable = ''
  key = Buffer.alloc(0)
  cert = Buffer.alloc(0)
  private work = ''
  /** The name under which Android files the authority. */
  private name = ''

  /** Makes it and puts it on the device. adb is root from then on. */
  static async trusted(): Promise<Authority> {
    const made = new Authority()
    if (!(await root(true))) { made.unavailable = 'adb cannot be root on this device, so the test authority cannot be put on it. Use an emulator with a "default" system image.'; return made }
    const work = made.work = mkdtempSync(join(tmpdir(), START))
    try { made.name = made.certificates() } catch (error) { made.unavailable = `openssl did not make the test certificates (${String(error).split('\n')[0]}). Set YIXU_OPENSSL to an openssl program.`; return made }
    made.key = readFileSync(join(work, 'server.key')); made.cert = readFileSync(join(work, 'server.pem'))
    const file = `${AUTHORITIES}/${made.name}.0`
    adb('shell', `mkdir -p ${AUTHORITIES}`)
    adb('push', join(work, 'ca.pem'), file)
    adb('shell', `chown system:system ${AUTHORITIES} ${file} && chmod 755 ${AUTHORITIES} && chmod 644 ${file} && restorecon -R ${AUTHORITIES}`)
    return made
  }
  private certificates(): string {
    const openssl = (...args: string[]) => execFileSync(process.env.YIXU_OPENSSL || 'openssl', args, { cwd: this.work, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, OPENSSL_CONF: join(this.work, 'openssl.cnf') } })
    writeFileSync(join(this.work, 'openssl.cnf'), '[req]\ndistinguished_name = name\nprompt = no\n[name]\nCN = unused\n')
    writeFileSync(join(this.work, 'server.ext'), `subjectAltName = IP:${HOST}\nbasicConstraints = CA:FALSE\nkeyUsage = digitalSignature, keyEncipherment\nextendedKeyUsage = serverAuth\n`)
    openssl('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'ca.key', '-out', 'ca.pem', '-days', '2', '-subj', '/CN=Yixu test authority', '-addext', 'basicConstraints=critical,CA:TRUE', '-addext', 'keyUsage=critical,keyCertSign')
    openssl('req', '-new', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'server.key', '-out', 'server.csr', '-subj', `/CN=${HOST}`)
    openssl('x509', '-req', '-in', 'server.csr', '-CA', 'ca.pem', '-CAkey', 'ca.key', '-CAcreateserial', '-out', 'server.pem', '-days', '2', '-extfile', 'server.ext')
    return openssl('x509', '-in', 'ca.pem', '-noout', '-subject_hash_old').trim()
  }
  /** Takes it away from the device and from this computer. adb is no root afterwards. */
  async forget(): Promise<void> {
    if (this.name) { try { adb('shell', `rm -f ${AUTHORITIES}/${this.name}.0`) } catch { /* the device is gone */ } }
    await root(false).catch(() => false)
    if (this.work && dirname(resolve(this.work)).toLowerCase() === resolve(tmpdir()).toLowerCase() && basename(this.work).startsWith(START)) rmSync(this.work, { recursive: true, force: true })
  }
}
