import { describe, expect, it } from 'vitest'
import { defaultState, garmentSchema, type Garment, type WardrobeState } from '../src/domain/schema'
import { demoState } from '../src/domain/demo'
import { garmentsToCsv, csvCell } from '../src/domain/csv'
import { MAX_IMPORT_ROWS, decodeCsvBytes, detectDelimiter, importTemplateCsv, parseCsv, planGarmentImport, unguardCell } from '../src/domain/csvImport'

let counter = 0
const makeId = (prefix: string) => `${prefix}-${++counter}`
const NOW = '2026-06-01T08:00:00.000Z'
const plan = (text: string, state: WardrobeState = defaultState()) => planGarmentImport(text, state, makeId, NOW)
const HEAD = '名称,类别,颜色,季节,场景,标签,状态,清单,品牌,尺码,价格,收纳位置,喜欢,备注,商品链接,添加日期'
const COLS = HEAD.split(',')
/** A sheet from rows given by column name, every cell quoted: no mistakes about which comma is which. */
const sheet = (...rows: Array<Record<string, string>>) => [HEAD, ...rows.map((r) => COLS.map((c) => `"${(r[c] ?? '').replace(/"/g, '""')}"`).join(','))].join('\n')

describe('表格解析（CSV）', () => {
  it('引号里可以有逗号、换行和成对的引号', () => {
    const { rows } = parseCsv('a,b\r\n"x, y","line1\nline2"\r\n"say ""hi""",z')
    expect(rows).toEqual([['a', 'b'], ['x, y', 'line1\nline2'], ['say "hi"', 'z']])
  })
  it('CRLF、LF、CR 都当作换行；末尾没有换行也行；空行被跳过', () => {
    expect(parseCsv('a,b\r\n1,2\n3,4\r5,6').rows).toEqual([['a', 'b'], ['1', '2'], ['3', '4'], ['5', '6']])
    expect(parseCsv('a,b\n\n,,\n1,2\n').rows).toEqual([['a', 'b'], ['1', '2']])
  })
  it('保留空单元格和末尾的空单元格', () => {
    expect(parseCsv('a,b,c\n1,,\n,2,').rows).toEqual([['a', 'b', 'c'], ['1', '', ''], ['', '2', '']])
  })
  it('分号和制表符分隔的文件（某些地区的 Excel）也能识别', () => {
    expect(detectDelimiter('名称;类别\n上衣;上装')).toBe(';')
    expect(detectDelimiter('名称\t类别\n')).toBe('\t')
    expect(detectDelimiter('名称,类别;x')).toBe(',')
    expect(parseCsv('名称;类别\n白衬衫;上装').rows[1]).toEqual(['白衬衫', '上装'])
    expect(detectDelimiter('"a;b;c",d\n1,2')).toBe(',') // separators inside quotes do not count
  })
  it('引号没有闭合：说明哪一行，不返回半份数据', () => {
    expect(() => parseCsv('a,b\n"oops,1\n2,3')).toThrow('第 2 行的引号没有闭合')
  })
  it('单元格过长（可能不是衣物清单）：拒绝', () => {
    expect(() => parseCsv('a\n' + 'x'.repeat(30_000))).toThrow('过长')
  })
  it('行号按文件里的行数计算（包括引号里的换行），用于报告问题', () => {
    const result = parseCsv('a\n"1\n2"\nlast')
    expect(result.lines).toEqual([1, 2, 4])
  })
})

describe('文字编码', () => {
  it('UTF-8（带或不带 BOM）直接读；Excel 在中文系统里存的 GBK 也能读', () => {
    const utf8 = new TextEncoder().encode('名称,类别\n白衬衫,上装')
    expect(decodeCsvBytes(utf8)).toEqual({ text: '名称,类别\n白衬衫,上装', encoding: 'utf-8' })
    expect(decodeCsvBytes(new Uint8Array([0xef, 0xbb, 0xbf, ...utf8])).text).toBe('名称,类别\n白衬衫,上装')
    // "名称,类别\n白衬衫" in GBK
    const gbk = new Uint8Array([0xc3, 0xfb, 0xb3, 0xc6, 0x2c, 0xc0, 0xe0, 0xb1, 0xf0, 0x0a, 0xb0, 0xd7, 0xc9, 0xc0])
    expect(decodeCsvBytes(gbk)).toEqual({ text: '名称,类别\n白衫', encoding: 'gbk' })
  })
})

