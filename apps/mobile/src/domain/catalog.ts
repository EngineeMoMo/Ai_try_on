import { CUTOUT_METHOD } from './cutout'
import type { AccessoryType, Category, CutoutRecord, Garment, MediaAsset, Outfit, WardrobeState } from './schema'
import { SEASONS } from './schema'
import type { ShopId } from './shops'

/** A place where one exact product can be bought. The built-in pieces have none; pieces from a shop would bring their own (docs/shopping.md). */
export interface Offer { shop: ShopId, url: string, price?: number, /** Yuan unless it says otherwise: Amazon opens the American shop. */ currency?: 'CNY' | 'USD', title?: string }
export interface CatalogItem {
  /** Never change or reuse an id: garments people have kept point back to it. */
  id: string
  name: string, category: Category, color: string, colorHex: string
  seasons: Garment['seasons'], occasions: Outfit['occasion'][], accessory?: AccessoryType
  /** The piece as a shop photographs it, on a plain backdrop (tools/assets/generate-pictures.py). */
  photo: string
  /** The same picture without its backdrop, cut close to the garment by the app's own cut-out (tools/assets/prepare-pictures.mjs). */
  image: string
  /**
   * How far the piece reaches down somebody who wears it, as a share of their height: from the shoulders for tops, coats and dresses,
   * from the waist for trousers and skirts. With it an outfit shows a coat longer than a jacket and shorts shorter than jeans, whatever
   * size their pictures happen to have. Shoes, bags and accessories have none.
   */
  reach?: number
  /**
   * Where the shoulders begin in the cut-out, as a share of its height: what is above them is the collar or a hood, and belongs around
   * the neck. A high collar is a seventh of its picture, straps begin at the very top. Trousers and skirts hang from their upper edge: 0.
   */
  shoulders?: number
  /** What to type into a shop to find the same kind of piece. */
  search: { zh: string, en: string }
  offers?: Offer[]
}

