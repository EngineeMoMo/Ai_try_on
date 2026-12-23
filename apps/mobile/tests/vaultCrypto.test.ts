import { describe, expect, it } from 'vitest'
import { CorruptData, ITERATIONS, WrongSecret, createKeys, kdf, decryptBlob, decryptState, encryptBlob, encryptState, formatRecoveryCode, parseRecoveryCode, rewrap, unwrapWithPassword, unwrapWithRecovery } from '../src/platform/vaultCrypto'

const FAST = 1000 // Real use is 600,000 iterations; the algorithm is the same.
kdf.minIterations = 1 // (tests only; the real floor is checked below)
const PASSWORD = 'a long storage password'

describe('云存储密钥', () => {
  it('用存储密码包装数据密钥，再解开得到同一把密钥', async () => {
    const { dek, envelope } = await createKeys(PASSWORD, FAST)
    expect(dek).toHaveLength(32)
    expect(envelope).toMatchObject({ v: 1, kdf: 'pbkdf2-sha256', iterations: FAST })
    expect(await unwrapWithPassword(envelope, PASSWORD)).toEqual(dek)
  })
  it('错误密码解不开；密码有 Unicode 规范化（全角/组合字符）也能对上', async () => {
    const { envelope } = await createKeys(PASSWORD, FAST)
    await expect(unwrapWithPassword(envelope, 'a long storage passworD')).rejects.toThrow(WrongSecret)
    const accented = await createKeys('café-password-é', FAST)
    expect(await unwrapWithPassword(accented.envelope, 'café-password-é')).toEqual(accented.dek)
  })
  it('太短的存储密码被拒绝', async () => { await expect(createKeys('short', FAST)).rejects.toThrow('至少 10') })
  it('信封里没有明文密钥，每次生成都不同', async () => {
    const a = await createKeys(PASSWORD, FAST), b = await createKeys(PASSWORD, FAST)
    expect(JSON.stringify(a.envelope)).not.toContain(Buffer.from(a.dek).toString('hex'))
    expect(a.envelope.salt).not.toBe(b.envelope.salt); expect(a.dek).not.toEqual(b.dek)
  })
  it('恢复码：能解开，格式可读，大小写和分隔符不敏感，错的不行', async () => {
    const { dek, envelope, recoveryCode } = await createKeys(PASSWORD, FAST)
    expect(recoveryCode).toMatch(/^([0-9A-F]{8}-){7}[0-9A-F]{8}$/)
    expect(unwrapWithRecovery(envelope, recoveryCode)).toEqual(dek)
    expect(unwrapWithRecovery(envelope, recoveryCode.toLowerCase().replace(/-/g, ' '))).toEqual(dek)
    expect(() => unwrapWithRecovery(envelope, recoveryCode.replace(/.$/, (c) => (c === '0' ? '1' : '0')))).toThrow('恢复码不正确')
    expect(() => unwrapWithRecovery(envelope, 'too short')).toThrow('恢复码格式')
    expect(() => unwrapWithRecovery({ ...envelope, recovery: undefined }, recoveryCode)).toThrow('没有设置恢复码')
  })
  it('恢复码和密码互不相通', async () => {
    const { envelope, recoveryCode } = await createKeys(PASSWORD, FAST)
    await expect(unwrapWithPassword(envelope, recoveryCode)).rejects.toThrow(WrongSecret)
  })
  it('改存储密码：数据密钥不变，旧密码失效，新密码和恢复码有效', async () => {
    const { dek, envelope, recoveryCode } = await createKeys(PASSWORD, FAST)
    const changed = await rewrap(dek, envelope, 'a brand new password', FAST)
    expect(await unwrapWithPassword(changed, 'a brand new password')).toEqual(dek)
    await expect(unwrapWithPassword(changed, PASSWORD)).rejects.toThrow(WrongSecret)
    expect(unwrapWithRecovery(changed, recoveryCode)).toEqual(dek)
    expect(changed.salt).not.toBe(envelope.salt)
  })
  it('恢复码格式化和解析互逆', () => {
    const key = new Uint8Array(32).map((_, i) => i * 7)
    expect(parseRecoveryCode(formatRecoveryCode(key))).toEqual(key)
  })
})

