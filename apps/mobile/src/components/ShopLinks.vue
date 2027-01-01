<script setup lang="ts">
import type { ShopLink } from '../domain/shops'
import { openLink } from '../platform/openLink'
import { messageOf, notify } from '../platform/utils'
import AppIcon from './AppIcon.vue'

/** The doors to the shops. Nothing is loaded from them; each one opens in its own window, and only when it is tapped. */
defineProps<{ links: ShopLink[] }>()
const detail = (link: ShopLink) => !link.exact ? '搜同款' : link.price ?? '看商品'
function go(link: ShopLink) { try { openLink(link.url) } catch (e) { notify(messageOf(e)) } }
</script>
<template>
  <view class="shop-links">
    <button v-for="link in links" :key="link.shop" class="shop-link" :aria-label="`${link.name} ${detail(link)}，在新窗口打开`" @click="go(link)">
      <view class="shop-sign" :class="link.shop" />
      <view class="shop-words"><text class="shop-name">{{ link.name }}</text><text class="shop-detail">{{ detail(link) }}</text></view>
      <view class="shop-out"><AppIcon name="outside" :size="16" tone="faint" /></view>
    </button>
  </view>
</template>
<style scoped>
.shop-links { display: grid; grid-template-columns: repeat(auto-fit, minmax(calc(60px + 44px * var(--text)), 1fr)); gap: 8px; }
.shop-link { display: flex; align-items: center; gap: 8px; min-width: 0; min-height: 52px; padding: 6px 10px; border-radius: 8px; background: var(--tile); text-align: left; }
.shop-link:hover { background: var(--fill); } .shop-link:active { opacity: .6; }
.shop-sign { width: 26px; height: 26px; flex-shrink: 0; display: flex; align-items: center; justify-content: center; border-radius: 6px; color: #fff; font-size: calc(14px * var(--bar-text)); font-weight: 600; line-height: 1; }
/* Drawn by the style sheet: a picture of the shop, not a word of the button. */
.jd { background: #D71A12; } .jd::before { content: '京'; } .tmall { background: #DB0030; } .tmall::before { content: '猫'; } .amazon { background: #232F3E; } .amazon::before { content: 'a'; } .taobao { background: #C74300; } .taobao::before { content: '淘'; }
.shop-words { flex: 1; min-width: 0; } .shop-name, .shop-detail { display: block; line-height: 1.35; white-space: nowrap; }
.shop-name { font-size: 14px; font-weight: 600; } .shop-detail { font-size: 12px; color: var(--muted); }
.shop-out { display: flex; } @media (max-width: 760px) { .shop-out { display: none; } }
</style>
