<script setup lang="ts">
import { computed } from 'vue'
import { wardrobe } from '../stores/wardrobe'
import { categoryBreakdown, colorBreakdown, formatMoney, idleGarments, idleLabel, mostWorn, seasonBreakdown, summarize, type Slice } from '../domain/stats'
import GarmentImage from './GarmentImage.vue'
import AppIcon from './AppIcon.vue'

/** What the wear records say: how much there is, what is worn and what is not. */
const emit = defineEmits<{ open: [id: string, list: string[]] }>()
const data = computed(() => wardrobe.ui.data)
const summary = computed(() => summarize(data.value))
const top = computed(() => mostWorn(data.value, 5))
const idle = computed(() => idleGarments(data.value).slice(0, 8))
const mixes = computed(() => [{ name: '类别', slices: categoryBreakdown(data.value) }, { name: '颜色', slices: colorBreakdown(data.value) }, { name: '季节', slices: seasonBreakdown(data.value) }])
const width = (slice: Slice, list: Slice[]) => `${slice.count && Math.max(4, Math.round((slice.count / Math.max(1, ...list.map((s) => s.count))) * 100))}%`
const numbers = computed(() => [
  { label: '件衣服', value: String(summary.value.owned) },
  { label: summary.value.pricedCount ? `总价，${summary.value.pricedCount} 件有记录` : '还没有记录价格', value: summary.value.pricedCount ? formatMoney(summary.value.totalValue) : '—' },
  { label: '近 30 天穿着记录', value: String(summary.value.wearsLast30) },
  { label: '件很久没穿', value: String(summary.value.idle) },
])
</script>
<template>
  <view v-if="!summary.owned" class="empty">
    <view class="empty-icon"><AppIcon name="chart" :size="44" tone="faint" /></view>
    <text class="empty-title">还没有可以统计的</text>
    <text class="empty-copy">添加衣服，在计划里点“今天穿了”，这里就能看到哪些常穿、哪些没穿。</text>
  </view>
  <view v-else class="stats">
    <view class="stat-numbers"><view v-for="n in numbers" :key="n.label"><text class="stat-value">{{ n.value }}</text><text class="stat-label">{{ n.label }}</text></view></view>
    <view class="stat-lists">
      <view>
        <view class="section-heading"><text class="section-title">穿得最多</text></view>
        <button v-for="(u, i) in top" :key="u.garment.id" class="usage-row" @click="emit('open', u.garment.id, top.map((t) => t.garment.id))">
          <text class="rank">{{ i + 1 }}</text>
          <view class="thumb daylight"><GarmentImage :garment="u.garment" fill small /></view>
          <view class="usage-text"><text class="usage-name">{{ u.garment.name }}</text><text class="small muted">穿过 {{ u.wears }} 次{{ u.costPerWear !== null ? `，每次 ${formatMoney(u.costPerWear)}` : '' }}</text></view>
          <AppIcon name="right" :size="18" tone="faint" />
        </button>
        <text v-if="!top.length" class="muted small">还没有穿着记录</text>
      </view>
      <view>
        <view class="section-heading"><text class="section-title">很久没穿</text></view>
        <button v-for="u in idle" :key="u.garment.id" class="usage-row" @click="emit('open', u.garment.id, idle.map((t) => t.garment.id))">
          <view class="thumb daylight"><GarmentImage :garment="u.garment" fill small /></view>
          <view class="usage-text"><text class="usage-name">{{ u.garment.name }}</text><text class="small muted">{{ idleLabel(u) }}</text></view>
          <AppIcon name="right" :size="18" tone="faint" />
        </button>
        <text v-if="!idle.length" class="muted small">{{ data.wearLogs.length ? '这个季节的衣服都在穿' : '记录穿着以后，这里会列出很久没穿的' }}</text>
      </view>
    </view>
    <view class="mix-grid">
      <view v-for="mix in mixes" :key="mix.name">
        <view class="section-heading"><text class="section-title">{{ mix.name }}</text></view>
        <view v-for="s in mix.slices" :key="s.key" class="bar-row"><text class="bar-label">{{ s.label }}</text><view class="bar-track"><view class="bar-fill" :class="{ cloth: !!s.hex }" :style="{ width: width(s, mix.slices), background: s.hex }" /></view><text class="bar-count">{{ s.count }}</text></view>
      </view>
    </view>
  </view>
</template>
<style scoped>
.stats { padding-top: 16px; }
.stat-numbers { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 16px; }
.stat-value { display: block; font-size: 28px; font-weight: 600; line-height: 1.3; font-variant-numeric: tabular-nums; } .stat-label { display: block; font-size: 13px; color: var(--muted); }
.stat-lists { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 0 48px; }
.usage-row { display: flex; align-items: center; gap: 12px; width: 100%; padding: 6px 0; text-align: left; border-radius: 8px; } .usage-row:hover { background: var(--tile); } .usage-row:active { opacity: .6; }
.rank { width: 18px; font-size: 16px; font-weight: 600; text-align: center; flex-shrink: 0; }
.thumb { width: 48px; height: 60px; border-radius: 6px; overflow: hidden; background: var(--tile); flex-shrink: 0; }
.usage-text { flex: 1; min-width: 0; } .usage-text > * { display: block; } .usage-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.mix-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 0 48px; }
.bar-row { display: flex; align-items: center; gap: 10px; margin-bottom: 8px; font-size: 14px; }
.bar-label { width: calc(46px * var(--text)); flex-shrink: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.bar-track { flex: 1; height: 8px; }
.bar-fill { height: 100%; background: var(--ink); border-radius: 2px; } .bar-fill.cloth { box-shadow: inset 0 0 0 1px var(--swatch-edge); }
.bar-count { min-width: 24px; text-align: right; color: var(--muted); font-variant-numeric: tabular-nums; }
@media (max-width: 1050px) { .mix-grid { grid-template-columns: 1fr; } }
@media (max-width: 760px) {
  .stats { padding-top: 10px; }
  .stat-numbers { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 14px; } .stat-value { font-size: calc(24px * var(--bar-text)); }
  .stat-lists { grid-template-columns: 1fr; }
}
</style>
