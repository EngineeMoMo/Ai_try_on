import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { withOfflineFiles, type BuiltFile } from '../offlineFiles'
import { runsStoredBuild, storedForOffline } from '../src/platform/pwa'

const SOURCE = readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8')
const ORIGIN = 'https://wardrobe.invalid'
const build = (name: string): BuiltFile[] => [
  { path: 'index.html', content: `page ${name}` },
  { path: `assets/index-${name}.js`, content: `code ${name}` },
  { path: 'assets/uni.80596818.css', content: 'styles' },
  { path: 'static/demo/coat.svg', content: 'coat' },
  { path: 'sw.js', content: SOURCE },
]
const constant = (worker: string, name: string) => worker.match(new RegExp(`^const ${name} = (.*)$`, 'm'))![1]!

/** One device: a cache that outlives the workers, and a computer that serves one build and can be off, slow or broken. */
function device() {
  const caches = new Map<string, Map<string, Response>>()
  const site = { files: [] as BuiltFile[], state: 'on' as 'on' | 'off' | 'silent' | 'broken' }
  const requests: string[] = []
  const serve = async (request: { url: string }): Promise<Response> => {
    const path = new URL(request.url).pathname
    requests.push(path)
    if (site.state === 'off') throw new TypeError('Failed to fetch')
    if (site.state === 'silent') return new Promise(() => undefined)
    if (site.state === 'broken') return new Response('Bad gateway', { status: 502 })
    const file = site.files.find((one) => `/${one.path}` === (path === '/' ? '/index.html' : path))
    return file ? new Response(file.content as string) : new Response('Not found', { status: 404 })
  }
  const open = async (name: string) => {
    if (!caches.has(name)) caches.set(name, new Map())
    const entries = caches.get(name)!
    return {
      keys: async () => [...entries.keys()].map((path) => ({ url: ORIGIN + path })),
      addAll: async (wanted: Array<{ url: string }>) => {
        const answers = await Promise.all(wanted.map(serve))
        if (answers.some((answer) => !answer.ok)) throw new TypeError('Request failed')
        answers.forEach((answer, index) => entries.set(new URL(wanted[index]!.url).pathname, answer))
      },
    }
  }
  class WorkerRequest { url: string; constructor(path: string) { this.url = ORIGIN + path } }
  const start = (worker: string) => {
    const handlers = new Map<string, (event: unknown) => void>()
    runInNewContext(worker, {
      self: { location: { origin: ORIGIN }, addEventListener: (name: string, handler: (event: unknown) => void) => handlers.set(name, handler), skipWaiting: async () => undefined, clients: { claim: async () => undefined } },
      caches: {
        open, keys: async () => [...caches.keys()], delete: async (name: string) => caches.delete(name),
        match: async (path: string, options: { cacheName: string }) => caches.get(options.cacheName)?.get(path)?.clone(),
      },
      fetch: serve, Request: WorkerRequest, Response, URL,
      setTimeout: (run: () => void, wait: number) => setTimeout(run, wait), clearTimeout: (timer: NodeJS.Timeout) => clearTimeout(timer), // Looked up late, so a test can replace them.
    })
    const lifecycle = async (name: string) => { let work: Promise<unknown> | undefined; handlers.get(name)!({ waitUntil: (promise: Promise<unknown>) => { work = promise } }); await work }
    return {
      install: () => lifecycle('install'),
      activate: () => lifecycle('activate'),
      /** What the page receives, or null when the worker leaves the request to the browser. */
      ask: async (address: string, mode = 'no-cors', method = 'GET'): Promise<Response | null> => {
        let answer: Promise<Response> | undefined
        handlers.get('fetch')!({ request: { url: address.startsWith('http') ? address : ORIGIN + address, mode, method }, respondWith: (value: Promise<Response>) => { answer = value } })
        return answer ? await answer : null
      },
      port: { postMessage: (data: unknown, ports: unknown) => { handlers.get('message')!({ data, ports, waitUntil: () => undefined }) } } as unknown as Pick<ServiceWorker, 'postMessage'>,
    }
  }
  const publish = (name: string) => { site.files = build(name); return start(withOfflineFiles(SOURCE, site.files)) }
  return { caches, site, requests, publish }
}
const text = async (response: Response | null) => response && `${response.status} ${await response.text()}`

