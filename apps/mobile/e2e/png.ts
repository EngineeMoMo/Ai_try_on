import { deflateSync } from 'node:zlib'

type Rgb = [number, number, number]

/** A small valid PNG (solid colour with a darker stripe so garments look different), no image library needed. */
export function solidPng(width: number, height: number, [r, g, b]: Rgb): Buffer {
  return paintedPng(width, height, (_, y) => y > height / 3 && y < height / 2 ? [r >> 1, g >> 1, b >> 1] : [r, g, b])
}

/** A top photographed on a floor of brown boards with dark gaps. The photo is 3:4; the top fills about a third of it. */
export function photoOnFloor(width: number, height: number, [r, g, b]: Rgb): Buffer {
  let seed = 7
  const random = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296 }, shades = Array.from({ length: 60 }, () => random() * 40 - 20)
  return paintedPng(width, height, (px, py) => {
    const x = px / width, y = py / height, grain = random() * 10 - 5
    if ((x > 0.3 && x < 0.7 && y > 0.22 && y < 0.8) || (x > 0.14 && x < 0.86 && y > 0.22 && y < 0.38)) return [r + grain, g + grain, b + grain]
    const board = Math.floor(y * 13), shade = (y * 13) % 1 < 0.06 ? -60 : shades[(board * 7 + Math.floor(x * 2 + board * 0.37)) % 60]! + grain
    return [178 + shade, 134 + shade, 92 + shade]
  })
}

export function paintedPng(width: number, height: number, colour: (x: number, y: number) => Rgb): Buffer {
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0 })
  const crc = (buf: Buffer) => { let c = 0xffffffff; for (const byte of buf) c = crcTable[(c ^ byte) & 0xff]! ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0 }
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data])
    const out = Buffer.alloc(8 + data.length + 4)
    out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(crc(body), 8 + data.length)
    return out
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 2
  const rows: Buffer[] = []
  for (let y = 0; y < height; y++) {
    const row = Buffer.alloc(1 + width * 3)
    for (let x = 0; x < width; x++) row.set(colour(x, y).map((v) => Math.min(255, Math.max(0, Math.round(v)))), 1 + x * 3)
    rows.push(row)
  }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))])
}