const ALL = [...SEASONS]
/** The colour and the shoulders are what tools/assets/prepare-pictures.mjs measured on the picture: the colour of the lighter half of the piece, or of the darker half where it is striped or printed on a pale ground. */
type Row = [slug: string, name: string, category: Category, color: string, hex: string, seasons: Garment['seasons'], occasions: Outfit['occasion'][], zh: string, en: string, reach: number, shoulders: number, accessory?: AccessoryType]
const ROWS: Row[] = [
  ['white-tee', '白色圆领 T 恤', 'tops', '白色', '#E7E8EB', ['春', '夏', '秋'], ['日常', '出游'], '白色 圆领 T恤 纯棉', 'white crew neck t-shirt', .38, .09],
  ['breton-tee', '海魂条纹长袖衫', 'tops', '蓝色', '#3F4355', ['春', '秋'], ['日常', '出游'], '海魂衫 条纹 长袖 T恤', 'breton striped long sleeve shirt', .38, .06],
  ['stripe-shirt', '蓝白条纹衬衫', 'tops', '蓝色', '#CED6E3', ['春', '夏', '秋'], ['通勤', '日常'], '蓝白 条纹 衬衫 长袖', 'blue white striped button down shirt', .43, .12],
  ['oat-knit', '燕麦色针织衫', 'tops', '米色', '#C5B5A2', ['秋', '冬'], ['日常', '通勤'], '燕麦色 圆领 针织衫', 'oatmeal crew neck knit sweater', .37, .07],
  ['green-hoodie', '墨绿连帽卫衣', 'tops', '绿色', '#3B5647', ['春', '秋', '冬'], ['日常', '运动'], '墨绿 连帽 卫衣', 'dark green pullover hoodie', .40, .14],
  ['black-turtleneck', '黑色高领打底衫', 'tops', '黑色', '#1B1B1D', ['秋', '冬'], ['通勤', '日常'], '黑色 高领 打底衫 针织', 'black ribbed turtleneck', .40, .14],
  ['wine-cardigan', '酒红针织开衫', 'tops', '红色', '#511D25', ['春', '秋', '冬'], ['日常', '约会'], '酒红 V领 针织开衫', 'burgundy v neck cardigan', .36, .07],
  ['pink-polo', '浅粉 Polo 衫', 'tops', '粉色', '#EACECF', ['春', '夏'], ['日常', '运动'], '浅粉 Polo衫 短袖', 'light pink polo shirt', .40, .13],
  ['straight-jeans', '靛蓝直筒牛仔裤', 'bottoms', '蓝色', '#46617F', ALL, ['日常', '出游'], '靛蓝 直筒 牛仔裤', 'indigo straight leg jeans', .55, 0],
  ['khaki-chinos', '卡其休闲裤', 'bottoms', '米色', '#C1B091', ['春', '夏', '秋'], ['通勤', '日常'], '卡其色 休闲裤 直筒', 'khaki chino pants', .55, 0],
  ['charcoal-slacks', '炭灰垂感西裤', 'bottoms', '灰色', '#626265', ALL, ['通勤', '正式'], '炭灰色 垂感 西裤', 'charcoal pleated dress pants', .56, 0],
  ['grey-joggers', '灰色束脚运动裤', 'bottoms', '灰色', '#BCBDBB', ['春', '秋', '冬'], ['运动', '日常'], '灰色 束脚 运动裤', 'grey jogger sweatpants', .54, 0],
  ['teal-pleats', '孔雀蓝百褶长裙', 'bottoms', '蓝色', '#1D5068', ['春', '夏', '秋'], ['约会', '通勤'], '孔雀蓝 百褶 半身裙 长款', 'teal pleated midi skirt', .46, 0],
  ['caramel-skirt', '焦糖色排扣半裙', 'bottoms', '棕色', '#94613E', ['春', '秋', '冬'], ['约会', '日常'], '焦糖色 排扣 A字 半身裙', 'caramel button front a line skirt', .40, 0],
  ['denim-shorts', '浅蓝牛仔短裤', 'bottoms', '蓝色', '#748FA8', ['夏'], ['出游', '日常'], '浅蓝 牛仔 短裤 宽松', 'light blue denim shorts', .27, 0],
  ['navy-tea-dress', '藏青碎花连衣裙', 'one-pieces', '蓝色', '#161928', ['春', '夏', '秋'], ['约会', '出游'], '藏青 碎花 连衣裙 V领', 'navy floral v neck midi dress', .68, .05],
  ['black-slip-dress', '黑色吊带裙', 'one-pieces', '黑色', '#2C2B2F', ['夏', '秋'], ['约会', '正式'], '黑色 吊带裙 缎面', 'black satin slip dress', .68, .02],
  ['red-dress', '红色无袖连衣裙', 'one-pieces', '红色', '#8F1026', ['春', '夏'], ['约会', '正式'], '红色 无袖 连衣裙 收腰', 'red sleeveless sheath dress', .58, .02],
  ['sage-shirt-dress', '豆绿系带衬衫裙', 'one-pieces', '绿色', '#93A696', ['春', '夏', '秋'], ['通勤', '日常'], '豆绿色 衬衫裙 系带', 'sage green belted shirt dress', .66, .08],
  ['navy-blazer', '藏青西装外套', 'outerwear', '蓝色', '#2B3044', ['春', '秋', '冬'], ['通勤', '正式'], '藏青色 西装外套', 'navy blazer', .42, .10],
  ['beige-trench', '米色双排扣风衣', 'outerwear', '米色', '#C9B699', ['春', '秋'], ['通勤', '日常'], '米色 双排扣 风衣', 'beige double breasted trench coat', .62, .08],
  ['cream-puffer', '奶白短款羽绒服', 'outerwear', '白色', '#E6E4DC', ['冬'], ['日常', '出游'], '奶白色 短款 羽绒服', 'cream short puffer jacket', .37, .15],
  ['white-sneakers', '白色休闲鞋', 'shoes', '白色', '#E1E1DF', ALL, ['日常', '运动', '出游'], '白色 休闲鞋 小白鞋', 'white leather sneakers', 0, 0],
  ['brown-boots', '棕色切尔西靴', 'shoes', '棕色', '#745046', ['秋', '冬'], ['日常', '通勤'], '棕色 切尔西靴', 'brown chelsea boots', 0, 0],
  ['canvas-tote', '帆布托特包', 'bags', '米色', '#E1DACE', ALL, ['日常', '出游'], '帆布 托特包 拼皮', 'canvas tote bag leather trim', 0, 0],
  ['caramel-bag', '焦糖色手提包', 'bags', '棕色', '#AE7153', ALL, ['通勤', '约会'], '焦糖色 手提包 通勤', 'caramel leather handbag', 0, 0],
  ['plaid-scarf', '蓝灰格纹围巾', 'accessories', '蓝色', '#7E848C', ['秋', '冬'], ['日常', '通勤'], '蓝灰 格纹 羊毛围巾', 'blue grey plaid wool scarf', 0, 0, 'scarf'],
  ['mustard-beanie', '姜黄毛线帽', 'accessories', '黄色', '#DEA744', ['秋', '冬'], ['日常', '出游'], '姜黄色 毛线帽 冷帽', 'mustard ribbed beanie', 0, 0, 'hat'],
]
export const CATALOG: readonly CatalogItem[] = ROWS.map(([slug, name, category, color, colorHex, seasons, occasions, zh, en, reach, shoulders, accessory]) => ({
  id: `catalog-${slug}`, name, category, color, colorHex, seasons, occasions, photo: `/static/catalog/${slug}-photo.webp`, image: `/static/catalog/${slug}-cut.webp`, search: { zh, en }, ...(reach ? { reach, shoulders } : {}), ...(accessory ? { accessory } : {}),
}))