describe('构建时写进离线清单', () => {
  it('列出这一版的每个文件：首页用 / 表示，不含 Service Worker 自己', () => {
    const worker = withOfflineFiles(SOURCE, build('aaaaaaaa'))
    expect(JSON.parse(constant(worker, 'FILES'))).toEqual(['/assets/index-aaaaaaaa.js', '/assets/uni.80596818.css', '/', '/static/demo/coat.svg'])
    expect(worker.split('\n').length).toBe(SOURCE.split('\n').length)
  })
  it('任何一个文件的内容变了，版本就变；内容相同则不变，与列出的顺序无关', () => {
    const version = (files: BuiltFile[]) => constant(withOfflineFiles(SOURCE, files), 'VERSION')
    const files = build('aaaaaaaa')
    expect(version([...files].reverse())).toBe(version(files))
    files.slice(0, -1).forEach((file, index) => expect(version(files.map((one, i) => (i === index ? { ...file, content: file.content + '!' } : one)))).not.toBe(version(files)))
    expect(version(files)).toMatch(/^'yixu-shell-[0-9a-f]{16}'$/)
  })
  it('iPhone 的启动图不进清单：每台手机只用自己屏幕的那一张，装到主屏幕时由手机去取', () => {
    const files = build('aaaaaaaa'), more = [...files, { path: 'startup/1170x2532.png', content: 'picture' }, { path: 'startup/1170x2532-dark.png', content: 'night' }]
    expect(constant(withOfflineFiles(SOURCE, more), 'FILES')).toBe(constant(withOfflineFiles(SOURCE, files), 'FILES'))
    expect(constant(withOfflineFiles(SOURCE, more), 'VERSION')).toBe(constant(withOfflineFiles(SOURCE, files), 'VERSION'))
  })
  it('文件名按浏览器请求时的写法列出', () => {
    const worker = withOfflineFiles(SOURCE, [...build('aaaaaaaa'), { path: 'static/图 1@2x#a.png', content: 'x' }])
    expect(JSON.parse(constant(worker, 'FILES'))).toContain(new URL('/static/图 1@2x%23a.png', ORIGIN).pathname)
  })
  it('找不到要替换的行或没有首页时，构建失败，而不是悄悄生成一个不能离线打开的版本', () => {
    expect(() => withOfflineFiles(SOURCE.replace('const FILES', 'let FILES'), build('aaaaaaaa'))).toThrow('FILES')
    expect(() => withOfflineFiles(`${SOURCE}\nconst VERSION = 1`, build('aaaaaaaa'))).toThrow('VERSION')
    expect(() => withOfflineFiles(SOURCE, build('aaaaaaaa').slice(1))).toThrow('index.html')
  })
})

describe('离线打开', () => {
  afterEach(() => { vi.useRealTimers() })

  it('第一次打开就存好全部文件；之后电脑关机，页面和它需要的文件都能打开', async () => {
    const phone = device(), worker = phone.publish('aaaaaaaa')
    await worker.install(); await worker.activate()
    phone.site.state = 'off'
    expect(await text(await worker.ask('/', 'navigate'))).toBe('200 page aaaaaaaa')
    expect(await text(await worker.ask('/index.html', 'navigate'))).toBe('200 page aaaaaaaa')
    for (const [path, content] of [['/assets/index-aaaaaaaa.js', 'code aaaaaaaa'], ['/assets/uni.80596818.css', 'styles'], ['/static/demo/coat.svg', 'coat']]) expect(await text(await worker.ask(path!))).toBe(`200 ${content}`)
  })

  it('电脑开着时用电脑上的新页面，但不把它混进已存的旧版本', async () => {
    const phone = device(), worker = phone.publish('aaaaaaaa')
    await worker.install(); await worker.activate()
    phone.site.files = build('bbbbbbbb')
    expect(await text(await worker.ask('/', 'navigate'))).toBe('200 page bbbbbbbb')
    expect(await worker.ask('/assets/index-bbbbbbbb.js')).toBeNull() // Straight from the computer, like the page.
    phone.site.state = 'off'
    expect(await text(await worker.ask('/', 'navigate'))).toBe('200 page aaaaaaaa')
    expect(await text(await worker.ask('/assets/index-aaaaaaaa.js'))).toBe('200 code aaaaaaaa')
  })

  it('电脑的服务出错，或地址一直没有回应：打开已存的版本，不显示错误页，也不一直空等', async () => {
    const phone = device(), worker = phone.publish('aaaaaaaa')
    await worker.install(); await worker.activate()
    phone.site.state = 'broken'
    expect(await text(await worker.ask('/', 'navigate'))).toBe('200 page aaaaaaaa')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    phone.site.state = 'silent'
    let answered = false
    const page = worker.ask('/', 'navigate')
    void page.then(() => { answered = true })
    await vi.advanceTimersByTimeAsync(2900); expect(answered).toBe(false)
    await vi.advanceTimersByTimeAsync(200); expect(answered).toBe(true)
    expect(await text(await page)).toBe('200 page aaaaaaaa')
  })

  it('还没存好就断网：如实报错，不返回空页面', async () => {
    const phone = device(), worker = phone.publish('aaaaaaaa')
    phone.site.state = 'off'
    await expect(worker.install()).rejects.toThrow()
    expect((await worker.ask('/', 'navigate'))!.type).toBe('error')
    phone.site.state = 'broken'
    expect(await text(await worker.ask('/', 'navigate'))).toBe('502 Bad gateway')
  })

  it('新版本只要有一个文件没取到就不算装好，旧版本继续可用；装好后才清掉旧版本，不动别的缓存', async () => {
    const phone = device(), old = phone.publish('aaaaaaaa')
    await old.install(); await old.activate()
    phone.caches.set('someone-else', new Map())
    const next = phone.publish('bbbbbbbb')
    phone.site.files = phone.site.files.filter((file) => !file.path.endsWith('.svg'))
    await expect(next.install()).rejects.toThrow()
    phone.site.state = 'off'
    expect(await text(await old.ask('/', 'navigate'))).toBe('200 page aaaaaaaa')
    phone.site.state = 'on'; phone.site.files = build('bbbbbbbb')
    await next.install(); await next.activate()
    expect(phone.caches.size).toBe(2)
    expect(phone.caches.has('someone-else')).toBe(true)
    phone.site.state = 'off'
    expect(await text(await next.ask('/', 'navigate'))).toBe('200 page bbbbbbbb')
  })

  it('不碰接口、后台、其他网站、提交类请求和不属于这一版的文件', async () => {
    const phone = device(), worker = phone.publish('aaaaaaaa')
    await worker.install()
    for (const path of ['/api/jobs', '/api/media/x/content', '/admin/admin.js', '/static/other.svg', 'https://elsewhere.invalid/', 'https://elsewhere.invalid/static/demo/coat.svg']) expect(await worker.ask(path), path).toBeNull()
    for (const path of ['/api/jobs', '/admin/', '/other', 'https://elsewhere.invalid/']) expect(await worker.ask(path, 'navigate'), path).toBeNull()
    expect(await worker.ask('/', 'navigate', 'POST')).toBeNull()
  })
})

