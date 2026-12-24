import { afterEach, describe, expect, it, vi } from 'vitest'
import { CATALOG } from '../src/domain/catalog'
import { garmentSchema } from '../src/domain/schema'
import { garmentFromLink, garmentWords, linkInText, linkName, productLink, safeLink, shopLinks, shopOf, titleInText } from '../src/domain/shops'
import { openLink } from '../src/platform/openLink'

describe('哪些网址可以打开', () => {
  it('只接受完整的 http(s) 网址', () => {
    expect(safeLink(' https://item.jd.com/100012043978.html ')?.hostname).toBe('item.jd.com')
    for (const bad of ['', '   ', 'item.jd.com', 'javascript:alert(1)', 'data:text/html,x', 'file:///c:/x', 'https://localhost/x', 'https://a b.com/', 'https://user:pass@jd.com/', 'https://jd.com@evil.example/x', `https://jd.com/${'x'.repeat(2050)}`]) expect(safeLink(bad), bad.slice(0, 40)).toBeNull()
  })
  it('按真正的域名认商店，仿冒的不算', () => {
    const cases: Array<[string, string | undefined]> = [
      ['https://item.jd.com/1.html', '京东'], ['https://JD.com/', '京东'], ['https://3.cn/abc', '京东'], ['https://detail.tmall.com/item.htm?id=1', '天猫'], ['https://www.amazon.com/dp/B0', '亚马逊'],
      ['https://www.amazon.co.jp/dp/B0', '亚马逊'], ['https://a.co/d/x', '亚马逊'], ['https://m.tb.cn/h.x', '淘宝'], ['https://item.taobao.com/item.htm?id=1', '淘宝'],
      ['https://jd.com.example.net/1.html', undefined], ['https://notjd.com/', undefined], ['https://amazon.com.evil.example/', undefined], ['https://ta.co/x', undefined], ['https://shop.example/x', undefined],
    ]
    for (const [url, name] of cases) expect(shopOf(url)?.name, url).toBe(name)
    expect(linkName('https://shop.example/x')).toBe('其他网站')
  })
  it('商店一律用 https 打开，别的网站保持原样，坏网址打不开', () => {
    expect(productLink('http://item.jd.com/1.html')).toBe('https://item.jd.com/1.html')
    expect(productLink('http://shop.example/x')).toBe('http://shop.example/x')
    expect(productLink('javascript:alert(1)')).toBeNull()
  })
})

describe('粘贴商店里复制的内容', () => {
  const shared = '【淘宝】https://m.tb.cn/h.5abcDEF?tk=XyZ1 CZ0001 「纯棉白色圆领短袖T恤女」\n点击链接直接打开 或者 淘宝搜索直接打开'
  it('从一整段分享文字里找出网址和名字', () => {
    expect(linkInText(shared)).toBe('https://m.tb.cn/h.5abcDEF?tk=XyZ1')
    expect(titleInText(shared)).toBe('纯棉白色圆领短袖T恤女')
    expect(linkInText('看看这件（https://item.jd.com/100012043978.html）。')).toBe('https://item.jd.com/100012043978.html')
    expect(titleInText('【京东】 复古牛仔外套 https://3.cn/1abC-dE')).toBe('复古牛仔外套')
  })
  it('有好几个网址时先要商店的；没有网址就是空的', () => {
    expect(linkInText('https://blog.example/post 和 https://detail.tmall.com/item.htm?id=9')).toBe('https://detail.tmall.com/item.htm?id=9')
    expect(linkInText('就是普通的一句话')).toBe('')
    expect(garmentFromLink('没有网址', 'g')).toBeNull()
  })
  it('变成想买清单里合格的一件：没有照片，不猜价格', () => {
    const made = garmentFromLink(shared, 'g1', '2026-12-23T08:00:00.000Z')!
    expect(garmentSchema.safeParse(made).success).toBe(true)
    expect(made).toMatchObject({ id: 'g1', name: '纯棉白色圆领短袖T恤女', collection: 'wishlist', shoppingStatus: 'considering', mediaId: null, price: null, productUrl: 'https://m.tb.cn/h.5abcDEF?tk=XyZ1' })
    expect(garmentFromLink('https://www.amazon.com/dp/B0ABC', 'g2')!.name).toBe('亚马逊里看中的')
    expect(garmentFromLink('https://shop.example/x', 'g3')!.name).toBe('其他网站里看中的')
  })
  it('很长的标题会截短到能保存的长度', () => {
    const made = garmentFromLink(`${'很'.repeat(300)} https://item.jd.com/1.html`, 'g')!
    expect(made.name).toHaveLength(80); expect(garmentSchema.safeParse(made).success).toBe(true)
  })
})

