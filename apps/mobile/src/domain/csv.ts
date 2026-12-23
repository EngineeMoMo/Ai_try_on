import { CATEGORIES, type WardrobeState } from './schema'
import { garmentUsage } from './stats'
import { dateKey } from './outfits'

const AVAILABILITY = { ready: '可穿', laundry: '洗护中', stored: '已收起' } as const
const SHOPPING = { considering: '考虑中', purchased: '已买入', passed: '暂时不买', returned: '已退货' } as const

/**
 * Spreadsheet apps run text starting with = + - @ (or a tab/CR) as a formula. Photos, names and notes are
 * user text, so neutralise those with a leading apostrophe instead of trusting the file to be opened safely.
 */
export function csvCell(value: string | number | boolean | null | undefined): string {
  let text = value === null || value === undefined ? '' : String(value)
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

export const CSV_HEADER = ['名称', '类别', '颜色', '季节', '场景', '标签', '状态', '清单', '购物状态', '品牌', '尺码', '价格', '收纳位置', '喜欢', '穿着次数', '最近穿着', '备注', '商品链接', '添加日期']

/** One row per garment (wardrobe and wish list), UTF-8 with BOM so Excel reads Chinese correctly. */
export function garmentsToCsv(state: WardrobeState, today = dateKey()): string {
  const usage = new Map(garmentUsage(state, today).map((u) => [u.garment.id, u]))
  const rows = state.garments.map((g) => {
    const u = usage.get(g.id)
    return [
      g.name, CATEGORIES.find((c) => c.id === g.category)?.label ?? g.category, g.color, g.seasons.join('/'), g.occasions.join('/'), g.tags.join('/'),
      AVAILABILITY[g.availability], g.collection === 'owned' ? '已有衣橱' : '想买清单', SHOPPING[g.shoppingStatus], g.brand, g.size, g.price,
      g.location, g.favorite ? '是' : '', u?.wears ?? '', u?.lastWorn ?? '', g.note, g.productUrl, g.createdAt.slice(0, 10),
    ].map(csvCell).join(',')
  })
  return '﻿' + [CSV_HEADER.map(csvCell).join(','), ...rows].join('\r\n') + '\r\n'
}
