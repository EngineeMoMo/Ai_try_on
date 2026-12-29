#!/usr/bin/env node
/**
 * Turns the documents in docs/ into pages of the site (site/docs/*.html).
 *
 * The site and the manual point to them (privacy, deployment, what is done and what is not). As links to
 * ../docs/*.md they only worked while the whole repository was served; with the pages inside site/ the folder can
 * be published on its own. Run again after changing a document:
 *
 *     node tools/site/render-docs.mjs
 *
 * A test (apps/mobile/tests/siteDocs.test.ts) fails when the pages no longer match the documents.
 * No network, nothing but the Markdown library.
 */
import { Marked } from 'marked'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, posix } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = fileURLToPath(new URL('../../', import.meta.url))
export const DOCS = join(ROOT, 'docs'), OUT = join(ROOT, 'site', 'docs')

/** The documents that become pages: everything directly in docs/. */
export const documents = () => readdirSync(DOCS).filter((name) => name.endsWith('.md')).sort()
const pageOf = (name) => name.replace(/\.md$/, '.html')
const escape = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/** The anchor of a heading, made the way GitHub makes it, so links written for GitHub lead to the same place here. */
export function anchor(heading, taken = new Map()) {
  const plain = heading.toLowerCase().trim().replace(/[^\p{L}\p{N}\p{M}\s_-]/gu, '').replace(/\s/g, '-')
  const times = taken.get(plain) ?? 0
  taken.set(plain, times + 1)
  return times ? `${plain}-${times}` : plain
}

/**
 * Where a link of a document leads on the site. Another document: its page. The site itself: the site. A web
 * address or a place on the same page: unchanged. Anything else is a file of the repository that the site does not
 * have; null says so.
 */
