import { describe, expect, it } from 'vitest'
import { openSheet } from '../src/platform/sheets'

describe('叠在一起的窗口：按键只给最上面的一个', () => {
  it('按一次 Esc 只有最上面的窗口收到；它开始关闭后，下一次才轮到下面的', () => {
    const filter = openSheet(), tags = openSheet()
    const first = {}
    expect(filter.mine(first)).toBe(false)
    expect(tags.mine(first)).toBe(true)
    tags.leave()
    expect(filter.mine(first)).toBe(false) // The same press never closes a second sheet, in whatever order the sheets are asked.
    expect(filter.mine({})).toBe(true)
    filter.leave()
  })

  it('Tab 不会被下面的窗口拉走', () => {
    const below = openSheet(), above = openSheet()
    const tab = {}
    expect(below.mine(tab)).toBe(false)
    expect(above.mine(tab)).toBe(true)
    above.leave(); below.leave()
  })

  it('下面的窗口先关掉，上面的仍然在最上面；重复离开不出错', () => {
    const below = openSheet(), above = openSheet()
    below.leave(); below.leave()
    expect(above.mine({})).toBe(true)
    above.leave()
    const alone = openSheet()
    expect(alone.mine({})).toBe(true)
    alone.leave()
  })
})
