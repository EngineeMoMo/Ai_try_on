#!/usr/bin/env node
/**
 * Writes the manual as Markdown (site/manual/README.md) from the manual of the site (site/manual/index.html).
 *
 * GitHub shows an HTML file as its source, so the manual could not be read there; it shows a README.md of a folder as a page, with
 * its pictures. The pictures are the same files in site/assets/shots, by the same relative address. The page stays the one to edit:
 *
 *     node tools/site/manual-markdown.mjs
 *
 * A test (apps/mobile/tests/siteDocs.test.ts) fails when the Markdown no longer matches the page. The manual uses a small, known set
 * of elements, and anything else stops this with an error instead of being dropped silently.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { anchor } from './render-docs.mjs'

const ROOT = fileURLToPath(new URL('../../', import.meta.url))
export const PAGE = join(ROOT, 'site', 'manual', 'index.html'), MARKDOWN = join(ROOT, 'site', 'manual', 'README.md')

const VOID = new Set(['img', 'source', 'br'])
/** The part of the page inside <main>, as a tree of elements and pieces of text. */
function parse(html) {
  const root = { tag: 'main', attrs: {}, children: [] }, open = [root]
  for (const found of html.matchAll(/<!--[\s\S]*?-->|<\/([a-z0-9]+)>|<([a-z0-9]+)((?:\s+[a-z-]+(?:="[^"]*")?)*)\s*\/?>|([^<]+)/g)) {
    const [, closing, tag, attributes, text] = found
    if (closing) {
      if (open.at(-1).tag !== closing) throw new Error(`</${closing}> closes <${open.at(-1).tag}> in the manual.`)
      open.pop()
    } else if (tag) {
      const node = { tag, attrs: Object.fromEntries([...attributes.matchAll(/([a-z-]+)(?:="([^"]*)")?/g)].map((one) => [one[1], one[2] ?? ''])), children: [] }
      open.at(-1).children.push(node)
      if (!VOID.has(tag)) open.push(node)
    } else if (text !== undefined) open.at(-1).children.push(text)
  }
  if (open.length !== 1) throw new Error(`<${open.at(-1).tag}> is never closed in the manual.`)
  return root
}

const plain = (text) => text.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&')
const textOf = (node) => typeof node === 'string' ? node : node.children.map(textOf).join('')
const elements = (node, tag) => node.children.flatMap((child) => typeof child === 'string' ? [] : child.tag === tag ? [child] : elements(child, tag))

export function manualMarkdown(html = readFileSync(PAGE, 'utf8')) {
  const source = html.replace(/\r\n/g, '\n')
  const main = parse(source.slice(source.indexOf('>', source.indexOf('<main')) + 1, source.indexOf('</main>')))

  // GitHub names a heading after its text, the page names places by hand: one leads to the other.
  const places = new Map(), taken = new Map()
  ;(function name(node, section) {
    for (const child of node.children) {
      if (typeof child === 'string') continue
      if (/^h[1-3]$/.test(child.tag)) {
        const made = anchor(textOf(child), taken)
        if (child.attrs.id) places.set(child.attrs.id, made)
        if (child.tag === 'h2' && section) places.set(section, made)
      } else name(child, child.tag === 'section' ? child.attrs.id : section)
    }
  })(main, '')
  const link = (href) => {
    if (href.startsWith('#')) { if (!places.has(href.slice(1))) throw new Error(`Nothing in the manual is called ${href}.`); return `#${places.get(href.slice(1))}` }
    const document = /^\.\.\/docs\/([\w-]+)\.html(#.*)?$/.exec(href)
    if (document) return `../../docs/${document[1]}.md${document[2] ?? ''}`
    if (/^https?:/.test(href)) return href
    throw new Error(`The manual links to ${href}; say here where that is for a reader of the Markdown.`)
  }

  const inline = (nodes) => nodes.map((node) => {
    if (typeof node === 'string') return node.replace(/\s+/g, ' ')
    // <b> and <kbd> stay as they are: next to Chinese punctuation, ** is not always read as bold.
    if (node.tag === 'b' || node.tag === 'kbd') return `<${node.tag}>${inline(node.children)}</${node.tag}>`
    if (node.tag === 'code') return `\`${plain(textOf(node))}\``
    if (node.tag === 'a') return `[${inline(node.children)}](${link(node.attrs.href)})`
    throw new Error(`<${node.tag}> inside a sentence of the manual is not handled.`)
  }).join('')
  const fence = (node) => `\`\`\`\n${plain(textOf(node)).replace(/\n$/, '')}\n\`\`\``
  const list = (node) => {
    let number = 0
    return elements(node, 'li').map((item) => {
      const mark = node.tag === 'ol' ? `${++number}. ` : '- ', parts = []
      let sentence = []
      const close = () => { const text = inline(sentence).trim(); if (text) parts.push(text); sentence = [] }
      for (const child of item.children) {
        if (typeof child !== 'string' && child.tag === 'pre') { close(); parts.push(fence(child)) } else sentence.push(child)
      }
      close()
      return parts.join('\n').split('\n').map((line, index) => (index ? ' '.repeat(mark.length) : mark) + line).join('\n')
    }).join('\n')
  }
  const table = (node) => {
    const rows = elements(node, 'tr').map((row) => row.children.filter((cell) => typeof cell !== 'string').map((cell) => inline(cell.children).trim().replace(/\|/g, '\\|')))
    return [rows[0], rows[0].map(() => '---'), ...rows.slice(1)].map((cells) => `| ${cells.join(' | ')} |`).join('\n')
  }
  const blocks = (nodes) => nodes.flatMap((node) => {
    if (typeof node === 'string') { if (node.trim()) throw new Error(`Loose text in the manual: ${node.trim().slice(0, 40)}`); return [] }
    switch (node.tag) {
      case 'section': return blocks(node.children)
      case 'h1': case 'h2': case 'h3': return [`${'#'.repeat(Number(node.tag[1]))} ${inline(node.children).trim()}`]
      case 'p': return [inline(node.children).trim()]
      case 'pre': return [fence(node)]
      case 'ul': case 'ol': return [list(node)]
      case 'table': return [table(node)]
      case 'figure': { const [picture] = elements(node, 'img'); return [`![${picture.attrs.alt}](${picture.attrs.src})`] }
      // A note or a warning: its heading in bold, then its text, set off as a quotation.
      case 'div': return [blocks(node.children).join('\n\n').split('\n').map((line) => line ? `> ${line}` : '>').join('\n')]
      case 'b': return [inline([node])]
      case 'dl': return node.children.filter((child) => typeof child !== 'string').map((child) => child.tag === 'dt' ? `<b>${inline(child.children).trim()}</b>` : inline(child.children).trim())
      default: throw new Error(`<${node.tag}> in the manual is not handled.`)
    }
  })

  const [title, ...rest] = blocks(main.children)
  const note = '这一份是[网页版使用手册](index.html)的 Markdown 版，内容相同，在 GitHub 上可以直接看到图。它是从网页版生成的：要改内容，改 `site/manual/index.html`，再运行 `node tools/site/manual-markdown.mjs`。'
  return `${[title, note, ...rest].join('\n\n')}\n`
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  writeFileSync(MARKDOWN, manualMarkdown())
  console.log('Written', MARKDOWN)
}