export function target(href, known) {
  if (/^(https?:|mailto:|#)/.test(href)) return href
  const [path, place = ''] = href.split('#'), hash = place ? `#${place}` : ''
  const inRepo = posix.normalize(posix.join('docs', path))
  if (inRepo.startsWith('docs/') && known.includes(inRepo.slice(5))) return pageOf(inRepo.slice(5)) + hash
  if (inRepo === 'site' || inRepo === 'site/') return `../${hash}`
  if (inRepo.startsWith('site/')) return `../${inRepo.slice(5)}${hash}`
  return null
}

function body(source, known) {
  const taken = new Map(), headings = []
  const marked = new Marked({ gfm: true })
  marked.use({ renderer: {
    heading({ tokens, depth }) {
      const text = this.parser.parseInline(tokens), id = anchor(tokens.map((token) => token.raw).join(''), taken)
      headings.push({ depth, text: text.replace(/<[^>]+>/g, ''), id })
      return `<h${depth} id="${escape(id)}">${text}</h${depth}>\n`
    },
    link({ href, tokens }) {
      const text = this.parser.parseInline(tokens), to = target(href, known)
      if (to !== null) return `<a href="${escape(to)}">${text}</a>`
      // A file of the repository: named, not linked, so nothing on the site leads nowhere.
      const file = posix.normalize(posix.join('docs', href.split('#')[0]))
      return text.includes(file) ? text : `${text}（仓库里的 <code>${escape(file)}</code>）`
    },
    table(token) {
      // Wide tables scroll by themselves instead of pushing the page sideways on a phone.
      const cell = (one, tag) => `<${tag}${one.align ? ` style="text-align: ${one.align}"` : ''}>${this.parser.parseInline(one.tokens)}</${tag}>`
      const head = `<tr>${token.header.map((one) => cell(one, 'th')).join('')}</tr>`
      const rows = token.rows.map((row) => `<tr>${row.map((one) => cell(one, 'td')).join('')}</tr>`).join('\n')
      return `<div class="table-wrap"><table>\n<thead>${head}</thead>\n<tbody>\n${rows}\n</tbody>\n</table></div>\n`
    },
    image({ href, text }) {
      // The pictures of the documents are kept in site/assets, so a page finds them inside the site as well. A screenshot that has
      // a night version shows that one to visitors whose system is set to dark, as the front page and the manual do.
      const to = target(href, known)
      if (to === null || !to.startsWith('../assets/')) throw new Error(`The picture ${href} is not in site/assets, so the site would not have it.`)
      const name = to.slice('../assets/'.length), night = name.replace(/\.webp$/, '-dark.webp')
      if (!existsSync(join(ROOT, 'site', 'assets', name))) throw new Error(`There is no picture ${href}.`)
      const picture = `<img src="${escape(to)}" alt="${escape(text)}" loading="lazy">`
      const both = night !== name && existsSync(join(ROOT, 'site', 'assets', night))
        ? `<picture><source srcset="../assets/${escape(night)}" media="(prefers-color-scheme: dark)">${picture}</picture>` : picture
      return `<span class="shot${/(^|\/)phone-/.test(name) ? ' phone' : ''}">${both}</span>`
    },
  } })
  return { html: marked.parse(source), headings }
}

const frame = ({ title, description, main, note }) => `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escape(title)} - 衣序</title>
  <meta name="description" content="${escape(description)}">
  <meta name="color-scheme" content="light dark">
  <meta name="theme-color" content="#FFFFFF" media="(prefers-color-scheme: light)">
  <meta name="theme-color" content="#191919" media="(prefers-color-scheme: dark)">
  <link rel="icon" type="image/svg+xml" href="../assets/icon.svg">
  <link rel="alternate icon" type="image/png" href="../assets/icon.png">
  <link rel="apple-touch-icon" href="../assets/apple-touch-icon.png">
  <link rel="stylesheet" href="../assets/site.css">
</head>
<body>
<a class="skip" href="#doc">跳到正文</a>
<header class="bar">
  <div class="bar-inner">
    <a class="brand" href="../"><picture><source srcset="../assets/wordmark-dark.svg" media="(prefers-color-scheme: dark)"><img src="../assets/wordmark.svg" alt="衣序，回到首页" width="406" height="212"></picture></a>
    <nav aria-label="主导航">
      <a href="../#features">功能</a>
      <a href="../#privacy">隐私</a>
      <a href="../#status">开发进度</a>
      <a href="../#start">开始使用</a>
      <a href="../manual/">使用手册</a>
    </nav>
  </div>
</header>

<div class="wrap">
  <main id="doc" class="doc paper">
${main}
  </main>
</div>

<footer>
  <div class="wrap">
    <p>${note}</p>
    <ul class="links"><li><a href="../">回到首页</a></li><li><a href="./">全部文档</a></li><li><a href="#doc">回到顶部</a></li></ul>
  </div>
</footer>
</body>
</html>
`

/** One document as a page of the site. */
export function page(name, source, known = documents()) {
  const { html, headings } = body(source.replace(/\r\n/g, '\n'), known)
  const title = headings.find((heading) => heading.depth === 1)?.text ?? name.replace(/\.md$/, '')
  return { title, html: frame({ title, description: `衣序的说明文档：${title}`, main: html.trimEnd(), note: `这一页由仓库里的 <code>docs/${escape(name)}</code> 生成。` }) }
}

/** Every page of site/docs, by file name. */
export function pages() {
  const known = documents(), made = new Map(), titles = []
  for (const name of known) {
    const one = page(name, readFileSync(join(DOCS, name), 'utf8'), known)
    made.set(pageOf(name), one.html); titles.push([pageOf(name), one.title])
  }
  const list = titles.map(([file, title]) => `      <li><a href="${file}">${escape(title)}</a></li>`).join('\n')
  made.set('index.html', frame({ title: '说明文档', description: '衣序的说明文档：隐私、部署、存储、试穿方案、开发进度和测试记录。', main: `    <h1>说明文档</h1>\n    <p>写给部署和维护的人。日常怎么用，看<a href="../manual/">使用手册</a>。</p>\n    <ul>\n${list}\n    </ul>`, note: '这些页面由仓库里 <code>docs/</code> 目录的文档生成。' }))
  return made
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const made = pages()
  mkdirSync(OUT, { recursive: true })
  for (const old of readdirSync(OUT)) if (old.endsWith('.html') && !made.has(old)) rmSync(join(OUT, old))
  for (const [file, html] of made) writeFileSync(join(OUT, file), html)
  console.log(`${made.size} pages written to site/docs`)
}
