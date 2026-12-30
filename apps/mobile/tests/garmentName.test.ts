import { describe, expect, it } from 'vitest'
import { NEW_GARMENT, nameFromFile } from '../src/domain/garmentName'

describe('新衣服的第一个名字', () => {
  it('人起的文件名照用，去掉后缀', () => {
    expect(nameFromFile('白衬衫.jpg')).toBe('白衬衫')
    expect(nameFromFile('shirt.png')).toBe('shirt')
    expect(nameFromFile('优衣库2024春季衬衫.webp')).toBe('优衣库2024春季衬衫')
    expect(nameFromFile('coat 2.jpeg')).toBe('coat 2')
    expect(nameFromFile('faded jeans')).toBe('faded jeans')
  })
  it('相机、选图窗口和聊天软件起的名字不用，叫“新衣服”', () => {
    for (const name of [
      'IMG_20261229_230512.jpg', 'IMG_1234.JPG', 'IMG20261229230512.jpg', 'DSC01234.jpg', 'DSC_0001.JPG', 'PXL_20261229_150512345.jpg', 'PXL_20261229_150512345~2.jpg',
      'MVIMG_20261229_230512.jpg', 'JPEG_20261229_230512_1234567890.jpg', 'mmexport1798603289233.jpg', 'wx_camera_1798603289233.jpg', '微信图片_20261229230512.jpg',
      '1000000025.jpg', 'image.jpg', 'image (1).jpg', 'photo.png', '照片.jpg', '1ebbae45c71da49543903bfcba61aad6.jpg', '3f2b8c1e-9a4d-4c7b-8e21-5d6f7a8b9c0d.png',
    ]) expect(nameFromFile(name), name).toBe(NEW_GARMENT)
  })
  it('没有名字、只有后缀的也叫“新衣服”；太长的截到 80 个字', () => {
    expect(nameFromFile('')).toBe(NEW_GARMENT)
    expect(nameFromFile('.jpg')).toBe(NEW_GARMENT)
    expect(nameFromFile(`${'很长的名字'.repeat(30)}.jpg`)).toHaveLength(80)
  })
})
