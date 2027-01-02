import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { anchor, DOCS, documents, OUT, page, pages, target } from '../../../tools/site/render-docs.mjs'
import { manualMarkdown, MARKDOWN, PAGE } from '../../../tools/site/manual-markdown.mjs'

const SITE = fileURLToPath(new URL('../../../site/', import.meta.url))
const text = (file: string) => readFileSync(file, 'utf8').replace(/\r\n/g, '\n')
function htmlFiles(folder: string): string[] {
  return readdirSync(folder).flatMap((name) => {
    const path = join(folder, name)
    return statSync(path).isDirectory() ? htmlFiles(path) : name.endsWith('.html') ? [path] : []
  })
}

describe('官网可以单独发布', () => {
  it('site/docs 里的页面和 docs 里的文档一致（不一致时运行 node tools/site/render-docs.mjs）', () => {
    const made = pages()
    expect(readdirSync(OUT).filter((name) => name.endsWith('.html')).sort()).toEqual([...made.keys()].sort())
    for (const [file, html] of made) expect(text(join(OUT, file)), file).toBe(html)
  })

  it('每个页面里的链接、图片和样式都在 site 目录里，带 # 的还能找到那一处', () => {
    const files = htmlFiles(SITE), problems: string[] = []
    expect(files.length).toBeGreaterThan(20)
    const ids = new Map(files.map((file) => [file, new Set([...text(file).matchAll(/\sid="([^"]+)"/g)].map((found) => found[1]!))]))
    for (const file of files) {
      const html = text(file), where = relative(SITE, file).replace(/\\/g, '/')
      const addresses = [...html.matchAll(/\s(?:href|src)="([^"]*)"/g)].map((found) => found[1]!)
      for (const set of html.matchAll(/\ssrcset="([^"]*)"/g)) addresses.push(...set[1]!.split(',').map((one) => one.trim().split(/\s+/)[0]!))
      // The picture that a link to the site shows in a chat.
      for (const card of html.matchAll(/<meta property="og:image" content="([^"]*)"/g)) addresses.push(card[1]!)
      for (const address of addresses) {
        if (/^(https?:|mailto:|data:)/.test(address)) continue
        const [path = '', place] = address.split('#')
        let to = path ? resolve(dirname(file), decodeURIComponent(path)) : file
        if (existsSync(to) && statSync(to).isDirectory()) to = join(to, 'index.html')
        if (!to.startsWith(resolve(SITE))) problems.push(`${where}: ${address} leaves the site`)
        else if (!existsSync(to)) problems.push(`${where}: ${address} is not there`)
        else if (place && to.endsWith('.html') && !ids.get(to)?.has(decodeURIComponent(place))) problems.push(`${where}: nothing is called #${place} in ${address}`)
      }
    }
    expect(problems).toEqual([])
    // Screenshots are WebP: as PNG the front page alone weighed three megabytes.
    expect(readdirSync(join(SITE, 'assets', 'shots')).filter((name) => !name.endsWith('.webp'))).toEqual([])
  })

  it('首页上的衣服图就是应用里的内置抠图（不一致时运行 npm run build，再运行 node tools/site/capture-screenshots.mjs）', () => {
    const app = fileURLToPath(new URL('../src/static/catalog/', import.meta.url)), site = join(SITE, 'assets', 'garments')
    const cuts = (folder: string) => readdirSync(folder).filter((name) => name.endsWith('-cut.webp')).sort()
    expect(cuts(site)).toEqual(cuts(app))
    expect(cuts(app).filter((name) => !readFileSync(join(site, name)).equals(readFileSync(join(app, name))))).toEqual([])
  })

  it('标题的锚点和 GitHub 上的一样，重名的往后编号', () => {
    const taken = new Map<string, number>()
    expect(anchor('在线支付（Stripe Checkout，可选，默认关闭）', taken)).toBe('在线支付stripe-checkout可选默认关闭')
    expect(anchor('P0 手机上用起来（PWA）', taken)).toBe('p0-手机上用起来pwa')
    expect(anchor('`npm run build` 之后', taken)).toBe('npm-run-build-之后')
    expect([anchor('验证', taken), anchor('验证', taken), anchor('验证', taken)]).toEqual(['验证', '验证-1', '验证-2'])
  })

  it('文档之间的链接变成页面之间的链接，仓库里别的文件只写出名字', () => {
    const known = ['privacy.md', 'storage-design.md']
    expect(target('privacy.md', known)).toBe('privacy.html')
    expect(target('./storage-design.md#同步行为', known)).toBe('storage-design.html#同步行为')
    expect(target('https://example.com/a.md', known)).toBe('https://example.com/a.md')
    expect(target('#同步行为', known)).toBe('#同步行为')
    expect(target('../site/', known)).toBe('../')
    expect(target('../site/manual/index.html#faq', known)).toBe('../manual/index.html#faq')
    expect(target('reviews/2026-11-23/FIXES.md', known)).toBeNull()
    expect(target('../tools/deploy/Caddyfile', known)).toBeNull()
    expect(target('unknown.md', known)).toBeNull()

    const made = page('a.md', '# 标题\n\n见 [隐私](privacy.md) 和 [修复记录](reviews/FIXES.md)。\n\n| 项 | 值 |\n| --- | --- |\n| `<img>` | 1 |\n', known).html
    expect(made).toContain('<title>标题 - 衣序</title>')
    expect(made).toContain('<a href="privacy.html">隐私</a>')
    expect(made).toContain('修复记录（仓库里的 <code>docs/reviews/FIXES.md</code>）')
    expect(made).toContain('<div class="table-wrap"><table>')
    expect(made).toContain('<code>&lt;img&gt;</code>')
    expect(made).not.toContain('.md"')
  })

  it('文档里的图片放在 site/assets 里：页面里换成站内的地址，有深色版的一起带上，手机截图另有宽度', () => {
    const made = page('a.md', '# 标题\n\n![已连接](../site/assets/shots/connect.webp)\n\n![添加到主屏幕](../site/assets/shots/phone-install.webp)\n', []).html
    expect(made).toContain('<span class="shot"><picture><source srcset="../assets/shots/connect-dark.webp" media="(prefers-color-scheme: dark)"><img src="../assets/shots/connect.webp" alt="已连接" loading="lazy"></picture></span>')
    expect(made).toContain('<span class="shot phone"><picture>')
    // A picture kept anywhere else would be missing once the site is published by itself.
    expect(() => page('a.md', '![图](images/a.png)\n', [])).toThrow('is not in site/assets')
    expect(() => page('a.md', '![图](../site/assets/shots/no-such-picture.webp)\n', [])).toThrow('There is no picture')
  })

  it('Markdown 版手册和网页版一致（不一致时运行 node tools/site/manual-markdown.mjs），图片和链接指向的文件都在', () => {
    const markdown = manualMarkdown()
    expect(text(MARKDOWN)).toBe(markdown)
    const folder = dirname(MARKDOWN), pictures = [...markdown.matchAll(/!\[[^\]]*\]\(([^)]+)\)/g)].map((found) => found[1]!)
    expect(pictures.length).toBe([...text(PAGE).matchAll(/<figure/g)].length)
    for (const picture of pictures) expect(existsSync(resolve(folder, picture)), picture).toBe(true)
    const taken = new Map<string, number>(), places = new Set([...markdown.matchAll(/^#{1,3} (.+)$/gm)].map((found) => anchor(found[1]!, taken)))
    const links = [...markdown.matchAll(/(?<!!)\[[^\]]*\]\(([^)]+)\)/g)].map((found) => found[1]!)
    expect(links.length).toBeGreaterThan(10)
    for (const link of links) {
      if (link.startsWith('#')) expect(places.has(link.slice(1)), link).toBe(true)
      // Out of the repository only to its own page on GitHub, where the Android package is.
      else if (/^https?:/.test(link)) expect(link).toMatch(/^https:\/\/github\.com\/EngineeMoMo\/Ai_try_on\//)
      else expect(existsSync(resolve(folder, link.split('#')[0]!)), link).toBe(true)
    }
  })

  it('仓库里每份文档引用的图片都在', () => {
    for (const name of documents()) {
      for (const found of text(join(DOCS, name)).matchAll(/!\[[^\]]*\]\(([^)]+)\)/g)) expect(existsSync(resolve(DOCS, found[1]!)), `${name}: ${found[1]}`).toBe(true)
    }
  })
})
