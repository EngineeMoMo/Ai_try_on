import type { AccessoryType, Category, Garment, MediaAsset, Outfit, WardrobeState } from './schema'
import { SEASONS } from './schema'
import type { ShopId } from './shops'

/** A place where one exact product can be bought. The built-in pieces have none; pieces from a shop would bring their own (docs/shopping.md). */
export interface Offer { shop: ShopId, url: string, price?: number, /** Yuan unless it says otherwise: Amazon opens the American shop. */ currency?: 'CNY' | 'USD', title?: string }
export interface CatalogItem {
  /** Never change or reuse an id: garments people have kept point back to it. */
  id: string
  name: string, category: Category, color: string, colorHex: string
  seasons: Garment['seasons'], occasions: Outfit['occasion'][], accessory?: AccessoryType
  /** Transparent picture, cut close to the garment, drawn by tools/assets/create-catalogue.py. */
  image: string
  /** What to type into a shop to find the same kind of piece. */
  search: { zh: string, en: string }
  offers?: Offer[]
}

const ALL = [...SEASONS]
type Row = [slug: string, name: string, category: Category, color: string, hex: string, seasons: Garment['seasons'], occasions: Outfit['occasion'][], zh: string, en: string, accessory?: AccessoryType]
const ROWS: Row[] = [
  ['white-tee', '白色圆领 T 恤', 'tops', '白色', '#F1F0EC', ['春', '夏', '秋'], ['日常', '出游'], '白色 圆领 T恤 纯棉', 'white crew neck t-shirt'],
  ['breton-tee', '海魂条纹长袖衫', 'tops', '蓝色', '#8E9BB8', ['春', '秋'], ['日常', '出游'], '海魂衫 条纹 长袖 T恤', 'breton striped long sleeve shirt'],
  ['stripe-shirt', '蓝白条纹衬衫', 'tops', '蓝色', '#B4C6E0', ['春', '夏', '秋'], ['通勤', '日常'], '蓝白 条纹 衬衫 长袖', 'blue white striped button down shirt'],
  ['oat-knit', '燕麦色针织衫', 'tops', '米色', '#D3C6AC', ['秋', '冬'], ['日常', '通勤'], '燕麦色 圆领 针织衫', 'oatmeal crew neck knit sweater'],
  ['green-hoodie', '墨绿连帽卫衣', 'tops', '绿色', '#46705E', ['春', '秋', '冬'], ['日常', '运动'], '墨绿 连帽 卫衣', 'dark green pullover hoodie'],
  ['black-turtleneck', '黑色高领打底衫', 'tops', '黑色', '#2C2E36', ['秋', '冬'], ['通勤', '日常'], '黑色 高领 打底衫 针织', 'black ribbed turtleneck'],
  ['wine-cardigan', '酒红针织开衫', 'tops', '红色', '#8A3046', ['春', '秋', '冬'], ['日常', '约会'], '酒红 V领 针织开衫', 'burgundy v neck cardigan'],
  ['pink-polo', '浅粉 Polo 衫', 'tops', '粉色', '#E5CACA', ['春', '夏'], ['日常', '运动'], '浅粉 Polo衫 短袖', 'light pink polo shirt'],
  ['straight-jeans', '靛蓝直筒牛仔裤', 'bottoms', '蓝色', '#4C6FA3', ALL, ['日常', '出游'], '靛蓝 直筒 牛仔裤', 'indigo straight leg jeans'],
  ['khaki-chinos', '卡其休闲裤', 'bottoms', '米色', '#CBB084', ['春', '夏', '秋'], ['通勤', '日常'], '卡其色 休闲裤 直筒', 'khaki chino pants'],
  ['charcoal-slacks', '炭灰垂感西裤', 'bottoms', '灰色', '#4E525C', ALL, ['通勤', '正式'], '炭灰色 垂感 西裤', 'charcoal pleated dress pants'],
  ['grey-joggers', '灰色束脚运动裤', 'bottoms', '灰色', '#A9ADB2', ['春', '秋', '冬'], ['运动', '日常'], '灰色 束脚 运动裤', 'grey jogger sweatpants'],
  ['teal-pleats', '孔雀蓝百褶长裙', 'bottoms', '蓝色', '#2F6A7A', ['春', '夏', '秋'], ['约会', '通勤'], '孔雀蓝 百褶 半身裙 长款', 'teal pleated midi skirt'],
  ['caramel-skirt', '焦糖色排扣半裙', 'bottoms', '棕色', '#B8743A', ['春', '秋', '冬'], ['约会', '日常'], '焦糖色 排扣 A字 半身裙', 'caramel button front a line skirt'],
  ['denim-shorts', '浅蓝牛仔短裤', 'bottoms', '蓝色', '#8FB1DC', ['夏'], ['出游', '日常'], '浅蓝 牛仔 短裤 宽松', 'light blue denim shorts'],
  ['navy-tea-dress', '藏青碎花连衣裙', 'one-pieces', '蓝色', '#364A75', ['春', '夏', '秋'], ['约会', '出游'], '藏青 碎花 连衣裙 V领', 'navy floral v neck midi dress'],
  ['black-slip-dress', '黑色吊带裙', 'one-pieces', '黑色', '#2B2C34', ['夏', '秋'], ['约会', '正式'], '黑色 吊带裙 缎面', 'black satin slip dress'],
  ['red-dress', '红色无袖连衣裙', 'one-pieces', '红色', '#C23F42', ['春', '夏'], ['约会', '正式'], '红色 无袖 连衣裙 收腰', 'red sleeveless fit and flare dress'],
  ['sage-shirt-dress', '豆绿系带衬衫裙', 'one-pieces', '绿色', '#8AA184', ['春', '夏', '秋'], ['通勤', '日常'], '豆绿色 衬衫裙 系带', 'sage green belted shirt dress'],
  ['navy-blazer', '藏青西装外套', 'outerwear', '蓝色', '#2D3B5B', ['春', '秋', '冬'], ['通勤', '正式'], '藏青色 西装外套', 'navy blazer'],
  ['beige-trench', '米色双排扣风衣', 'outerwear', '米色', '#D0B083', ['春', '秋'], ['通勤', '日常'], '米色 双排扣 风衣', 'beige double breasted trench coat'],
  ['cream-puffer', '奶白短款羽绒服', 'outerwear', '白色', '#E3DED1', ['冬'], ['日常', '出游'], '奶白色 短款 羽绒服', 'cream short puffer jacket'],
  ['white-sneakers', '白色休闲鞋', 'shoes', '白色', '#EFEEE9', ALL, ['日常', '运动', '出游'], '白色 休闲鞋 小白鞋', 'white leather sneakers'],
  ['brown-boots', '棕色切尔西靴', 'shoes', '棕色', '#7C4C2D', ['秋', '冬'], ['日常', '通勤'], '棕色 切尔西靴', 'brown chelsea boots'],
  ['canvas-tote', '帆布托特包', 'bags', '米色', '#DDD5C2', ALL, ['日常', '出游'], '帆布 托特包 拼皮', 'canvas tote bag leather trim'],
  ['caramel-bag', '焦糖色手提包', 'bags', '棕色', '#AE6F3E', ALL, ['通勤', '约会'], '焦糖色 手提包 通勤', 'caramel leather handbag'],
  ['plaid-scarf', '蓝灰格纹围巾', 'accessories', '蓝色', '#8290A6', ['秋', '冬'], ['日常', '通勤'], '蓝灰 格纹 羊毛围巾', 'blue grey plaid wool scarf', 'scarf'],
  ['mustard-beanie', '姜黄毛线帽', 'accessories', '黄色', '#E0A12E', ['秋', '冬'], ['日常', '出游'], '姜黄色 毛线帽 冷帽', 'mustard ribbed beanie', 'hat'],
]
export const CATALOG: readonly CatalogItem[] = ROWS.map(([slug, name, category, color, colorHex, seasons, occasions, zh, en, accessory]) => ({
  id: `catalog-${slug}`, name, category, color, colorHex, seasons, occasions, image: `/static/catalog/${slug}.webp`, search: { zh, en }, ...(accessory ? { accessory } : {}),
}))