describe('照片与衣橱数据的加密', () => {
  const dek = new Uint8Array(32).fill(7)
  it('照片往返一致，密文里看不到明文，每次的 nonce 都不同', () => {
    const photo = new Uint8Array(5000).map((_, i) => i % 251)
    const a = encryptBlob(dek, photo, 'media-1'), b = encryptBlob(dek, photo, 'media-1')
    expect(decryptBlob(dek, a, 'media-1')).toEqual(photo)
    expect(a).not.toEqual(b)
    expect(Buffer.from(a).includes(Buffer.from(photo.slice(100, 200)))).toBe(false)
    expect(a.length).toBe(photo.length + 4 + 12 + 16)
  })
  it('密文被改动一个字节就解不开（认证）', () => {
    const packed = encryptBlob(dek, new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]), 'm')
    for (const index of [0, 5, 20, packed.length - 1]) {
      const tampered = packed.slice(); tampered[index] = tampered[index]! ^ 1
      expect(() => decryptBlob(dek, tampered, 'm')).toThrow(CorruptData)
    }
    expect(() => decryptBlob(dek, packed.slice(0, 10), 'm')).toThrow(CorruptData)
  })
  it('一份照片不能冒充另一份：编号被绑定在密文里', () => {
    const packed = encryptBlob(dek, new Uint8Array([9, 9, 9]), 'media-A')
    expect(() => decryptBlob(dek, packed, 'media-B')).toThrow(CorruptData)
  })
  it('别的密钥解不开', () => {
    const packed = encryptBlob(dek, new Uint8Array([1, 2, 3]), 'm')
    expect(() => decryptBlob(new Uint8Array(32).fill(8), packed, 'm')).toThrow(CorruptData)
  })
  it('衣橱数据往返一致（含中文），并且不能当照片解', () => {
    const json = JSON.stringify({ garments: [{ name: '蓝色衬衫' }] })
    const packed = encryptState(dek, json)
    expect(decryptState(dek, packed)).toBe(json)
    expect(Buffer.from(packed).toString('utf8')).not.toContain('蓝色衬衫')
    expect(() => decryptBlob(dek, packed, 'state')).toThrow(CorruptData)
    const flipped = packed.slice(); flipped[20] = flipped[20]! ^ 1
    expect(() => decryptState(dek, flipped)).toThrow(CorruptData)
  })
  it('大文件（8MB）在预算内完成加解密', () => {
    const big = new Uint8Array(8 * 1024 * 1024).map((_, i) => i & 255)
    const t = performance.now()
    expect(decryptBlob(dek, encryptBlob(dek, big, 'big'), 'big')[12345]).toBe(12345 & 255)
    expect(performance.now() - t).toBeLessThan(5000)
  })
})

describe('云存储密钥：服务器给的参数不可信', () => {
  it('新密钥用不低于 60 万次的迭代', () => { expect(ITERATIONS).toBeGreaterThanOrEqual(600_000); expect(kdf.iterations).toBeGreaterThanOrEqual(1) })
  it('服务器给的迭代次数过低或过高（会让猜密码变容易或卡死设备）：直接拒绝，不去计算', async () => {
    const { envelope } = await createKeys(PASSWORD, FAST)
    const saved = kdf.minIterations
    kdf.minIterations = 100_000
    try {
      for (const iterations of [1, 99_999, 5_000_001, 1e12, Number.NaN, 1.5]) {
        await expect(unwrapWithPassword({ ...envelope, iterations }, PASSWORD)).rejects.toBeInstanceOf(CorruptData)
      }
    } finally { kdf.minIterations = saved }
  })
})