describe('找同款', () => {
  it('每一件内置款式都能在三家商店里搜；网址里只有要搜的词', () => {
    for (const item of CATALOG) {
      const links = shopLinks(item.search, item.offers)
      expect(links.map((l) => l.name)).toEqual(['京东', '天猫', '亚马逊'])
      for (const link of links) { expect(safeLink(link.url), link.url).not.toBeNull(); expect(link.url.startsWith('https://')).toBe(true); expect(link.exact).toBe(false) }
    }
    const [jd, tmall, amazon] = shopLinks({ zh: '白色 T恤&纯棉', en: 'white tee' })
    expect(jd!.url).toBe('https://search.jd.com/Search?keyword=%E7%99%BD%E8%89%B2%20T%E6%81%A4%26%E7%BA%AF%E6%A3%89&enc=utf-8')
    expect(tmall!.url).toBe('https://s.taobao.com/search?q=%E7%99%BD%E8%89%B2%20T%E6%81%A4%26%E7%BA%AF%E6%A3%89&tab=mall')
    expect(amazon!.url).toBe('https://www.amazon.com/s?k=white%20tee')
  })
  it('以后的商品来源带来确切商品时，直接去那件商品；网址和商店对不上的不用', () => {
    const links = shopLinks({ zh: '风衣', en: 'trench' }, [
      { shop: 'jd', url: 'http://item.jd.com/1.html', price: 599 }, { shop: 'tmall', url: 'https://jd.com.example.net/1' }, { shop: 'amazon', url: 'https://detail.tmall.com/item.htm?id=1' },
    ])
    expect(links[0]).toEqual({ shop: 'jd', name: '京东', url: 'https://item.jd.com/1.html', exact: true, price: '¥599' })
    expect(links[1]).toMatchObject({ exact: false }); expect(links[1]!.url).toContain('s.taobao.com')
    expect(links[2]).toMatchObject({ exact: false }); expect(links[2]!.url).toContain('amazon.com')
    const [, , amazon] = shopLinks({ zh: '风衣', en: 'trench' }, [{ shop: 'amazon', url: 'https://www.amazon.com/dp/B000000000', price: 89.9, currency: 'USD' }])
    expect(amazon).toEqual({ shop: 'amazon', name: '亚马逊', url: 'https://www.amazon.com/dp/B000000000', exact: true, price: 'US$89.9' }) // dollars are never shown as yuan
  })
  it('自己的衣物按品牌、颜色和名字搜，颜色不重复', () => {
    expect(garmentWords({ name: '米色风衣', brand: ' 优衣库 ', color: '米色' }).zh).toBe('优衣库 米色风衣')
    expect(garmentWords({ name: '直筒牛仔裤', brand: '', color: '蓝色' }).zh).toBe('蓝色 直筒牛仔裤')
  })
})

describe('打开商店', () => {
  afterEach(() => vi.unstubAllGlobals())
  it('网页里：开新窗口，不带来源，也不把本页交给对方', () => {
    const open = vi.fn(); vi.stubGlobal('window', { open })
    openLink('http://item.jd.com/1.html')
    expect(open).toHaveBeenCalledExactlyOnceWith('https://item.jd.com/1.html', '_blank', 'noopener,noreferrer')
  })
  it('App 里：交给手机的浏览器，打不开时会说明', () => {
    const openURL = vi.fn((_url: string, failed: () => void) => failed()), showToast = vi.fn()
    vi.stubGlobal('plus', { runtime: { openURL } }); vi.stubGlobal('uni', { showToast })
    openLink('https://detail.tmall.com/item.htm?id=1')
    expect(openURL.mock.calls[0]![0]).toBe('https://detail.tmall.com/item.htm?id=1')
    expect(showToast).toHaveBeenCalledOnce()
  })
  it('危险或残缺的网址不会打开', () => {
    const open = vi.fn(); vi.stubGlobal('window', { open })
    for (const bad of ['javascript:alert(1)', '', 'item.jd.com/1']) expect(() => openLink(bad)).toThrow('打不开')
    expect(open).not.toHaveBeenCalled()
  })
})
