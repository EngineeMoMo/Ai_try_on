import type { MediaAsset } from './schema'

/**
 * People to try clothes on, for somebody who has no photo of themselves at hand or would rather not use one. Nobody here is real: every
 * picture was made by a picture model on the maker's own computer (tools/assets/generate-pictures.py), so nobody's likeness is used.
 * Each of them stands in several poses, because a try-on keeps the pose of the picture it is given.
 */
export interface Pose { id: string, label: string, image: string }
export interface SampleModel { id: string, name: string, poses: Pose[] }

const POSES = [['stand', '站立'], ['pocket', '插兜'], ['walk', '走动'], ['turn', '侧身']] as const
const PEOPLE = [['an', '小安'], ['wen', '文静'], ['jie', '阿杰'], ['wei', '大伟']] as const

/** Never change or reuse an id: saved try-on results point back to the picture they were made from. */
export const MODELS: readonly SampleModel[] = PEOPLE.map(([who, name]) => ({
  id: `model-${who}`, name, poses: POSES.map(([pose, label]) => ({ id: `model-${who}-${pose}`, label, image: `/static/models/${who}-${pose}.webp` })),
}))
/** The pictures as the rest of the app knows pictures. They ship with the app and are in no wardrobe. */
export const MODEL_PICTURES: readonly MediaAsset[] = MODELS.flatMap((model) => model.poses.map((pose): MediaAsset => ({
  id: pose.id, kind: 'person-image', storage: 'bundled', path: pose.image, mime: 'image/webp', size: 0, createdAt: '2026-12-30T00:00:00.000Z', name: `${model.name}，${pose.label}`,
})))