describe('导入：整体情况', () => {
  it('导出再导入：除了编号和照片，所有能保存的内容都回来', () => {
    const source = demoState()
    source.garments[0] = { ...source.garments[0]!, brand: '某,品牌', note: '换行\n备注 "引号"', productUrl: 'https://example.com/a?b=1', price: 239.5, seasons: ['春', '秋'], occasions: ['通勤'], tags: ['面试', 'Casual'], favorite: true }
    const back = plan(garmentsToCsv(source))
    expect(back.fatal).toBeNull()
    expect(back.rejected).toBe(0)
    expect(back.garments).toHaveLength(source.garments.length)
    for (const [i, original] of source.garments.entries()) {
      const got = back.garments[i]!
      for (const key of ['name', 'category', 'color', 'seasons', 'occasions', 'tags', 'availability', 'collection', 'shoppingStatus', 'brand', 'size', 'price', 'location', 'favorite', 'note', 'productUrl', 'accessory'] as const) expect(got[key], `${original.name}.${key}`).toEqual(original[key])
      expect(got.mediaId).toBeNull()
    }
  })
  it('已经在衣橱里的衣物（名称、类别、品牌、颜色、尺码相同）被跳过，不会重复；文件内的重复也只留一件', () => {
    const state = demoState()
    const again = plan(garmentsToCsv(state), state)
    expect(again.garments).toHaveLength(0)
    expect(again.skippedDuplicates).toBe(state.garments.length)
    const twice = plan(sheet({ 名称: '白衬衫', 类别: '上装', 颜色: '白色', 尺码: 'M' }, { 名称: ' 白衬衫 ', 类别: '上装', 颜色: '白色', 尺码: 'M' }))
    expect(twice.garments).toHaveLength(1)
    expect(twice.skippedDuplicates).toBe(1)
  })
  it('模板文件本身能导入（两件示例），且列名齐全', () => {
    const result = plan(importTemplateCsv())
    expect(result.fatal).toBeNull()
    expect(result.garments.map((g) => g.name)).toEqual(['示例：白衬衫', '示例：牛仔外套'])
    expect(result.garments[1]!.collection).toBe('wishlist')
    expect(result.garments[0]!.tags).toEqual(['基础款', '面试'])
    expect(result.issues.filter((i) => i.level === 'error')).toEqual([])
  })
  it('列顺序随意，英文列名也认；不认识的列被列出来；“穿着次数/最近穿着”不算多余', () => {
    const result = plan('Color,name,TYPE,穿着次数,颜色代码,Brand\n红色,红裙,dress,3,x,B')
    expect(result.fatal).toBeNull()
    expect(result.garments[0]).toMatchObject({ name: '红裙', category: 'one-pieces', color: '红色', brand: 'B' })
    expect(result.ignoredColumns).toEqual(['颜色代码'])
  })
})

describe('导入：整体性错误', () => {
  it('没有“名称”列：说明现在的第一行是什么', () => {
    const result = plan('类别,颜色\n上装,白色')
    expect(result.fatal).toContain('名称')
    expect(result.fatal).toContain('类别、颜色')
    expect(result.garments).toEqual([])
  })
  it('空文件、只有表头、引号坏掉、行数太多', () => {
    expect(plan('').fatal).toBe('文件是空的。')
    expect(plan('名称,类别').fatal).toContain('只有表头')
    expect(plan('名称\n"坏').fatal).toContain('引号')
    const many = '名称\n' + Array.from({ length: MAX_IMPORT_ROWS + 1 }, (_, i) => `衣${i}`).join('\n')
    expect(plan(many).fatal).toContain('一次最多导入')
  })
  it('衣橱放不下：超出的行被拒绝并说明', () => {
    const state = defaultState()
    state.garments = Array.from({ length: 9999 }, (_, i) => garmentSchema.parse({ id: `x${i}`, name: `n${i}`, category: 'tops', mediaId: null, color: '白色', colorHex: '#F4F4F0', seasons: [], occasions: [], availability: 'ready', collection: 'owned', shoppingStatus: 'purchased', accessory: 'other', cutout: null, tags: [], brand: '', size: '', price: null, location: '', note: '', productUrl: '', favorite: false, createdAt: NOW, updatedAt: NOW })) as Garment[]
    const result = plan('名称\nA\nB\nC', state)
    expect(result.garments).toHaveLength(1)
    expect(result.rejected).toBe(2)
    expect(result.issues.some((i) => i.message.includes('10000'))).toBe(true)
  })
})

