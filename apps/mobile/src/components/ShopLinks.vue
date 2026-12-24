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
    <button v-for="link in links" :key="link.shop" class="shop-link" :aria-label="`${link.name}，${detail(link)}，在新窗口打开`" @click="go(link)"><text class="shop-name">{{ link.name }}</text><text class="shop-detail">{{ detail(link) }}</text><AppIcon name="outside" :size="17" tone="muted" /></button>
  </view>
  <text class="shop-note">在新窗口打开，只带上要搜的词。京东会先要求登录；亚马逊打开的是 amazon.com。</text>
</template>
<style scoped>
.shop-links { border-bottom: 1px solid var(--line); }
.shop-link { display: flex; align-items: center; gap: 12px; width: 100%; min-height: 48px; padding: 0 6px 0 2px; border-top: 1px solid var(--line); text-align: left; }
.shop-link:hover { background: var(--tile); }
.shop-name { flex: 1; font-weight: 600; }
.shop-detail { color: var(--muted); font-size: 14px; }
.shop-note { display: block; margin-top: 9px; font-size: 13px; line-height: 1.7; color: var(--muted); }
</style>
