import { gcm } from '@noble/ciphers/aes'
import { pbkdf2Async } from '@noble/hashes/pbkdf2'
import { sha256 } from '@noble/hashes/sha256'
import { bytesToHex, hexToBytes } from '@noble/hashes/utils'

/**
 * End-to-end encryption for the cloud vault. Everything the server stores is made here, in the browser.
 *
 *  - One random 256-bit data key (DEK) encrypts every photo and the wardrobe document (AES-256-GCM).
 *  - The DEK is stored on the server only in *wrapped* form: once under a key derived from the user's storage password
 *    (PBKDF2-SHA256), and once under a random recovery key the user keeps. The server can open neither.
 *  - Each blob is bound to its id (and the document to its purpose) as AES-GCM associated data, so a malicious server cannot
 *    hand back one object in place of another.
 */
export const ITERATIONS = 600_000
/** The cost used for new keys, and the range of costs an envelope read back from the server may have. Only tests change these; every envelope records the cost it was made with. */
export const kdf = { iterations: ITERATIONS, minIterations: 100_000, maxIterations: 5_000_000 }
const KDF = 'pbkdf2-sha256'
const BLOB_MAGIC = new Uint8Array([0x59, 0x58, 0x42, 0x31]) // "YXB1"
const text = new TextEncoder()

export interface Envelope { v: 1, kdf: typeof KDF, iterations: number, salt: string, nonce: string, wrapped: string, recovery?: string }

export class WrongSecret extends Error { constructor(message = '存储密码不正确。') { super(message) } }
export class CorruptData extends Error { constructor(message = '云端的数据无法解密：可能被改动或损坏。') { super(message) } }

function random(length: number): Uint8Array {
  if (typeof crypto === 'undefined' || !crypto.getRandomValues) throw new Error('此环境没有安全随机数来源，无法使用云存储。')
  return crypto.getRandomValues(new Uint8Array(length))
}
const kek = (secret: string, salt: Uint8Array, iterations: number) => pbkdf2Async(sha256, text.encode(secret.normalize('NFKC')), salt, { c: iterations, dkLen: 32 })

function seal(key: Uint8Array, plain: Uint8Array, aad: Uint8Array): { nonce: Uint8Array, data: Uint8Array } {
  const nonce = random(12)
  return { nonce, data: gcm(key, nonce, aad).encrypt(plain) }
}
function open(key: Uint8Array, nonce: Uint8Array, data: Uint8Array, aad: Uint8Array): Uint8Array {
  return gcm(key, nonce, aad).decrypt(data)
}
const AAD_DEK = text.encode('yixu-dek-v1'), AAD_RECOVERY = text.encode('yixu-dek-recovery-v1')

/** The recovery code is the recovery key in 8 groups of 8 hex characters, easy to print and re-type. */
export function formatRecoveryCode(key: Uint8Array): string { return (bytesToHex(key).toUpperCase().match(/.{8}/g) ?? []).join('-') }
export function parseRecoveryCode(code: string): Uint8Array {
  const hex = code.replace(/[\s-]/g, '').toLowerCase()
  if (!/^[0-9a-f]{64}$/.test(hex)) throw new WrongSecret('恢复码格式不对：应该是 64 个字符（0-9、A-F）。')
  return hexToBytes(hex)
}

export interface NewVaultKeys { dek: Uint8Array, envelope: Envelope, recoveryCode: string }

export async function createKeys(password: string, iterations = kdf.iterations): Promise<NewVaultKeys> {
  if (password.length < 10) throw new Error('存储密码至少 10 个字符。')
  const dek = random(32), recoveryKey = random(32), salt = random(16)
  const key = await kek(password, salt, iterations)
  const wrapped = seal(key, dek, AAD_DEK)
  const recovery = seal(recoveryKey, dek, AAD_RECOVERY)
  key.fill(0)
  const envelope: Envelope = { v: 1, kdf: KDF, iterations, salt: bytesToHex(salt), nonce: bytesToHex(wrapped.nonce), wrapped: bytesToHex(wrapped.data), recovery: bytesToHex(recovery.nonce) + bytesToHex(recovery.data) }
  const code = formatRecoveryCode(recoveryKey)
  recoveryKey.fill(0)
  return { dek, envelope, recoveryCode: code }
}

