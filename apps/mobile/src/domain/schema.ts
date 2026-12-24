import { z } from 'zod'

export const CATEGORIES = [
  { id: 'tops', label: '上装' }, { id: 'bottoms', label: '下装' },
  { id: 'one-pieces', label: '连衣裙' }, { id: 'outerwear', label: '外套' },
  { id: 'shoes', label: '鞋履' }, { id: 'bags', label: '包袋' }, { id: 'accessories', label: '配饰' },
] as const
export const SEASONS = ['春', '夏', '秋', '冬'] as const
/** Which kind of accessory a garment is, so the outfit studio can put a scarf at the neck and a hat on the head. */
export const ACCESSORY_TYPES = [{ id: 'scarf', label: '围巾' }, { id: 'hat', label: '帽子' }, { id: 'belt', label: '腰带' }, { id: 'jewelry', label: '首饰' }, { id: 'other', label: '其他' }] as const
export const OCCASIONS = ['日常', '通勤', '约会', '出游', '运动', '正式'] as const
export const COLORS = [
  { name: '白色', hex: '#F4F4F0' }, { name: '黑色', hex: '#24252B' },
  { name: '灰色', hex: '#9A9DA4' }, { name: '蓝色', hex: '#6D89B4' },
  { name: '米色', hex: '#D5C8B1' }, { name: '棕色', hex: '#886B50' },
  { name: '绿色', hex: '#6F866F' }, { name: '红色', hex: '#B76470' },
  { name: '粉色', hex: '#D6A6BA' }, { name: '黄色', hex: '#D9BB72' },
] as const

