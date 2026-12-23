import type { WardrobeState, Garment, Category, MediaAsset, AccessoryType } from './schema'
import { defaultState } from './schema'
import { dateKey, shiftDay } from './outfits'

const items: Array<{ name: string, category: Category, color: string, hex: string, image: string, price: number, accessory?: AccessoryType, tags?: string[] }> = [
  { name: '蓝色条纹衬衫', category: 'tops', color: '蓝色', hex: '#91A8C9', image: 'shirt', price: 239, tags: ['通勤', '基础款'] },
  { name: '燕麦色针织衫', category: 'tops', color: '米色', hex: '#D5C8B1', image: 'knit', price: 329, tags: ['秋冬', '柔软'] },
  { name: '白色基础 T 恤', category: 'tops', color: '白色', hex: '#F4F4F0', image: 'tee', price: 99, tags: ['基础款', '打底'] },
  { name: '靛蓝直筒牛仔裤', category: 'bottoms', color: '蓝色', hex: '#526C92', image: 'jeans', price: 299, tags: ['周末', '基础款'] },
  { name: '炭灰色垂感长裤', category: 'bottoms', color: '灰色', hex: '#656C78', image: 'trousers', price: 269, tags: ['通勤', '面试'] },
  { name: '海军蓝连衣裙', category: 'one-pieces', color: '蓝色', hex: '#3D557B', image: 'dress', price: 469 },
  { name: '短款米色风衣', category: 'outerwear', color: '米色', hex: '#CFC0A4', image: 'coat', price: 599 },
  { name: '奶白色休闲鞋', category: 'shoes', color: '白色', hex: '#F4F4F0', image: 'shoes', price: 329 },
  { name: '焦糖色通勤包', category: 'bags', color: '棕色', hex: '#A87D53', image: 'bag', price: 399 },
  { name: '玫瑰红羊毛围巾', category: 'accessories', accessory: 'scarf', color: '红色', hex: '#B76470', image: 'scarf', price: 189 },
  { name: '黑色渔夫帽', category: 'accessories', accessory: 'hat', color: '黑色', hex: '#2F333D', image: 'hat', price: 129 },
]
export function demoState(): WardrobeState {
  const state = defaultState()
  const now = new Date().toISOString()
  state.settings = { ...state.settings, season: '秋', occasion: '通勤', temperature: 18, onboardingDone: true }
  state.media = items.map((item, index): MediaAsset => ({
    id: `demo-media-${index}`, kind: 'garment', storage: 'bundled', path: `/static/demo/${item.image}.svg`, mime: 'image/svg+xml',
    size: 0, createdAt: now, name: `${item.name}（示例插画）`,
  }))
  state.garments = items.map((item, index): Garment => ({
    id: `demo-garment-${index}`, name: item.name, category: item.category, mediaId: `demo-media-${index}`,
    color: item.color, colorHex: item.hex, seasons: ['春', '夏', '秋', '冬'], occasions: ['日常', '通勤', '约会'],
    collection: 'owned', availability: index === 2 ? 'laundry' : 'ready', shoppingStatus: 'purchased',
    brand: '', size: 'M', price: item.price, location: index < 4 ? '衣柜左侧' : '衣柜右侧', note: '演示衣物，不是真实衣橱。',
    productUrl: '', accessory: item.accessory ?? 'other', cutout: null, tags: item.tags ?? [], favorite: index === 0 || index === 5, createdAt: now, updatedAt: now,
  }))
  state.outfits = [
    { id: 'demo-outfit-1', name: '舒服一点去上班', garmentIds: ['demo-garment-0', 'demo-garment-4', 'demo-garment-7', 'demo-garment-8'], occasion: '通勤', note: '', createdAt: now },
    { id: 'demo-outfit-2', name: '周末散步', garmentIds: ['demo-garment-1', 'demo-garment-3', 'demo-garment-7'], occasion: '日常', note: '', createdAt: now },
  ]
  state.plans = [
    { id: 'demo-plan-1', date: dateKey(), outfitId: 'demo-outfit-1', occasion: '通勤', note: '' },
    { id: 'demo-plan-2', date: shiftDay(dateKey(), 2), outfitId: 'demo-outfit-2', occasion: '日常', note: '' },
  ]
  return state
}
