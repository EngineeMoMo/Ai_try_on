import { CATEGORIES, COLORS, MAX_TAG_LENGTH, MAX_TAGS, OCCASIONS, SEASONS, garmentSchema, type Garment, type WardrobeState } from './schema'
import { CSV_HEADER } from './csv'
import { parseTags } from './tags'

/**
 * Reading a spreadsheet of garments (the same columns the export writes, in any order; English column names also work).
 * Nothing here touches the wardrobe: it builds a plan the person can look at first. Every row is checked on its own, so one bad line
 * does not spoil the others, and what could not be understood is said plainly.
 */
export const MAX_IMPORT_BYTES = 5 * 1024 * 1024
export const MAX_IMPORT_ROWS = 5000
const MAX_GARMENTS = 10000
const MAX_CELL = 20_000

export interface ImportIssue { line: number, level: 'error' | 'warning' | 'skipped', message: string }
export interface ImportPlan {
  /** A problem that stops everything (no name column, too big …). */
  fatal: string | null
  delimiter: string
  mappedColumns: string[]
  ignoredColumns: string[]
  rows: number
  garments: Garment[]
  skippedDuplicates: number
  rejected: number
  issues: ImportIssue[]
  issuesTruncated: boolean
}

// ---- bytes to text ------------------------------------------------------------------------------------------------------
/** Excel's "CSV (comma delimited)" on a Chinese system writes GBK, not UTF-8: try UTF-8 strictly first, then GBK. */
export function decodeCsvBytes(bytes: Uint8Array): { text: string, encoding: 'utf-8' | 'gbk' } {
  let start = 0
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) start = 3
  const body = bytes.subarray(start)
  try { return { text: new TextDecoder('utf-8', { fatal: true }).decode(body), encoding: 'utf-8' } } catch { /* not UTF-8 */ }
  try { return { text: new TextDecoder('gbk').decode(body), encoding: 'gbk' } } catch { throw new Error('无法识别这个文件的文字编码。请在表格软件里另存为“CSV UTF-8”。') }
}

// ---- parsing -------------------------------------------------------------------------------------------------------------
/** The delimiter that appears most in the first line outside quotes (comma wins ties). */
export function detectDelimiter(text: string): string {
  const counts: Record<string, number> = { ',': 0, ';': 0, '\t': 0 }
  let quoted = false
  for (const ch of text) {
    if (ch === '"') quoted = !quoted
    else if (!quoted && (ch === '\n' || ch === '\r')) break
    else if (!quoted && ch in counts) counts[ch]! += 1
  }
  return counts[',']! >= counts[';']! && counts[',']! >= counts['\t']! ? ',' : counts[';']! >= counts['\t']! ? ';' : '\t'
}

/** RFC 4180 style: quoted cells may hold delimiters, line breaks and doubled quotes; lines end with CRLF, LF or CR. Blank lines are skipped. */
export function parseCsv(text: string, delimiter = detectDelimiter(text)): { rows: string[][], lines: number[] } {
  const rows: string[][] = [], lines: number[] = []
  let row: string[] = [], cell = '', quoted = false, line = 1, rowLine = 1
  const endCell = () => { if (cell.length > MAX_CELL) throw new Error(`第 ${rowLine} 行有一个单元格过长（超过 ${MAX_CELL} 个字符），文件可能不是衣服清单。`); row.push(cell); cell = '' }
  const endRow = () => {
    endCell()
    if (row.some((c) => c !== '')) { rows.push(row); lines.push(rowLine) } // lines holding only delimiters (empty spreadsheet rows) are skipped
    row = []; rowLine = line
  }
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!
    if (quoted) {
      if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++ } else quoted = false } else { if (ch === '\n') line++; cell += ch }
      continue
    }
    if (ch === '"' && cell === '') quoted = true
    else if (ch === delimiter) endCell()
    else if (ch === '\r' || ch === '\n') { if (ch === '\r' && text[i + 1] === '\n') i++; line++; endRow() }
    else cell += ch
  }
  if (quoted) throw new Error(`第 ${rowLine} 行的引号没有闭合，文件可能被截断或损坏。`)
  if (cell !== '' || row.length) endRow()
  return { rows, lines }
}