export const MAX_TAGS = 10, MAX_TAG_LENGTH = 20
export const MAX_MARKS = 40
const id = z.string().min(1).max(128)
const short = z.string().max(120)
export const categorySchema = z.enum(['tops', 'bottoms', 'one-pieces', 'outerwear', 'shoes', 'bags', 'accessories'])
export type Category = z.infer<typeof categorySchema>
/** What the try-on models can put on a person: something for the upper body, for the lower body, or both at once. */
export const TRY_ON_CATEGORIES: readonly Category[] = ['tops', 'bottoms', 'one-pieces']
export type AccessoryType = typeof ACCESSORY_TYPES[number]['id']
export const mediaSchema = z.object({
  id, kind: z.enum(['garment', 'person-image', 'person-video', 'result', 'cutout']),
  storage: z.enum(['indexeddb', 'app-file', 'bundled']),
  path: z.string().max(1024), mime: z.string().max(80),
  width: z.number().nonnegative().optional(), height: z.number().nonnegative().optional(),
  size: z.number().nonnegative(), createdAt: z.string(), name: short,
  sourceJobId: id.optional(), serviceOrigin: z.string().max(512).optional(), sourcePersonMediaId: id.optional(),
})
export type MediaAsset = z.infer<typeof mediaSchema>
export const garmentSchema = z.object({
  id, name: z.string().min(1).max(80), category: categorySchema, mediaId: id.nullable(),
  color: short, colorHex: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  seasons: z.array(z.enum(SEASONS)).max(4), occasions: z.array(z.enum(OCCASIONS)).max(6),
  availability: z.enum(['ready', 'laundry', 'stored']), collection: z.enum(['owned', 'wishlist']),
  shoppingStatus: z.enum(['considering', 'purchased', 'passed', 'returned']).default('considering'),
  accessory: z.enum(['scarf', 'hat', 'belt', 'jewelry', 'other']).default('other'),
  /** Background-removed copy of the photo, for the outfit studio and AI try-on. The original photo is never changed. */
  cutout: z.object({
    mediaId: id, quality: z.enum(['good', 'fair', 'poor']), tolerance: z.number().min(0).max(100),
    /** Not used any more. Earlier versions of the app refuse a record without it. */
    background: z.tuple([z.number().min(0).max(255), z.number().min(0).max(255), z.number().min(0).max(255)]).nullable().default(null),
    /** The places on the photo somebody tapped to correct it; see domain/cutout.ts. */
    marks: z.array(z.object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1), keep: z.boolean() })).max(MAX_MARKS).default([]),
    /** Whether it is used at all. Poor results start switched off; the user can switch them on or off. */
    enabled: z.boolean(),
    /** Off when AI try-on shall send the original photo of this garment although the studio uses the cut-out. */
    tryOn: z.boolean().default(true),
    /** Set once the user has decided about it, so that nothing automatic changes or questions it any more. */
    checked: z.boolean().default(false),
    /** Which automatic method made it (CUTOUT_METHOD). Results of an earlier one are made again when they are needed. */
    method: z.number().int().min(1).default(1),
  }).nullable().default(null),
  /** Free labels the person makes up ("面试", "出差", "基础款"). At most 10, each at most 20 characters; see domain/tags.ts. */
  tags: z.array(z.string().min(1).max(MAX_TAG_LENGTH)).max(MAX_TAGS).default([]),
  brand: short, size: short, price: z.number().min(0).max(999999).nullable(),
  location: short, note: z.string().max(2000), productUrl: z.string().max(2048),
  /** Set when the garment was kept from the built-in pieces (domain/catalog.ts), so the same piece is not kept twice. */
  catalogId: z.string().max(64).default(''),
  favorite: z.boolean(), createdAt: z.string(), updatedAt: z.string(),
})
export type Garment = z.infer<typeof garmentSchema>
export type CutoutRecord = NonNullable<Garment['cutout']>
export const outfitSchema = z.object({
  id, name: z.string().min(1).max(80), garmentIds: z.array(id).min(1).max(12),
  occasion: z.enum(OCCASIONS), note: z.string().max(1000), createdAt: z.string(),
})
export type Outfit = z.infer<typeof outfitSchema>
export const dateKeySchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((s) => {
  const d = new Date(`${s}T12:00:00`)
  return !Number.isNaN(d.getTime()) && [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-') === s
}, '日期无效')
export const planSchema = z.object({ id, date: dateKeySchema, outfitId: id, occasion: z.enum(OCCASIONS), note: z.string().max(500) })
export type PlanEntry = z.infer<typeof planSchema>
export const wearSchema = z.object({ id, date: dateKeySchema, outfitId: id, garmentIds: z.array(id).min(1).max(12), planId: id.nullable() })
export type WearLog = z.infer<typeof wearSchema>
export const personSchema = z.object({ id, name: short, mediaId: id, kind: z.enum(['image', 'video']), subjectAuthorized: z.literal(true), createdAt: z.string() })
export type PersonAsset = z.infer<typeof personSchema>
export const settingsSchema = z.object({
  displayName: z.string().max(32), occasion: z.enum(OCCASIONS), season: z.enum(SEASONS),
  temperature: z.number().min(-30).max(50), serverUrl: z.string().max(512),
  /** The day `season` / `temperature` were set by hand; null means not set. Read them through conditions(), which knows how long they count. */
  seasonSetOn: dateKeySchema.nullable().default(null), temperatureSetOn: dateKeySchema.nullable().default(null),
  providerId: z.string().max(100), onboardingDone: z.boolean(),
})
export type Settings = z.infer<typeof settingsSchema>
export const stateSchema = z.object({
  version: z.literal(1), garments: z.array(garmentSchema).max(10000), outfits: z.array(outfitSchema).max(10000),
  plans: z.array(planSchema).max(50000), wearLogs: z.array(wearSchema).max(50000),
  media: z.array(mediaSchema).max(20000), people: z.array(personSchema).max(100), settings: settingsSchema,
})
export type WardrobeState = z.infer<typeof stateSchema>
export const defaultState = (): WardrobeState => ({
  version: 1, garments: [], outfits: [], plans: [], wearLogs: [], media: [], people: [],
  settings: { displayName: '', occasion: '通勤', season: currentSeason(), temperature: 20, seasonSetOn: null, temperatureSetOn: null, serverUrl: '', providerId: 'local-catvton', onboardingDone: false },
})
export function currentSeason(date = new Date()): typeof SEASONS[number] {
  const month = date.getMonth() + 1
  return month >= 3 && month <= 5 ? '春' : month >= 6 && month <= 8 ? '夏' : month >= 9 && month <= 11 ? '秋' : '冬'
}
export function validateRelations(state: WardrobeState): void {
  const unique = (values: string[]) => new Set(values).size === values.length
  for (const list of [state.garments, state.outfits, state.plans, state.wearLogs, state.media, state.people]) {
    if (!unique(list.map((item) => item.id))) throw new Error('数据含重复编号，未覆盖现有衣橱。')
  }
  const garments = new Set(state.garments.map((g) => g.id))
  const outfits = new Set(state.outfits.map((o) => o.id))
  const media = new Set(state.media.map((m) => m.id))
  if (state.garments.some((g) => (g.mediaId && !media.has(g.mediaId)) || (g.cutout && !media.has(g.cutout.mediaId))) || state.people.some((p) => !media.has(p.mediaId))) throw new Error('素材引用不完整，无法恢复。')
  if (state.outfits.some((o) => !unique(o.garmentIds) || o.garmentIds.some((x) => !garments.has(x)))) throw new Error('搭配中的衣物引用不完整。')
  if (state.plans.some((p) => !outfits.has(p.outfitId)) || state.wearLogs.some((w) => !outfits.has(w.outfitId))) throw new Error('日历中的搭配引用不完整。')
  if (state.wearLogs.some((w) => w.garmentIds.some((g) => !garments.has(g)))) throw new Error('穿着记录中的衣物引用不完整。')
}