export async function unwrapWithPassword(envelope: Envelope, password: string): Promise<Uint8Array> {
  // The envelope comes from the server: a weak cost would make guessing easy and a huge one would freeze this device.
  if (!Number.isInteger(envelope.iterations) || envelope.iterations < kdf.minIterations || envelope.iterations > kdf.maxIterations) throw new CorruptData('云存储的密钥参数不在安全范围内，已拒绝。')
  const key = await kek(password, hexToBytes(envelope.salt), envelope.iterations)
  try { return open(key, hexToBytes(envelope.nonce), hexToBytes(envelope.wrapped), AAD_DEK) } catch { throw new WrongSecret() } finally { key.fill(0) }
}

export function unwrapWithRecovery(envelope: Envelope, code: string): Uint8Array {
  if (!envelope.recovery) throw new WrongSecret('这份云存储没有设置恢复码。')
  const key = parseRecoveryCode(code), raw = hexToBytes(envelope.recovery)
  try { return open(key, raw.slice(0, 12), raw.slice(12), AAD_RECOVERY) } catch { throw new WrongSecret('恢复码不正确。') } finally { key.fill(0) }
}

/** New storage password for the same data key: nothing stored in the vault has to be re-encrypted. The recovery code keeps working. */
export async function rewrap(dek: Uint8Array, envelope: Envelope, newPassword: string, iterations = kdf.iterations): Promise<Envelope> {
  if (newPassword.length < 10) throw new Error('存储密码至少 10 个字符。')
  const salt = random(16), key = await kek(newPassword, salt, iterations), wrapped = seal(key, dek, AAD_DEK)
  key.fill(0)
  return { ...envelope, iterations, salt: bytesToHex(salt), nonce: bytesToHex(wrapped.nonce), wrapped: bytesToHex(wrapped.data) }
}

export function encryptBlob(dek: Uint8Array, plain: Uint8Array, blobId: string): Uint8Array {
  const { nonce, data } = seal(dek, plain, text.encode(`blob:${blobId}`))
  const out = new Uint8Array(BLOB_MAGIC.length + nonce.length + data.length)
  out.set(BLOB_MAGIC, 0); out.set(nonce, BLOB_MAGIC.length); out.set(data, BLOB_MAGIC.length + nonce.length)
  return out
}
export function decryptBlob(dek: Uint8Array, packed: Uint8Array, blobId: string): Uint8Array {
  if (packed.length < BLOB_MAGIC.length + 12 + 16 || BLOB_MAGIC.some((b, i) => packed[i] !== b)) throw new CorruptData()
  try { return open(dek, packed.slice(4, 16), packed.slice(16), text.encode(`blob:${blobId}`)) } catch { throw new CorruptData() }
}

export function encryptState(dek: Uint8Array, json: string): Uint8Array {
  const { nonce, data } = seal(dek, text.encode(json), text.encode('state'))
  const out = new Uint8Array(nonce.length + data.length)
  out.set(nonce, 0); out.set(data, nonce.length)
  return out
}
export function decryptState(dek: Uint8Array, packed: Uint8Array): string {
  if (packed.length < 12 + 16) throw new CorruptData()
  try { return new TextDecoder().decode(open(dek, packed.slice(0, 12), packed.slice(12), text.encode('state'))) } catch { throw new CorruptData() }
}

export const dekToHex = (dek: Uint8Array): string => bytesToHex(dek)
export const dekFromHex = (hex: string): Uint8Array => hexToBytes(hex)