// ---- columns -------------------------------------------------------------------------------------------------------------
type Field = 'name' | 'category' | 'color' | 'seasons' | 'occasions' | 'tags' | 'availability' | 'collection' | 'shopping' | 'brand' | 'size' | 'price' | 'location' | 'favorite' | 'note' | 'url' | 'added'
const ALIASES: Record<Field, string[]> = {
  name: ['名称', '名字', '衣物名称', '衣服', 'name', 'title', 'item'],
  category: ['类别', '分类', '类型', 'category', 'type'],
  color: ['颜色', '色', 'color', 'colour'],
  seasons: ['季节', 'season', 'seasons'],
  occasions: ['场景', '场合', 'occasion', 'occasions'],
  tags: ['标签', 'tag', 'tags', 'labels'],
  availability: ['状态', 'availability', 'status'],
  collection: ['清单', 'collection', 'list'],
  shopping: ['购物状态', 'shopping', 'shoppingstatus'],
  brand: ['品牌', 'brand'],
  size: ['尺码', '尺寸', 'size'],
  price: ['价格', '价钱', 'price', 'cost'],
  location: ['收纳位置', '位置', '收纳', 'location'],
  favorite: ['喜欢', '收藏', 'favorite', 'favourite', 'fav'],
  note: ['备注', 'note', 'notes', 'memo'],
  url: ['商品链接', '链接', 'url', 'link'],
  added: ['添加日期', '日期', 'added', 'date', 'created'],
}
/** Columns the export writes that cannot be imported (history is not carried over). */
const KNOWN_IGNORED = ['穿着次数', '最近穿着']
const normalizeHeader = (h: string) => h.normalize('NFKC').replace(/^\uFEFF/, '').replace(/[\s_-]/g, '').toLowerCase()
const LOOKUP = new Map<string, Field>(Object.entries(ALIASES).flatMap(([field, names]) => names.map((n): [string, Field] => [normalizeHeader(n), field as Field])))

// ---- values --------------------------------------------------------------------------------------------------------------
/** Undo the export's guard against spreadsheet formulas: a leading apostrophe before = + - @ was added to the text, not typed by the person. */
export function unguardCell(value: string): string { return /^'[=+\-@\t\r]/.test(value) ? value.slice(1) : value }
// eslint-disable-next-line no-control-regex -- control characters are exactly what is taken out here
const clean = (value: string) => unguardCell(value).normalize('NFC').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim()

const CATEGORY_WORDS: Record<string, Garment['category']> = {
  '上装': 'tops', '上衣': 'tops', '衬衫': 'tops', 'top': 'tops', 'tops': 'tops',
  '下装': 'bottoms', '裤子': 'bottoms', '裙子': 'bottoms', 'bottom': 'bottoms', 'bottoms': 'bottoms',
  '连衣裙': 'one-pieces', '连体': 'one-pieces', 'dress': 'one-pieces', 'one-pieces': 'one-pieces', 'onepiece': 'one-pieces',
  '外套': 'outerwear', 'outerwear': 'outerwear', 'coat': 'outerwear', 'jacket': 'outerwear',
  '鞋履': 'shoes', '鞋': 'shoes', '鞋子': 'shoes', 'shoes': 'shoes', 'shoe': 'shoes',
  '包袋': 'bags', '包': 'bags', '箱包': 'bags', 'bag': 'bags', 'bags': 'bags',
  '配饰': 'accessories', '饰品': 'accessories', 'accessories': 'accessories', 'accessory': 'accessories',
}
const ACCESSORY_HINTS: Array<[RegExp, Garment['accessory']]> = [[/围巾|披肩|scarf/i, 'scarf'], [/帽|hat|cap/i, 'hat'], [/腰带|皮带|belt/i, 'belt'], [/项链|耳环|戒指|手链|手镯|首饰|胸针|necklace|ring|earring|bracelet/i, 'jewelry']]
const AVAILABILITY_WORDS: Record<string, Garment['availability']> = { '可穿': 'ready', '在穿': 'ready', 'ready': 'ready', '洗护中': 'laundry', '洗护': 'laundry', '待洗': 'laundry', 'laundry': 'laundry', '已收起': 'stored', '收起': 'stored', 'stored': 'stored' }
const SHOPPING_WORDS: Record<string, Garment['shoppingStatus']> = { '考虑中': 'considering', 'considering': 'considering', '已买入': 'purchased', '已购买': 'purchased', 'purchased': 'purchased', '暂时不买': 'passed', '不买': 'passed', 'passed': 'passed', '已退货': 'returned', 'returned': 'returned' }
const TRUE_WORDS = new Set(['是', 'yes', 'y', 'true', '1', '✓', '✔', '喜欢', '√'])

function parseDate(value: string): string | null {
  const m = /^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?$/.exec(value.trim())
  if (!m) return null
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])]
  const date = new Date(Date.UTC(y, mo - 1, d, 12))
  return date.getUTCFullYear() === y && date.getUTCMonth() === mo - 1 && date.getUTCDate() === d && y >= 1990 && y <= 2100 ? date.toISOString() : null
}

const dedupeKey = (g: Pick<Garment, 'name' | 'category' | 'brand' | 'color' | 'size'>) => [g.name, g.category, g.brand, g.color, g.size].map((x) => x.normalize('NFKC').replace(/\s+/g, '').toLowerCase()).join('|')

