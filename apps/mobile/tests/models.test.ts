import { spawnSync } from 'node:child_process'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { MODEL_PICTURES, MODELS } from '../src/domain/models'
import { mediaSchema } from '../src/domain/schema'

const FOLDER = fileURLToPath(new URL('../src/static/models/', import.meta.url))
const files = readdirSync(FOLDER)

describe('示例模特', () => {
  it('编号不能改：试穿页记着上次选的是谁、哪个姿势', () => {
    expect(MODELS.map((model) => model.id)).toEqual(['model-an', 'model-wen', 'model-jie', 'model-wei'])
    expect(MODELS.map((model) => model.poses.map((pose) => pose.id.replace(`${model.id}-`, '')))).toEqual(Array(4).fill(['stand', 'pocket', 'walk', 'turn']))
    expect(new Set(MODELS.map((model) => model.name)).size).toBe(MODELS.length)
    for (const model of MODELS) expect(new Set(model.poses.map((pose) => pose.label)).size, model.name).toBe(model.poses.length)
  })
  it('每个姿势一张照片，文件夹里没有多余的；都是不透明的 WebP，全部加起来不到 1 MB（离线时也要能用）', () => {
    expect(MODEL_PICTURES.map((picture) => picture.path.split('/').pop()).sort()).toEqual([...files].sort())
    expect(MODELS.flatMap((model) => model.poses.map((pose) => pose.id))).toEqual(MODEL_PICTURES.map((picture) => picture.id))
    for (const file of files) {
      const bytes = readFileSync(FOLDER + file)
      expect(`${file} ${bytes.toString('latin1', 0, 4)} ${bytes.toString('latin1', 8, 12)}`).toBe(`${file} RIFF WEBP`)
      expect(bytes.toString('latin1', 12, 16) === 'VP8X' && (bytes[20]! & 0x10) === 0x10, `${file} has no alpha channel`).toBe(false)
    }
    expect(files.reduce((sum, file) => sum + statSync(FOLDER + file).size, 0)).toBeLessThan(1024 * 1024)
  })
  it('都是合格的图片记录：随应用带着，算本人照片那一类，试穿时原样发出去', () => {
    for (const picture of MODEL_PICTURES) {
      expect(mediaSchema.safeParse(picture).success, picture.name).toBe(true)
      expect([picture.kind, picture.storage, picture.mime]).toEqual(['person-image', 'bundled', 'image/webp'])
    }
    expect(new Set(MODEL_PICTURES.map((picture) => picture.id)).size).toBe(MODEL_PICTURES.length)
  })
  it('图片进得了仓库：.gitignore 里挡模型权重的 models/ 不能把这个文件夹也挡住', () => {
    // Exit 0: ignored, 1: not ignored, anything else: this copy is not a git checkout, and there is nothing to say.
    const asked = spawnSync('git', ['check-ignore', '-q', `${FOLDER}${files[0]}`], { cwd: FOLDER, windowsHide: true })
    if (asked.status !== 0 && asked.status !== 1) return
    expect(asked.status, 'git ignores apps/mobile/src/static/models: a clone would have no sample models').toBe(1)
  })
})
