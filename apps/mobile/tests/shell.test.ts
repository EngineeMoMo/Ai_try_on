import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defaultState } from '../src/domain/schema'
import { exportBackup } from '../src/platform/backup'
import { copyText } from '../src/platform/clipboard'
import { downloadBlob } from '../src/platform/files'
import { canSharePicture, savePicture, sharePicture } from '../src/platform/lookPicture'
import { OLD_SERVER, copyInShell, inShell, keepInShell, refusedByServer, shareInShell } from '../src/platform/shell'

/** The shell of the Android app as the page sees it: it writes down what it is handed. `answers` are what it says back. */
function fakeShell(answers: { begin?: string, write?: (count: number) => boolean, save?: string, share?: boolean, copy?: boolean } = {}) {
  const pieces: string[] = [], calls: string[] = [], copied: string[] = []
  return {
    pieces, calls, copied,
    /** The bytes that arrived, all pieces put together. */
    bytes: () => Buffer.concat(pieces.map((piece) => Buffer.from(piece, 'base64'))),
    begin: (title: string) => { calls.push(`begin ${title}`); return answers.begin ?? 'ticket-1' },
    write: (ticket: string, piece: string) => { calls.push(`write ${ticket}`); pieces.push(piece); return answers.write ? answers.write(pieces.length) : true },
    save: (ticket: string) => { calls.push(`save ${ticket}`); return answers.save ?? 'downloads' },
    share: (ticket: string, heading: string) => { calls.push(`share ${ticket} ${heading}`); return answers.share ?? true },
    drop: (ticket: string) => { calls.push(`drop ${ticket}`) },
    copy: (text: string) => { copied.push(text); return answers.copy ?? true },
  }
}
/** What a browser's FileReader does with readAsDataURL, as far as the page uses it. */
class Reader {
  result = ''
  onload: (() => void) | null = null
  onerror: (() => void) | null = null
  readAsDataURL(piece: Blob): void {
    void piece.arrayBuffer().then((bytes) => { this.result = `data:${piece.type || 'application/octet-stream'};base64,${Buffer.from(bytes).toString('base64')}`; this.onload?.() }, () => this.onerror?.())
  }
}
const pattern = (size: number) => Uint8Array.from({ length: size }, (_, at) => (at * 31 + (at >> 8) * 7) & 255)

beforeEach(() => { vi.stubGlobal('FileReader', Reader) })
afterEach(() => { vi.unstubAllGlobals() })