// ---- the plan ------------------------------------------------------------------------------------------------------------
export function planGarmentImport(text: string, existing: WardrobeState, makeId: (prefix: string) => string, now = new Date().toISOString()): ImportPlan {
  const plan: ImportPlan = { fatal: null, delimiter: ',', mappedColumns: [], ignoredColumns: [], rows: 0, garments: [], skippedDuplicates: 0, rejected: 0, issues: [], issuesTruncated: false }
  const note = (line: number, level: ImportIssue['level'], message: string) => { if (plan.issues.length < 500) plan.issues.push({ line, level, message }); else plan.issuesTruncated = true }
  let parsed: { rows: string[][], lines: number[] }
  try { plan.delimiter = detectDelimiter(text); parsed = parseCsv(text, plan.delimiter) } catch (error) { plan.fatal = (error as Error).message; return plan }
  if (parsed.rows.length === 0) { plan.fatal = '文件是空的。'; return plan }
  const header = parsed.rows[0]!
  const column = new Map<Field, number>()
  header.forEach((raw, index) => {
    const label = clean(raw)
    const field = LOOKUP.get(normalizeHeader(label))
    if (field && !column.has(field)) { column.set(field, index); plan.mappedColumns.push(label) }
    else if (label && !KNOWN_IGNORED.includes(label)) plan.ignoredColumns.push(label)
  })
  if (!column.has('name')) { plan.fatal = `第一行需要有“名称”这一列。现在的第一行是：${header.slice(0, 6).map(clean).join('、') || '（空）'}。可以先“下载导入模板”，照着填。`; return plan }
  const body = parsed.rows.slice(1)
  if (body.length === 0) { plan.fatal = '只有表头，没有衣服。'; return plan }
  if (body.length > MAX_IMPORT_ROWS) { plan.fatal = `一次最多导入 ${MAX_IMPORT_ROWS} 行，这个文件有 ${body.length} 行，请分成几份。`; return plan }
  plan.rows = body.length
  const get = (row: string[], field: Field): string => { const at = column.get(field); return at === undefined ? '' : clean(row[at] ?? '') }
  const seen = new Set(existing.garments.map(dedupeKey))
  const room = MAX_GARMENTS - existing.garments.length

  body.forEach((row, index) => {
    const line = parsed.lines[index + 1] ?? index + 2
    const warn = (message: string) => note(line, 'warning', message)
    const reject = (message: string) => { plan.rejected += 1; note(line, 'error', message) }
    let name = get(row, 'name').replace(/\s+/g, ' ')
    if (!name) return reject('名称是空的，这一行没有导入。')
    if ([...name].length > 80) { name = [...name].slice(0, 80).join(''); warn('名称超过 80 个字，已截断。') }

    const categoryText = get(row, 'category')
    let category: Garment['category'] = 'tops'
    if (categoryText) {
      const found = CATEGORY_WORDS[categoryText.toLowerCase()] ?? CATEGORIES.find((c) => c.label === categoryText)?.id
      if (!found) return reject(`类别“${categoryText}”不认识（可用：${CATEGORIES.map((c) => c.label).join('、')}），这一行没有导入。`)
      category = found
    } else warn('类别是空的，按“上装”处理。')

    const colorText = get(row, 'color')
    let color: string = '白色', colorHex: string = COLORS[0].hex
    if (colorText) {
      const palette = COLORS.find((c) => c.name === colorText || c.name === `${colorText}色`)
      if (palette) { color = palette.name; colorHex = palette.hex }
      else if (/^#[0-9a-f]{6}$/i.test(colorText)) { color = colorText.toUpperCase(); colorHex = colorText.toUpperCase() }
      else { color = [...colorText].slice(0, 20).join(''); colorHex = '#9A9DA4'; warn(`颜色“${colorText}”不在常用色里，原样保存，显示为灰色。`) }
    }

    const seasonText = get(row, 'seasons').replace(/四季|全年|全季|all/gi, '春夏秋冬')
    const seasons = SEASONS.filter((s) => seasonText.includes(s))
    const leftoverSeason = seasonText.replace(/[春夏秋冬\s,，、;；/|]/g, '')
    if (leftoverSeason) warn(`季节里有看不懂的内容“${leftoverSeason.slice(0, 20)}”，已忽略。`)

    const occasions: Garment['occasions'] = []
    for (const piece of get(row, 'occasions').split(/[\s,，、;；/|]+/).filter(Boolean)) {
      const match = OCCASIONS.find((o) => o === piece)
      if (!match) warn(`场合“${piece.slice(0, 20)}”不认识（可用：${OCCASIONS.join('、')}），已忽略。`)
      else if (!occasions.includes(match)) occasions.push(match)
    }

    const tagsParsed = parseTags(get(row, 'tags'))
    if (tagsParsed.tooLong.length) warn(`标签“${tagsParsed.tooLong[0]!.slice(0, 24)}…”超过 ${MAX_TAG_LENGTH} 个字，已截断。`)
    if (tagsParsed.overflow.length) warn(`标签最多 ${MAX_TAGS} 个，多出的 ${tagsParsed.overflow.length} 个已忽略。`)

    const availabilityText = get(row, 'availability')
    let availability: Garment['availability'] = 'ready'
    if (availabilityText) { const a = AVAILABILITY_WORDS[availabilityText.toLowerCase()]; if (a) availability = a; else warn(`状态“${availabilityText.slice(0, 20)}”不认识，按“可穿”处理。`) }

    const collectionText = get(row, 'collection')
    let collection: Garment['collection'] = 'owned'
    if (collectionText) {
      if (/想买|wish/i.test(collectionText)) collection = 'wishlist'
      else if (!/已有|衣橱|owned|own/i.test(collectionText)) warn(`清单“${collectionText.slice(0, 20)}”不认识，按“已有衣橱”处理。`)
    }
    const shoppingText = get(row, 'shopping')
    let shoppingStatus: Garment['shoppingStatus'] = collection === 'owned' ? 'purchased' : 'considering'
    if (shoppingText) { const s = SHOPPING_WORDS[shoppingText.toLowerCase()]; if (s) shoppingStatus = s; else warn(`购物状态“${shoppingText.slice(0, 20)}”不认识，已按默认处理。`) }

    const brand = [...get(row, 'brand')].slice(0, 120).join(''), size = [...get(row, 'size')].slice(0, 120).join(''), location = [...get(row, 'location')].slice(0, 120).join('')
    let price: number | null = null
    const priceText = get(row, 'price').replace(/[¥￥$€元\s,，]/g, '')
    if (priceText) { const n = Number(priceText); if (Number.isFinite(n) && n >= 0 && n <= 999999) price = Math.round(n * 100) / 100; else warn(`价格“${get(row, 'price').slice(0, 20)}”不是有效的数字，已留空。`) }

    let note2 = get(row, 'note')
    if (note2.length > 2000) { note2 = note2.slice(0, 2000); warn('备注超过 2000 个字，已截断。') }
    let productUrl = get(row, 'url')
    if (productUrl && (!/^https?:\/\/[^\s]+$/i.test(productUrl) || productUrl.length > 2048)) { warn('商品链接需要以 http:// 或 https:// 开头，已忽略。'); productUrl = '' }
    const favorite = TRUE_WORDS.has(get(row, 'favorite').toLowerCase())
    const addedText = get(row, 'added')
    const createdAt = (addedText && parseDate(addedText)) || now
    const accessory = category === 'accessories' ? (ACCESSORY_HINTS.find(([pattern]) => pattern.test(name))?.[1] ?? 'other') : 'other'

    const candidate = { name, category, color, brand, size }
    const key = dedupeKey(candidate)
    if (seen.has(key)) { plan.skippedDuplicates += 1; return note(line, 'skipped', `“${name}”已经在衣橱里（名称、类别、品牌、颜色、尺码相同），已跳过。`) }
    if (plan.garments.length >= room) return reject(`衣橱最多放 ${MAX_GARMENTS} 件，放不下了。`)
    const result = garmentSchema.safeParse({
      id: makeId('garment'), name, category, mediaId: null, color, colorHex, seasons, occasions, availability, collection, shoppingStatus, accessory, cutout: null,
      tags: tagsParsed.tags, brand, size, price, location, note: note2, productUrl, favorite, createdAt, updatedAt: now,
    })
    if (!result.success) return reject('这一行的内容不符合要求，没有导入。')
    seen.add(key)
    plan.garments.push(result.data)
  })
  return plan
}

/** A starting sheet: the columns the export writes, with two example rows (named so they are easy to recognise and delete). */
export function importTemplateCsv(): string {
  const cell = (v: string) => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v)
  const examples: Array<Record<string, string>> = [
    { 名称: '示例：白衬衫', 类别: '上装', 颜色: '白色', 季节: '春/夏/秋', 场合: '通勤/日常', 标签: '基础款/面试', 状态: '可穿', 清单: '已有衣橱', 购物状态: '已买入', 品牌: '某品牌', 尺码: 'M', 价格: '199', 收纳位置: '衣柜左侧', 喜欢: '是', 备注: '备注可以留空' },
    { 名称: '示例：牛仔外套', 类别: '外套', 颜色: '蓝色', 季节: '春/秋', 场合: '日常/出游', 标签: '周末', 状态: '可穿', 清单: '想买清单', 购物状态: '考虑中', 尺码: 'L', 商品链接: 'https://example.com/item' },
  ]
  return '﻿' + [CSV_HEADER.map((h) => cell(h)).join(','), ...examples.map((e) => CSV_HEADER.map((h) => cell(e[h] ?? '')).join(','))].join('\r\n') + '\r\n'
}
