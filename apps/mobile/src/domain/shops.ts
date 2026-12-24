import type { CatalogItem } from './catalog'
import type { Garment } from './schema'

/**
 * Shops people buy clothes from. The app never contacts one: it only builds an address, and a shop opens in its own window when somebody
 * taps it. What is passed on is the address and nothing else (platform/openLink.ts leaves out where the visitor came from).
 */
export const SHOPS = [
  { id: 'jd', name: '京东', hosts: ['jd.com', 'jd.hk', '3.cn'], search: true },
  { id: 'tmall', name: '天猫', hosts: ['tmall.com', 'tmall.hk'], search: true },
  { id: 'amazon', name: '亚马逊', hosts: ['amazon.com', 'amazon.cn', 'amazon.co.jp', 'amazon.co.uk', 'amazon.de', 'amazon.fr', 'amazon.it', 'amazon.es', 'amazon.ca', 'amazon.com.au', 'amazon.sg', 'amzn.to', 'amzn.asia', 'amzn.eu', 'a.co'], search: true },
  { id: 'taobao', name: '淘宝', hosts: ['taobao.com', 'tb.cn'], search: false },
] as const
export type ShopId = typeof SHOPS[number]['id']
export type Shop = typeof SHOPS[number]
export const MAX_LINK = 2048

/** A web address that is safe to open: http(s), a real host name, no user name or password hidden in it. Everything else is null. */
export function safeLink(value: string): URL | null {
  const text = value.trim()
  if (!text || text.length > MAX_LINK || /\s/.test(text)) return null
  let url: URL
  try { url = new URL(text) } catch { return null }
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || !url.hostname.includes('.')) return null
  return url
}

/** Which shop an address belongs to. The host must be the shop's own domain or below it: "jd.com.example.net" is not 京东. */
export function shopOf(value: string): Shop | null {
  const host = safeLink(value)?.hostname.toLowerCase()
  return host ? SHOPS.find((shop) => shop.hosts.some((own) => host === own || host.endsWith(`.${own}`))) ?? null : null
}

/** The address to open for a saved product link: shops always over https, other sites as they were saved. */
export function productLink(value: string): string | null {
  const url = safeLink(value)
  if (!url) return null
  if (shopOf(value)) url.protocol = 'https:'
  return url.toString()
}
export const linkName = (value: string): string => shopOf(value)?.name ?? '其他网站'

/**
 * Shops' apps share a product as a sentence with the address somewhere in it ("【淘宝】https://m.tb.cn/… 「白色T恤」点击链接直接打开").
 * This finds the address in such a text. A plain address comes back as it is; a text without one comes back empty.
 */
export function linkInText(text: string): string {
  const trimmed = text.trim()
  if (safeLink(trimmed)) return trimmed
  const found = trimmed.match(/https?:\/\/[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+/g) ?? []
  const links = found.map((link) => link.replace(/[)\],.;:!?'"]+$/, '')).filter((link) => safeLink(link))
  return links.find((link) => shopOf(link)) ?? links[0] ?? ''
}

/** What the product is called in such a text: the part in 「」, or else whatever stands before the address. Empty when there is nothing usable. */
export function titleInText(text: string): string {
  const quoted = text.match(/「([^」]{2,})」/)?.[1]
  const before = text.split(/https?:\/\//)[0]!.replace(/【[^】]*】/g, ' ')
  return (quoted ?? before).replace(/\s+/g, ' ').trim().slice(0, 80)
}

/** A wish-list garment made from a copied product link; its picture, kind and price are filled in by hand. Null when the text has no usable address. */
export function garmentFromLink(text: string, id: string, now = new Date().toISOString()): Garment | null {
  const productUrl = linkInText(text)
  if (!productUrl) return null
  return {
    id, name: titleInText(text) || `${linkName(productUrl)}里看中的`, category: 'tops', mediaId: null, color: '白色', colorHex: '#F4F4F0', seasons: [], occasions: [],
    availability: 'ready', collection: 'wishlist', shoppingStatus: 'considering', accessory: 'other', cutout: null, tags: [], brand: '', size: '', price: null, location: '', note: '',
    productUrl, catalogId: '', favorite: false, createdAt: now, updatedAt: now,
  }
}

/** Search pages, checked in a browser on 2026-12-23; docs/shopping.md says what each one does and why Amazon is the .com shop. */
const SEARCH: Record<'jd' | 'tmall' | 'amazon', (words: { zh: string, en: string }) => string> = {
  jd: ({ zh }) => `https://search.jd.com/Search?keyword=${encodeURIComponent(zh)}&enc=utf-8`,
  tmall: ({ zh }) => `https://s.taobao.com/search?q=${encodeURIComponent(zh)}&tab=mall`,
  amazon: ({ zh, en }) => `https://www.amazon.com/s?k=${encodeURIComponent(en || zh)}`,
}
export interface ShopLink { shop: ShopId, name: string, url: string, /** One exact product, or a search for the same kind of piece. */ exact: boolean, /** As it is shown, with its currency. */ price?: string }

/** One entry per shop: the exact product where a source knows it, otherwise a search. */
export function shopLinks(words: { zh: string, en: string }, offers: CatalogItem['offers'] = []): ShopLink[] {
  return (Object.keys(SEARCH) as Array<keyof typeof SEARCH>).map((id) => {
    const name = SHOPS.find((shop) => shop.id === id)!.name
    const offer = offers.find((o) => o.shop === id && shopOf(o.url)?.id === id), url = offer && productLink(offer.url)
    return url ? { shop: id, name, url, exact: true, ...(offer.price === undefined ? {} : { price: `${offer.currency === 'USD' ? 'US$' : '¥'}${offer.price}` }) } : { shop: id, name, url: SEARCH[id](words), exact: false }
  })
}

/** What to search for when somebody wants more of something they already have on their list. */
export function garmentWords(garment: Pick<Garment, 'name' | 'brand' | 'color'>): { zh: string, en: string } {
  const name = garment.name.trim()
  return { zh: [garment.brand.trim(), name.includes(garment.color.replace('色', '')) ? '' : garment.color, name].filter(Boolean).join(' ').slice(0, 80), en: '' }
}