describe('安卓应用的外壳：页面这一边', () => {
  it('浏览器里没有外壳', async () => {
    expect(inShell()).toBe(false)
    vi.stubGlobal('window', {})
    expect(inShell()).toBe(false)
    vi.stubGlobal('window', { YixuShell: {} }) // Something of that name that is not the shell.
    expect(inShell()).toBe(false)
    await expect(keepInShell('a.jpg', new Blob(['x']))).rejects.toThrow('只有安卓应用里能这样保存。')
    await expect(shareInShell('a.jpg', new Blob(['x']), 'a')).rejects.toThrow('没有分享出去，请再试一次。')
  })

  it('文件一段一段交过去，合起来一个字节不差；说清楚存到了哪里', async () => {
    const shell = fakeShell({ save: 'photos' })
    vi.stubGlobal('window', { YixuShell: shell })
    expect(inShell()).toBe(true)
    const bytes = pattern(1024 * 1024 + 5)
    expect(await keepInShell('周五晚餐.jpg', new Blob([bytes], { type: 'image/jpeg' }))).toBe('已保存到相册')
    expect(shell.calls).toEqual(['begin 周五晚餐.jpg', 'write ticket-1', 'write ticket-1', 'write ticket-1', 'save ticket-1'])
    // Every piece but the last is whole base64 with nothing to fill it up, so the pieces could also be joined as text.
    expect(shell.pieces.slice(0, -1).every((piece) => piece.length === 512 * 1024 && !piece.endsWith('='))).toBe(true)
    expect(shell.bytes().equals(Buffer.from(bytes))).toBe(true)

    const other = fakeShell({ save: 'downloads' })
    vi.stubGlobal('window', { YixuShell: other })
    expect(await keepInShell('衣序备份-2026-12-29.yixu', new Blob([pattern(10)]))).toBe('已保存到“下载”文件夹')
    expect(other.bytes().equals(Buffer.from(pattern(10)))).toBe(true)
    const empty = fakeShell()
    vi.stubGlobal('window', { YixuShell: empty })
    expect(await keepInShell('空的.txt', new Blob([]))).toBe('已保存到“下载”文件夹')
    expect(empty.calls).toEqual(['begin 空的.txt', 'save ticket-1'])
  })

  it('外壳不收、写不下、存不了：都说明白，半个文件不留', async () => {
    const refused = fakeShell({ begin: '' })
    vi.stubGlobal('window', { YixuShell: refused })
    await expect(keepInShell('a.jpg', new Blob(['x']))).rejects.toThrow('这个文件保存不了。')
    expect(refused.calls).toEqual(['begin a.jpg'])

    const full = fakeShell({ write: (count) => count < 2 })
    vi.stubGlobal('window', { YixuShell: full })
    await expect(keepInShell('a.bin', new Blob([pattern(1024 * 1024)]))).rejects.toThrow('没有保存成功，请检查手机的存储空间。')
    expect(full.calls).toEqual(['begin a.bin', 'write ticket-1', 'write ticket-1', 'drop ticket-1'])

    const lost = fakeShell({ save: '' })
    vi.stubGlobal('window', { YixuShell: lost })
    await expect(keepInShell('a.jpg', new Blob(['x']))).rejects.toThrow('没有保存成功，请检查手机的存储空间。')
  })

  it('分享：交过去以后打开系统的分享面板；打不开就说', async () => {
    const shell = fakeShell()
    vi.stubGlobal('window', { YixuShell: shell })
    await shareInShell('周一上班.jpg', new Blob([pattern(100)], { type: 'image/jpeg' }), '周一上班')
    expect(shell.calls).toEqual(['begin 周一上班.jpg', 'write ticket-1', 'share ticket-1 周一上班'])
    expect(shell.bytes().equals(Buffer.from(pattern(100)))).toBe(true)
    vi.stubGlobal('window', { YixuShell: fakeShell({ share: false }) })
    await expect(shareInShell('a.jpg', new Blob(['x']), 'a')).rejects.toThrow('没有分享出去，请再试一次。')
  })

  it('应用里保存和分享都走外壳：不建下载链接，不问浏览器会不会分享', async () => {
    const shell = fakeShell({ save: 'photos' })
    vi.stubGlobal('window', { YixuShell: shell })
    vi.stubGlobal('document', { createElement: () => { throw new Error('no download link in the app') } })
    vi.stubGlobal('navigator', {})
    const picture = new Blob([pattern(64)], { type: 'image/jpeg' })
    expect(await savePicture(picture, '搭配-2026-12-29.jpg')).toBe('已保存到相册')
    expect(await downloadBlob('衣序衣服清单-2026-12-29.csv', new Blob(['名称']))).toBe('已保存到相册') // The fake says "photos" to everything; where a file goes is the shell's decision.
    expect(canSharePicture()).toBe(true)
    // What was done in the system's sheet is not known, so the app never says "shared": its own sheet stays open.
    expect(await sharePicture(picture, '搭配-2026-12-29.jpg', '搭配')).toBe(false)
    expect(shell.calls.at(-1)).toBe('share ticket-1 搭配')
  })

  it('浏览器里保存还是交给浏览器，不用说存到了哪里', async () => {
    const links: Array<{ href: string, download: string, clicked: boolean }> = []
    vi.stubGlobal('window', {})
    vi.stubGlobal('document', { createElement: () => { const link = { href: '', download: '', clicked: false, click() { this.clicked = true }, remove: () => undefined }; links.push(link); return link }, body: { appendChild: () => undefined } })
    const made = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:one'), taken = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined)
    vi.useFakeTimers()
    try {
      expect(await downloadBlob('a.csv', new Blob(['x']))).toBe('')
      expect(links).toMatchObject([{ href: 'blob:one', download: 'a.csv', clicked: true }])
      // The address stays until the browser has had time to begin reading a large file, and is taken back after that.
      vi.advanceTimersByTime(59_000)
      expect(taken).not.toHaveBeenCalled()
      vi.advanceTimersByTime(1_000)
      expect(taken).toHaveBeenCalledWith('blob:one')
    } finally { vi.useRealTimers(); made.mockRestore(); taken.mockRestore() }
  })

  it('备份文件名里的日期是这里的日期，半夜前后也一样', async () => {
    const shell = fakeShell()
    vi.stubGlobal('window', { YixuShell: shell })
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      // Half past midnight and half past eleven at night: at one of the two the day in Greenwich is another one, wherever this runs (except in Greenwich).
      for (const hour of [0, 23]) {
        vi.setSystemTime(new Date(2026, 11, 30, hour, 30))
        expect(await exportBackup(defaultState(), 'correct-horse-battery')).toBe('已保存到“下载”文件夹')
        expect(shell.calls.filter((call) => call.startsWith('begin')).at(-1)).toBe('begin 衣序备份-2026-12-30.yixu')
      }
    } finally { vi.useRealTimers() }
  })

  it('复制：应用里交给外壳，浏览器里交给浏览器；没复制上就说', async () => {
    const written: string[] = []
    vi.stubGlobal('navigator', { clipboard: { writeText: async (text: string) => { written.push(text) } } })
    await copyText('ABCD-EFGH')
    expect(written).toEqual(['ABCD-EFGH'])
    expect(copyInShell('x')).toBe(false) // no shell here
    const shell = fakeShell()
    vi.stubGlobal('window', { YixuShell: shell })
    await copyText('IJKL-MNOP')
    expect(shell.copied).toEqual(['IJKL-MNOP'])
    expect(written).toEqual(['ABCD-EFGH']) // The web view is not asked: in most of its versions it would refuse.
    vi.stubGlobal('window', { YixuShell: fakeShell({ copy: false }) })
    await expect(copyText('x')).rejects.toThrow('没有复制成功。')
    // A browser that refuses says so with an error, and that goes on to the one who asked.
    vi.stubGlobal('window', {})
    vi.stubGlobal('navigator', { clipboard: { writeText: async () => { throw new DOMException('Write permission denied.', 'NotAllowedError') } } })
    await expect(copyText('x')).rejects.toThrow('Write permission denied.')
  })

  it('服务在，只是不认这个应用：和“连不上”分得开', async () => {
    const asked: Array<[string, RequestInit | undefined]> = []
    vi.stubGlobal('fetch', async (url: string, how?: RequestInit) => { asked.push([url, how]); return new Response(null) })
    expect(await refusedByServer('https://home.example')).toBe(false) // In a browser the question is never asked.
    expect(asked).toEqual([])
    vi.stubGlobal('window', { YixuShell: fakeShell() })
    expect(await refusedByServer('https://home.example')).toBe(true)
    expect(asked.map(([url, how]) => [url, how?.mode, how?.cache])).toEqual([['https://home.example/api/health', 'no-cors', 'no-store']])
    vi.stubGlobal('fetch', async () => { throw new TypeError('Failed to fetch') })
    expect(await refusedByServer('https://gone.example')).toBe(false)
    expect(OLD_SERVER).toContain('更新')
  })

  it('没人应答的地址：问“是不是旧服务”只等几秒，已经等了很久的就不再问', async () => {
    vi.stubGlobal('window', { YixuShell: fakeShell() })
    vi.useFakeTimers()
    try {
      // A place where nobody is: the request gets no word until it is given up.
      let asked = 0, givenUp = 0
      vi.stubGlobal('fetch', (_url: string, how?: RequestInit) => new Promise((_answer, fail) => { asked++; how?.signal?.addEventListener('abort', () => { givenUp++; fail(new DOMException('Aborted', 'AbortError')) }) }))
      let said: boolean | undefined
      void refusedByServer('https://silent.example').then((answer) => { said = answer })
      await vi.advanceTimersByTimeAsync(4_999)
      expect([asked, givenUp, said]).toEqual([1, 0, undefined])
      await vi.advanceTimersByTimeAsync(1)
      expect([asked, givenUp, said]).toEqual([1, 1, false])
      // The request before it had already waited its twenty seconds: nothing more is asked.
      expect(await refusedByServer('https://silent.example', 20_000)).toBe(false)
      expect(asked).toBe(1)
      // A refusal that took a few seconds to come, on a slow connection, is still asked about.
      vi.stubGlobal('fetch', async () => new Response(null))
      expect(await refusedByServer('https://home.example', 8_000)).toBe(true)
      expect(vi.getTimerCount()).toBe(0)
    } finally { vi.useRealTimers() }
  })
})
