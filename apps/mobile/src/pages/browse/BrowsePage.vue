<script setup lang="ts">
import { computed, ref } from 'vue'
import { CATALOG, catalogGarment, catalogItem, keptPiece } from '../../domain/catalog'
import { CATEGORIES, SEASONS, TRY_ON_CATEGORIES, type Category } from '../../domain/schema'
import { garmentFromLink, shopLinks } from '../../domain/shops'
import { keeping, keepPieces } from '../../stores/catalog'
import { wardrobe } from '../../stores/wardrobe'
import { makeId, messageOf, notify } from '../../platform/utils'
import GarmentImage from '../../components/GarmentImage.vue'
import ModalSheet from '../../components/ModalSheet.vue'
import PieceCard from '../../components/PieceCard.vue'
import ShopLinks from '../../components/ShopLinks.vue'

const props = withDefaults(defineProps<{ initialPiece?: string }>(), { initialPiece: '' })
const emit = defineEmits<{ navigate: [tab: string], studio: [id: string], fitting: [id: string], edit: [id: string] }>()
const category = ref<Category | 'all'>('all')
const kinds = CATEGORIES.map((c) => ({ ...c, count: CATALOG.filter((item) => item.category === c.id).length })).filter((c) => c.count)
const visible = computed(() => CATALOG.filter((item) => category.value === 'all' || item.category === category.value))
const wished = computed(() => wardrobe.ui.data.garments.filter((g) => g.collection === 'wishlist').length)

const opened = ref(props.initialPiece)
const piece = computed(() => catalogItem(opened.value))
const kept = computed(() => keptPiece(wardrobe.ui.data.garments, opened.value))
const about = computed(() => {
  const item = piece.value
  if (!item) return ''
  const seasons = item.seasons.length === SEASONS.length ? '四季都能穿' : `${item.seasons.join('')}季穿`
  return `${item.color}${CATEGORIES.find((c) => c.id === item.category)!.label}，${seasons}，适合${item.occasions.join('、')}。`
})
const canTryOn = computed(() => !!piece.value && TRY_ON_CATEGORIES.includes(piece.value.category))
async function keep() {
  try { await keepPieces([opened.value]); notify('已放进想买清单') } catch (e) { notify(messageOf(e)) }
}

const shared = ref('')
/** Something seen in a shop comes in through its link; the picture is added by hand in the editor that opens next. */
function addFromShop() {
  try {
    wardrobe.assertReal()
    const garment = garmentFromLink(shared.value, makeId('garment'))
    if (!garment) throw new Error('这段文字里没有找到商品链接，请从商店里复制完整的链接或分享文字。')
    wardrobe.addGarmentRows([garment])
    shared.value = ''; notify('已放进想买清单，接着配一张商品图'); emit('edit', garment.id)
  } catch (e) { notify(messageOf(e)) }
}
</script>
<template>
  <view class="page-heading"><view><text class="title">挑衣服</text><text class="subtitle">先穿上看看，喜欢再去找同款。</text></view><button class="secondary" @click="emit('navigate', 'wishlist')">想买清单 {{ wished }}</button></view>
  <view class="from-shop">
    <view class="from-shop-text"><text class="from-shop-title">在商店里看中的，也能先试</text><text class="small muted">把京东、天猫、淘宝或亚马逊的商品链接粘贴过来，再配一张商品图。</text></view>
    <view class="from-shop-form"><input v-model="shared" class="field-input" maxlength="2048" placeholder="粘贴链接或整段分享文字" aria-label="商品链接或分享文字" @confirm="addFromShop" /><button class="secondary" :disabled="!shared.trim()" @click="addFromShop">放进想买清单</button></view>
  </view>
  <view class="chips one-line" role="group" aria-label="按类别看"><button class="chip" :class="{ selected: category === 'all' }" :aria-pressed="category === 'all'" @click="category = 'all'">全部 {{ CATALOG.length }}</button><button v-for="c in kinds" :key="c.id" class="chip" :class="{ selected: category === c.id }" :aria-pressed="category === c.id" @click="category = c.id">{{ c.label }} {{ c.count }}</button></view>
  <view class="garment-grid pieces"><PieceCard v-for="item in visible" :key="item.id" :item="item" @open="opened = item.id" /></view>

  <ModalSheet v-if="piece" title="试试这件" wide @close="opened = ''">
    <view class="piece-layout">
      <view class="piece-picture"><GarmentImage :garment="catalogGarment(piece)" /></view>
      <view>
        <text class="piece-name">{{ piece.name }}</text>
        <text class="piece-about">{{ about }}</text>
        <view class="actions piece-actions">
          <button v-if="canTryOn" class="primary" @click="emit('fitting', piece.id)">AI 试穿</button>
          <button :class="canTryOn ? 'secondary' : 'primary'" @click="emit('studio', piece.id)">放到搭配台</button>
          <button v-if="kept" class="text-button" @click="emit('edit', kept.id)">{{ kept.collection === 'owned' ? '已在衣橱里，去看看' : '已在想买清单，去看看' }}</button>
          <button v-else class="text-button" :disabled="keeping[piece.id]" @click="keep">{{ keeping[piece.id] ? '正在放进去…' : '加入想买清单' }}</button>
        </view>
        <text v-if="!canTryOn" class="small muted piece-hint">AI 试穿目前只做上装、下装和连衣裙，这件可以在搭配台上搭着看。</text>
        <text class="section-title piece-shops">找同款</text>
        <ShopLinks :links="shopLinks(piece.search, piece.offers)" />
      </view>
    </view>
  </ModalSheet>
</template>
<style scoped>
.from-shop { display: flex; align-items: center; justify-content: space-between; gap: 14px 40px; flex-wrap: wrap; padding: 18px 22px; margin-bottom: 26px; background: var(--tile); border-radius: 6px; }
.from-shop-text { flex: 1 1 300px; } .from-shop-title { display: block; font-weight: 600; }
.from-shop-form { display: flex; gap: 10px; flex: 1 1 420px; }
.from-shop-form .field-input { flex: 1; width: auto; min-width: 0; background: var(--white); }
.from-shop-form .secondary { white-space: nowrap; }
.from-shop .secondary[disabled] { box-shadow: inset 0 0 0 1.5px #b7c1cd; }
.pieces { margin-top: 26px; }
.piece-layout { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1.08fr); gap: 36px; }
.piece-picture { height: 460px; background: var(--tile); border-radius: 6px; padding: 14px; }
.piece-name { display: block; font-size: 21px; font-weight: 600; line-height: 1.4; }
.piece-about { display: block; color: var(--muted); margin-top: 4px; }
.piece-actions { margin-top: 20px; } .piece-hint { display: block; margin-top: 10px; }
.piece-shops { display: block; margin: 30px 0 8px; }
@media (max-width: 760px) {
  .from-shop { padding: 14px 16px 16px; margin-bottom: 18px; gap: 12px; } .from-shop-text, .from-shop-form { flex: 1 1 100%; }
  .from-shop-form .secondary { padding: 9px 14px; }
  .pieces { margin-top: 16px; }
  .piece-layout { grid-template-columns: 1fr; gap: 16px; } .piece-picture { height: 280px; } .piece-shops { margin-top: 24px; }
}
</style>
