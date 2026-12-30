import type { WardrobeState, Garment, MediaAsset } from './schema'
import { defaultState } from './schema'
import { catalogItem, finishedCutout } from './catalog'
import { dateKey, shiftDay } from './outfits'

/**
 * The sample wardrobe wears the built-in pictures under everyday names, so it looks like a wardrobe without showing anybody's clothes.
 * Every piece has its photo and the cut-out of it, as one's own clothes have once they were tried on.
 */
const items: Array<{ piece: string, name: string, price: number, tags?: string[] }> = [
  { piece: 'stripe-shirt', name: '蓝色条纹衬衫', price: 239, tags: ['通勤', '基础款'] },
  { piece: 'oat-knit', name: '燕麦色针织衫', price: 329, tags: ['秋冬', '柔软'] },
  { piece: 'white-tee', name: '白色基础 T 恤', price: 99, tags: ['基础款', '打底'] },
  { piece: 'straight-jeans', name: '靛蓝直筒牛仔裤', price: 299, tags: ['周末', '基础款'] },
  { piece: 'charcoal-slacks', name: '炭灰色垂感长裤', price: 269, tags: ['通勤', '面试'] },
  { piece: 'navy-tea-dress', name: '海军蓝碎花连衣裙', price: 469 },
  { piece: 'beige-trench', name: '米色风衣', price: 599 },
  { piece: 'white-sneakers', name: '奶白色休闲鞋', price: 329 },
  { piece: 'caramel-bag', name: '焦糖色通勤包', price: 399 },
  { piece: 'plaid-scarf', name: '蓝灰格纹围巾', price: 189 },
  { piece: 'mustard-beanie', name: '姜黄毛线帽', price: 129 },
]
export function demoState(): WardrobeState {
  const state = defaultState()
  const now = new Date().toISOString()
  state.settings = { ...state.settings, occasion: '通勤', onboardingDone: true }
  const pieces = items.map((item) => ({ ...item, look: catalogItem(`catalog-${item.piece}`)! }))
  state.media = pieces.flatMap((item, index): MediaAsset[] => [
    { id: `demo-media-${index}`, kind: 'garment', storage: 'bundled', path: item.look.photo, mime: 'image/webp', size: 0, createdAt: now, name: `${item.name}（示例图片）` },
    { id: `demo-cutout-${index}`, kind: 'cutout', storage: 'bundled', path: item.look.image, mime: 'image/webp', size: 0, createdAt: now, name: `${item.name}（示例图片）-抠图` },
  ])
  state.garments = pieces.map((item, index): Garment => ({
    id: `demo-garment-${index}`, name: item.name, category: item.look.category, mediaId: `demo-media-${index}`,
    color: item.look.color, colorHex: item.look.colorHex, seasons: ['春', '夏', '秋', '冬'], occasions: ['日常', '通勤', '约会'],
    collection: 'owned', availability: index === 2 ? 'laundry' : 'ready', shoppingStatus: 'purchased',
    brand: '', size: 'M', price: item.price, location: index < 4 ? '衣柜左侧' : '衣柜右侧', note: '',
    productUrl: '', catalogId: item.look.id, accessory: item.look.accessory ?? 'other', cutout: finishedCutout(`demo-cutout-${index}`), tags: item.tags ?? [], favorite: index === 0 || index === 5, createdAt: now, updatedAt: now,
  }))
  state.outfits = [
    { id: 'demo-outfit-1', name: '上班', garmentIds: ['demo-garment-0', 'demo-garment-4', 'demo-garment-7', 'demo-garment-8'], occasion: '通勤', note: '', createdAt: now },
    { id: 'demo-outfit-2', name: '周末出门', garmentIds: ['demo-garment-1', 'demo-garment-3', 'demo-garment-7'], occasion: '日常', note: '', createdAt: now },
  ]
  state.plans = [
    { id: 'demo-plan-1', date: dateKey(), outfitId: 'demo-outfit-1', occasion: '通勤', note: '' },
    { id: 'demo-plan-2', date: shiftDay(dateKey(), 2), outfitId: 'demo-outfit-2', occasion: '日常', note: '' },
  ]
  return state
}
