import { describe, expect, it } from 'vitest'
import { decryptBackup, encryptBackup } from '../src/platform/backup'
import { defaultState } from '../src/domain/schema'

const password='test-backup-password-2026'
const payload=JSON.stringify({state:defaultState(),media:[]})
// Key derivation is slow on purpose (see backupV2.test.ts); give slower machines room.
describe('加密备份',{ timeout: 30_000 },()=>{
  it('加密解密完整往返，文件中没有明文衣橱内容',async()=>{
    const raw=await encryptBackup(payload,password)
    expect(raw).not.toContain('garments')
    expect(await decryptBackup(raw,password)).toEqual(JSON.parse(payload))
  })
  it('每份备份使用独立salt与nonce',async()=>{
    const first=JSON.parse(await encryptBackup(payload,password)),second=JSON.parse(await encryptBackup(payload,password))
    expect(first.salt).not.toBe(second.salt);expect(first.nonce).not.toBe(second.nonce);expect(first.data).not.toBe(second.data)
  })
  it('错误密码不能恢复',async()=>{
    const raw=await encryptBackup(payload,password)
    await expect(decryptBackup(raw,'another-password')).rejects.toThrow('密码不正确')
  })
  it('篡改密文会被认证标签拒绝',async()=>{
    const envelope=JSON.parse(await encryptBackup(payload,password))
    envelope.data=(envelope.data[0]==='a'?'b':'a')+envelope.data.slice(1)
    await expect(decryptBackup(JSON.stringify(envelope),password)).rejects.toThrow('备份已损坏')
  })
  it('不接受短密码或人为增大的迭代次数',async()=>{
    await expect(encryptBackup(payload,'short')).rejects.toThrow('至少 10')
    const envelope=JSON.parse(await encryptBackup(payload,password));envelope.iterations=999999999
    await expect(decryptBackup(JSON.stringify(envelope),password)).rejects.toThrow()
  })
})