const EPOCH = '2026-12-23T00:00:00.000Z'
const mediaIdOf = (item: CatalogItem) => `${item.id}-picture`
/** A piece as a garment, so the studio and the try-on can use it like any other. It is not part of the wardrobe until somebody keeps it. */
export function catalogGarment(item: CatalogItem): Garment {
  return {
    id: item.id, name: item.name, category: item.category, mediaId: mediaIdOf(item), color: item.color, colorHex: item.colorHex, seasons: [...item.seasons], occasions: [...item.occasions],
    availability: 'ready', collection: 'wishlist', shoppingStatus: 'considering', accessory: item.accessory ?? 'other', cutout: null, tags: [], brand: '', size: '', price: null, location: '', note: '',
    productUrl: item.offers?.[0]?.url ?? '', catalogId: item.id, favorite: false, createdAt: EPOCH, updatedAt: EPOCH,
  }
}
export function catalogPicture(item: CatalogItem): MediaAsset {
  return { id: mediaIdOf(item), kind: 'garment', storage: 'bundled', path: item.image, mime: 'image/webp', size: 0, createdAt: EPOCH, name: item.name }
}
export const CATALOG_GARMENTS: readonly Garment[] = CATALOG.map(catalogGarment)
export const CATALOG_PICTURES: readonly MediaAsset[] = CATALOG.map(catalogPicture)
const byId = new Map(CATALOG.map((item) => [item.id, item]))
export const catalogItem = (id: string): CatalogItem | undefined => byId.get(id)
export const isCatalogId = (id: string): boolean => byId.has(id)
/** The wardrobe with the built-in pieces hung next to it: for looking and trying, never for saving. */
export const withCatalog = (state: WardrobeState): WardrobeState => ({ ...state, garments: [...state.garments, ...CATALOG_GARMENTS] })
/** The wardrobe as if the built-in pieces belonged to it, so a suggestion can be made from them. */
export const borrowCatalog = (state: WardrobeState): WardrobeState => ({ ...state, garments: [...state.garments, ...CATALOG_GARMENTS.map((g) => ({ ...g, collection: 'owned' as const }))] })
/** The garment somebody already made from this piece, if there is one. */
export const keptPiece = (garments: readonly Garment[], itemId: string): Garment | undefined => garments.find((g) => g.catalogId === itemId)