describe('导入：每一行单独检查', () => {
  it('名称空：拒绝这一行，其余照常；报告的行号是文件里的行号', () => {
    const result = plan(sheet({ 名称: '好衣服', 类别: '上装' }, { 名称: '', 类别: '上装' }, { 名称: '另一件', 类别: '下装' }))
    expect(result.garments.map((g) => g.name)).toEqual(['好衣服', '另一件'])
    expect(result.issues).toContainEqual({ line: 3, level: 'error', message: '名称是空的，这一行没有导入。' })
    expect(result.rejected).toBe(1)
  })
  it('类别不认识：拒绝并列出可用类别；类别空：按上装并提醒；常见叫法（上衣、裤子、鞋）认得', () => {
    const result = plan(sheet({ 名称: '甲', 类别: '帽子' }, { 名称: '乙' }, { 名称: '丙', 类别: '裤子' }, { 名称: '丁', 类别: '鞋' }))
    expect(result.garments.map((g) => [g.name, g.category])).toEqual([['乙', 'tops'], ['丙', 'bottoms'], ['丁', 'shoes']])
    expect(result.issues.find((i) => i.level === 'error')!.message).toContain('可用：上装、下装')
    expect(result.issues.some((i) => i.level === 'warning' && i.message.includes('类别是空的'))).toBe(true)
  })
  it('颜色：常用色按名字（“白”也行）；十六进制色值保留；其他原样保存为灰色并提醒', () => {
    const result = plan(sheet({ 名称: '甲', 类别: '上装', 颜色: '白' }, { 名称: '乙', 类别: '上装', 颜色: '#aa11cc' }, { 名称: '丙', 类别: '上装', 颜色: '藏青' }))
    expect(result.garments.map((g) => [g.color, g.colorHex])).toEqual([['白色', '#F4F4F0'], ['#AA11CC', '#AA11CC'], ['藏青', '#9A9DA4']])
    expect(result.issues.filter((i) => i.level === 'warning').map((i) => i.message)).toEqual(['颜色“藏青”不在常用色里，原样保存，显示为灰色。'])
  })
  it('季节：春/夏、春夏、四季、全年都认；看不懂的内容提醒并忽略', () => {
    const result = plan(sheet({ 名称: '甲', 类别: '上装', 季节: '春/夏' }, { 名称: '乙', 类别: '上装', 季节: '秋冬' }, { 名称: '丙', 类别: '上装', 季节: '四季' }, { 名称: '丁', 类别: '上装', 季节: '春 雨季' }))
    expect(result.garments.map((g) => g.seasons)).toEqual([['春', '夏'], ['秋', '冬'], ['春', '夏', '秋', '冬'], ['春']])
    expect(result.issues.filter((i) => i.level === 'warning').some((i) => i.message.includes('雨季'))).toBe(true)
  })
  it('场合、状态、清单、购物状态：认得的转换；不认得的提醒并用默认；想买清单默认“考虑中”', () => {
    const result = plan(sheet({ 名称: '甲', 类别: '上装', 场景: '通勤/不存在', 状态: '洗护中', 清单: '想买清单' }, { 名称: '乙', 类别: '上装', 状态: '火星', 清单: '月球' }))
    expect(result.garments[0]).toMatchObject({ occasions: ['通勤'], availability: 'laundry', collection: 'wishlist', shoppingStatus: 'considering' })
    expect(result.garments[1]).toMatchObject({ availability: 'ready', collection: 'owned', shoppingStatus: 'purchased' })
    const messages = result.issues.map((i) => i.message).join('\n')
    expect(messages).toContain('场合“不存在”不认识')
    expect(messages).toContain('状态“火星”不认识')
    expect(messages).toContain('清单“月球”不认识')
  })
  it('价格：¥、$、千分位、“元”都能去掉；无效的留空并提醒；负数和过大也无效', () => {
    const prices = ['¥1,299.50', 'abc', '-5', '1000000', '88元', '$12']
    const result = plan(sheet(...prices.map((价格, i) => ({ 名称: `衣${i}`, 类别: '上装', 价格 }))))
    expect(result.garments.map((g) => g.price)).toEqual([1299.5, null, null, null, 88, 12])
    expect(result.issues.filter((i) => i.level === 'warning').length).toBe(3)
  })
  it('商品链接只接受 http(s)：javascript:、data:、缺少协议的都被丢弃并提醒', () => {
    const urls = ['https://example.com/x', 'javascript:alert(1)', 'data:text/html;base64,AAA', 'example.com/x']
    const result = plan(sheet(...urls.map((商品链接, i) => ({ 名称: `衣${i}`, 类别: '上装', 商品链接 }))))
    expect(result.garments.map((g) => g.productUrl)).toEqual(['https://example.com/x', '', '', ''])
    expect(result.issues.filter((i) => i.level === 'warning' && i.message.includes('商品链接')).length).toBe(3)
  })
  it('标签：解析；过多/过长提醒；喜欢：是/yes/1/✓ 都算', () => {
    const many = Array.from({ length: 12 }, (_, i) => `t${i}`).join('/')
    const result = plan(sheet({ 名称: '甲', 类别: '上装', 标签: '面试/出差 Casual', 喜欢: '是' }, { 名称: '乙', 类别: '上装', 标签: many, 喜欢: 'yes' }, { 名称: '丙', 类别: '上装', 喜欢: '1' }, { 名称: '丁', 类别: '上装', 喜欢: '否' }))
    expect(result.garments.map((g) => g.tags.length)).toEqual([3, 10, 0, 0])
    expect(result.garments.map((g) => g.favorite)).toEqual([true, true, true, false])
    expect(result.issues.some((i) => i.message.includes('最多 10 个'))).toBe(true)
  })
  it('添加日期：认 2024-03-05、2024/3/5、2024年3月5日；无效就用今天；不存在的日期（2月30日）无效', () => {
    const dates = ['2024-03-05', '2024/3/5', '2024年3月5日', '2024-02-30', '昨天']
    const result = plan(sheet(...dates.map((添加日期, i) => ({ 名称: `衣${i}`, 类别: '上装', 添加日期 }))))
    expect(result.garments.map((g) => g.createdAt.slice(0, 10))).toEqual(['2024-03-05', '2024-03-05', '2024-03-05', '2026-06-01', '2026-06-01'])
  })
  it('配饰按名字猜类型，搭配台才知道围巾放哪里', () => {
    const rows = [['羊毛围巾', '配饰'], ['渔夫帽', '配饰'], ['皮腰带', '配饰'], ['银项链', '配饰'], ['手帕', '配饰'], ['围巾', '上装']]
    const result = plan(sheet(...rows.map(([名称, 类别]) => ({ 名称: 名称!, 类别: 类别! }))))
    expect(result.garments.map((g) => g.accessory)).toEqual(['scarf', 'hat', 'belt', 'jewelry', 'other', 'other'])
  })
  it('过长的名称、备注被截断并提醒', () => {
    const result = plan(sheet({ 名称: '长'.repeat(100), 类别: '上装', 备注: 'x'.repeat(2500) }))
    expect(result.garments[0]!.name).toHaveLength(80)
    expect(result.garments[0]!.note).toHaveLength(2000)
    expect(result.issues.filter((i) => i.level === 'warning')).toHaveLength(2)
  })
})