const EPOCH = '2026-12-23T00:00:00.000Z'
const mediaIdOf = (item: CatalogItem) => `${item.id}-picture`, cutoutIdOf = (item: CatalogItem) => `${item.id}-cutout`
/** The cut-out that comes with a built-in picture: finished, and nothing for the app to do again or to ask about. */
export const finishedCutout = (mediaId: string): CutoutRecord => ({ mediaId, quality: 'good', tolerance: 50, background: null, marks: [], enabled: true, tryOn: true, checked: true, method: CUTOUT_METHOD })
/** A piece as a garment, so the studio and the try-on can use it like any other. It is not part of the wardrobe until somebody keeps it. */
export function catalogGarment(item: CatalogItem): Garment {
  return {
    id: item.id, name: item.name, category: item.category, mediaId: mediaIdOf(item), color: item.color, colorHex: item.colorHex, seasons: [...item.seasons], occasions: [...item.occasions],
    availability: 'ready', collection: 'wishlist', shoppingStatus: 'considering', accessory: item.accessory ?? 'other', cutout: finishedCutout(cutoutIdOf(item)), tags: [], brand: '', size: '', price: null, location: '', note: '',
    productUrl: item.offers?.[0]?.url ?? '', catalogId: item.id, favorite: false, createdAt: EPOCH, updatedAt: EPOCH,
  }
}
export function catalogPicture(item: CatalogItem): MediaAsset {
  return { id: mediaIdOf(item), kind: 'garment', storage: 'bundled', path: item.photo, mime: 'image/webp', size: 0, createdAt: EPOCH, name: item.name }
}
export function catalogCutout(item: CatalogItem): MediaAsset {
  return { id: cutoutIdOf(item), kind: 'cutout', storage: 'bundled', path: item.image, mime: 'image/webp', size: 0, createdAt: EPOCH, name: `${item.name}-抠图` }
}
export const CATALOG_GARMENTS: readonly Garment[] = CATALOG.map(catalogGarment)
/** Of every piece the photo and its cut-out. */
export const CATALOG_PICTURES: readonly MediaAsset[] = CATALOG.flatMap((item) => [catalogPicture(item), catalogCutout(item)])
const byId = new Map(CATALOG.map((item) => [item.id, item]))
export const catalogItem = (id: string): CatalogItem | undefined => byId.get(id)
export const isCatalogId = (id: string): boolean => byId.has(id)
/** The wardrobe with the built-in pieces hung next to it: for looking and trying, never for saving. */
export const withCatalog = (state: WardrobeState): WardrobeState => ({ ...state, garments: [...state.garments, ...CATALOG_GARMENTS] })
/** The wardrobe as if the built-in pieces belonged to it, so a suggestion can be made from them. */
export const borrowCatalog = (state: WardrobeState): WardrobeState => ({ ...state, garments: [...state.garments, ...CATALOG_GARMENTS.map((g) => ({ ...g, collection: 'owned' as const }))] })
/** The garment somebody already made from this piece, if there is one. */
export const keptPiece = (garments: readonly Garment[], itemId: string): Garment | undefined => garments.find((g) => g.catalogId === itemId)
