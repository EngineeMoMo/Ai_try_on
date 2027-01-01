<script setup lang="ts">
import { computed, nextTick, toRefs, watch } from 'vue'
import { CATALOG } from '../../domain/catalog'
import { CATEGORIES } from '../../domain/schema'
import { linkInText, linkName, shopLinks, titleInText } from '../../domain/shops'
import { toListStart } from '../../platform/motion'
import { addFromLink } from '../../stores/adding'
import { wardrobe } from '../../stores/wardrobe'
import { browseView } from '../../stores/views'
import AppIcon from '../../components/AppIcon.vue'
import PageBar from '../../components/PageBar.vue'
import PieceCard from '../../components/PieceCard.vue'
import ShopLinks from '../../components/ShopLinks.vue'

const emit = defineEmits<{ navigate: [tab: string], open: [id: string, list: string[]], added: [id: string] }>()
// The kind and the words searched for outlive the page: the tab brings one back to them.
const { category, query } = toRefs(browseView)
const kinds = CATEGORIES.map((c) => ({ ...c, count: CATALOG.filter((item) => item.category === c.id).length })).filter((c) => c.count)
/** One field for both: words look through the pieces and lead to the shops, and a link copied in a shop is recognised. */
const link = computed(() => linkInText(query.value))
const words = computed(() => link.value ? '' : query.value.trim())
const visible = computed(() => {
  const wanted = words.value.toLowerCase().split(/\s+/).filter(Boolean)
  return CATALOG.filter((item) => (category.value === 'all' || item.category === category.value) && wanted.every((w) => `${item.name} ${item.color} ${item.search.zh} ${item.search.en}`.toLowerCase().includes(w)))
})
watch(category, async () => { await nextTick(); toListStart('.kinds') })
const wished = computed(() => wardrobe.ui.data.garments.filter((g) => g.collection === 'wishlist').length)
function addLink() { const id = addFromLink(query.value); if (id) { query.value = ''; emit('added', id) } }
</script>
<template>
  <PageBar title="挑衣服" quiet>
    <view class="search-field"><AppIcon name="search" :size="20" tone="faint" /><input v-model="query" maxlength="2048" placeholder="搜款式，或粘贴商品链接" aria-label="搜款式，或粘贴商品链接" confirm-type="search" @confirm="link && addLink()" /><button v-if="query" class="search-clear reach" aria-label="清空搜索" @click="query = ''"><AppIcon name="close" :size="18" tone="faint" /></button></view>
    <template #actions><button class="wish" :aria-label="`想买，${wished} 件`" @click="emit('navigate', 'wishlist')"><AppIcon name="heart" /><text class="wish-word">想买</text><text v-if="wished" class="wish-count">{{ wished }}</text></button></template>
  </PageBar>
  <view v-if="link" class="found" role="status"><text class="pill">{{ linkName(link) }}</text><text class="found-title">{{ titleInText(query) || link }}</text><button class="primary small" @click="addLink">加入想买</button></view>
  <view v-if="words" class="in-shops"><text class="in-shops-title">去商店搜“{{ words }}”</text><ShopLinks :links="shopLinks({ zh: words, en: '' })" /></view>
  <view class="chips plain one-line kinds" role="group" aria-label="类别"><button class="chip" :class="{ selected: category === 'all' }" :aria-pressed="category === 'all'" @click="category = 'all'">全部</button><button v-for="c in kinds" :key="c.id" class="chip" :class="{ selected: category === c.id }" :aria-pressed="category === c.id" @click="category = c.id">{{ c.label }}</button></view>
  <view v-if="visible.length" class="garment-grid pieces"><PieceCard v-for="item in visible" :key="item.id" :item="item" @open="emit('open', item.id, visible.map((v) => v.id))" /></view>
  <view v-else class="empty"><view class="empty-icon"><AppIcon name="search" :size="44" tone="faint" /></view><text class="empty-title">内置款式里没有</text><text class="empty-copy">上面几家商店里可以接着找。</text></view>
  <text class="about">内置款式的图片由 AI 生成，用来试搭配和找同款</text>
</template>
<style scoped>
.search-field { max-width: 420px; }
.wish { position: relative; display: inline-flex; align-items: center; justify-content: center; gap: 6px; height: 44px; min-width: 44px; padding: 0 10px; border-radius: 8px; } .wish:hover { background: var(--tile); } .wish:active { opacity: .6; }
.wish-count { font-size: 13px; color: var(--muted); }
.found { display: flex; align-items: center; gap: 10px; margin-bottom: 14px; padding: 10px 12px; background: var(--tile); border-radius: 8px; } .found-title { flex: 1; min-width: 0; font-size: 14px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.in-shops { max-width: 560px; margin-bottom: 14px; } .in-shops-title { display: block; margin-bottom: 8px; font-size: 14px; color: var(--muted); }
.kinds { margin-bottom: 12px; }
.about { display: block; margin-top: 36px; text-align: center; font-size: 12px; color: var(--muted); }
@media (max-width: 760px) {
  .kinds { position: sticky; top: calc(var(--bar) + var(--pinned) + env(safe-area-inset-top)); z-index: 10; margin-bottom: 6px; background: var(--white); }
  .wish-word { display: none; } .wish-count { position: absolute; right: 4px; top: 3px; min-width: 16px; padding: 0 4px; border-radius: 8px; background: var(--brand); color: var(--white); font-size: calc(11px * var(--bar-text)); line-height: calc(16px * var(--bar-text)); text-align: center; }
  .pieces { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px 8px; } .pieces :deep(.garment-name) { font-size: 14px; }
}
</style>