describe('导入：安全', () => {
  it('导出时为防公式加的单引号会还原；人自己写的、不是公式开头的单引号保留', () => {
    expect(unguardCell("'=SUM(A1)")).toBe('=SUM(A1)')
    expect(unguardCell("'+1")).toBe('+1')
    expect(unguardCell("'hello")).toBe("'hello")
    const state = defaultState()
    state.garments = [garmentSchema.parse({ id: 'f', name: '=HYPERLINK("http://evil")', category: 'tops', mediaId: null, color: '白色', colorHex: '#F4F4F0', seasons: [], occasions: [], availability: 'ready', collection: 'owned', shoppingStatus: 'purchased', accessory: 'other', cutout: null, tags: [], brand: '', size: '', price: null, location: '', note: '+cmd', productUrl: '', favorite: false, createdAt: NOW, updatedAt: NOW })]
    const csv = garmentsToCsv(state)
    expect(csv).toContain("'=HYPERLINK")                       // the file is safe to open in a spreadsheet
    const back = plan(csv)
    expect(back.garments[0]!.name).toBe('=HYPERLINK("http://evil")') // and the app gets the original text back
    expect(csvCell('=1+1')).toBe("'=1+1")
  })
  it('导入的文字只是文字：HTML 和脚本片段原样保存，不会被执行（界面一律按文本显示）；控制字符被去掉', () => {
    const result = plan(sheet({ 名称: '<img src=x onerror=alert(1)>', 类别: '上装', 备注: 'a\u0007b' }))
    expect(result.garments[0]!.name).toBe('<img src=x onerror=alert(1)>')
    expect(result.garments[0]!.note).toBe('ab')
  })
  it('导入不会带来照片或抠图，也不会碰穿着历史', () => {
    const result = plan(sheet({ 名称: '甲', 类别: '上装' }))
    expect(result.garments[0]).toMatchObject({ mediaId: null, cutout: null })
  })
  it('5000 行的文件在一两秒内算完', () => {
    const lines = Array.from({ length: MAX_IMPORT_ROWS }, (_, i) => `衣物${i},上装,白色,春/夏,通勤,标签${i % 7}/基础款,可穿,已有衣橱,品牌${i % 20},M,${i},衣柜,,备注${i},https://example.com/${i},2025-01-02`)
    const started = performance.now()
    const result = plan(`${HEAD}\n${lines.join('\n')}`)
    expect(performance.now() - started).toBeLessThan(3000)
    expect(result.garments).toHaveLength(MAX_IMPORT_ROWS)
  })
})
