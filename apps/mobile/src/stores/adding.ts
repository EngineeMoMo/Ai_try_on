import { reactive } from 'vue'
import type { Garment } from '../domain/schema'
import { garmentFromLink } from '../domain/shops'
import { chooseImages } from '../platform/media'
import { makeId, messageOf, notify } from '../platform/utils'
import { wardrobe } from './wardrobe'

/** The ways clothes come in: photos, a table, a link from a shop. `sheet` is the one that is open. */
export const adding = reactive({ busy: false, sheet: '' as '' | 'table' | 'link' })

/** Photos become garments, one each. Gives back the first of them, which is filled in next; empty when nothing was chosen. */
export async function addPhotos(collection: Garment['collection'] = 'owned', camera = false): Promise<string> {
  if (adding.busy) return ''
  try {
    wardrobe.assertReal(); adding.busy = true
    const assets = await chooseImages('garment', camera)
    if (!assets.length) return ''
    const ids = await wardrobe.importGarments(assets, collection)
    notify(`已添加 ${ids.length} 件`)
    return ids[0] ?? ''
  } catch (e) { notify(messageOf(e)); return '' } finally { adding.busy = false }
}

/** Something seen in a shop goes on the wish list; its picture is added by hand in the editor that opens next. */
export function addFromLink(text: string): string {
  try {
    wardrobe.assertReal()
    const garment = garmentFromLink(text, makeId('garment'))
    if (!garment) throw new Error('没有找到商品链接，请复制完整的链接或分享文字。')
    wardrobe.addGarmentRows([garment])
    notify('已加入想买')
    return garment.id
  } catch (e) { notify(messageOf(e)); return '' }
}