describe('“离线打开已就绪”只在文件真的齐全时显示', () => {
  afterEach(() => { vi.useRealTimers() })

  it('全部存好才回答是；文件丢了会重新取，取不到就回答否', async () => {
    const phone = device(), worker = phone.publish('aaaaaaaa')
    phone.site.state = 'off'
    expect(await storedForOffline(worker.port)).toBe(false)
    phone.site.state = 'on'
    await worker.install()
    const fetched = phone.requests.length
    expect(await storedForOffline(worker.port)).toBe(true)
    expect(phone.requests.length).toBe(fetched) // Nothing to repair, so nothing is downloaded again.
    const [entries] = phone.caches.values()
    entries!.delete('/assets/uni.80596818.css'); phone.site.state = 'off'
    expect(await storedForOffline(worker.port)).toBe(false)
    phone.site.state = 'on'
    expect(await storedForOffline(worker.port)).toBe(true)
    expect(entries!.has('/assets/uni.80596818.css')).toBe(true)
  })

  it('旧版 Service Worker 听不懂这个问题：等不到回答就当作没有准备好', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const answer = storedForOffline({ postMessage: () => undefined }, 1000)
    await vi.advanceTimersByTimeAsync(1000)
    expect(await answer).toBe(false)
  })
})

describe('开着的页面知道有新版本', () => {
  afterEach(() => { vi.useRealTimers() })
  /** What a page of that build has loaded. */
  const loaded = (name: string) => [`/assets/index-${name}.js`, '/assets/uni.80596818.css']

  it('页面和已存的是同一版：不提示', async () => {
    const phone = device(), worker = phone.publish('aaaaaaaa')
    await worker.install(); await worker.activate()
    expect(await runsStoredBuild(worker.port, loaded('aaaaaaaa'))).toBe(true)
  })

  it('新版本存好并接管以后：还开着的旧页面得知自己不是这一版，已经是新版的页面不会被提示', async () => {
    const phone = device(), old = phone.publish('aaaaaaaa')
    await old.install(); await old.activate()
    const next = phone.publish('bbbbbbbb')
    await next.install(); await next.activate()
    expect(await runsStoredBuild(next.port, loaded('aaaaaaaa'))).toBe(false)
    expect(await runsStoredBuild(next.port, loaded('bbbbbbbb'))).toBe(true)
  })

  it('问这个问题不会下载任何东西，也不耽误“离线打开已就绪”的回答', async () => {
    const phone = device(), worker = phone.publish('aaaaaaaa')
    await worker.install()
    const fetched = phone.requests.length
    expect(await runsStoredBuild(worker.port, loaded('bbbbbbbb'))).toBe(false)
    expect(phone.requests.length).toBe(fetched)
    expect(await storedForOffline(worker.port)).toBe(true)
  })

  it('旧版 Service Worker 听不懂这个问题：等不到回答就不提示', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const answer = runsStoredBuild({ postMessage: () => undefined }, loaded('aaaaaaaa'), 1000)
    await vi.advanceTimersByTimeAsync(1000)
    expect(await answer).toBe(true)
  })
})
