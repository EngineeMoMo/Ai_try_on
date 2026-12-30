import { describe, expect, it } from 'vitest'
import { browseView, fittingView, forgetViews, freshView, places, wardrobeView, WARDROBE_PART } from '../src/stores/views'
import { wardrobe } from '../src/stores/wardrobe'

describe('每个标签记得上次看到哪里', () => {
  it('从应用里的链接进去的页面从头开始，别的页面不受影响', () => {
    Object.assign(wardrobeView, { collection: 'wishlist', query: '牛仔', category: 'bottom', state: 'laundry', tagFilter: ['通勤'], showStats: true, limit: 72 })
    Object.assign(browseView, { category: 'top', query: '衬衫' })
    places.wardrobe = 900; places.browse = 300
    freshView('wardrobe')
    expect(wardrobeView).toEqual({ collection: 'owned', showStats: false, query: '', category: 'all', state: '', tagFilter: [], limit: WARDROBE_PART })
    expect(places.wardrobe).toBeUndefined()
    expect(browseView).toEqual({ category: 'top', query: '衬衫' })
    expect(places.browse).toBe(300)
  })

  it('换成示例衣橱或退出示例时，原来的搜索、筛选、选好的衣服和滚动位置都不带过去', () => {
    Object.assign(wardrobeView, { query: '牛仔', tagFilter: ['通勤'] })
    Object.assign(fittingView, { who: 'model-an', personId: 'p1', picked: ['g1', 'g2'], source: 'catalog', kind: 'top' })
    places.today = 120
    wardrobe.beginDemo()
    expect(wardrobeView.query).toBe(''); expect(wardrobeView.tagFilter).toEqual([])
    expect(fittingView).toEqual({ who: '', personId: '', picked: [], source: '', kind: 'all' })
    expect(Object.keys(places)).toEqual([])
    wardrobeView.query = '示例里搜的'
    wardrobe.endDemo()
    expect(wardrobeView.query).toBe('')
  })

  it('全部忘掉之后每一页都回到开始的样子', () => {
    Object.assign(browseView, { category: 'shoes', query: '靴' })
    forgetViews()
    expect(browseView).toEqual({ category: 'all', query: '' })
  })
})
