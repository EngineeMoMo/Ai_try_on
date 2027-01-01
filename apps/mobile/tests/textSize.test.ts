import { describe, expect, it } from 'vitest'
import { BAR_LIMIT, textNumbers } from '../src/platform/textSize'

describe('手机的字体大小：告诉样式表的两个数', () => {
  it('平常大小或者调小时两个都是 1，界面和原来一样', () => {
    for (const grown of [1, 0.85, 0.5]) expect(textNumbers(grown)).toEqual({ '--text': '1', '--bar-text': '1' })
  })
  it('调大时正文全长，栏里的字只长到 1.3 倍', () => {
    expect(textNumbers(1.15)).toEqual({ '--text': '1.15', '--bar-text': '1' })
    expect(textNumbers(BAR_LIMIT)).toEqual({ '--text': '1.3', '--bar-text': '1' })
    for (const grown of [1.5, 1.6, 1.8, 2]) {
      const told = textNumbers(grown)
      expect(Number(told['--text'])).toBe(grown); expect(Number(told['--text']) * Number(told['--bar-text'])).toBeCloseTo(BAR_LIMIT, 3)
    }
  })
})
