<script setup lang="ts">
import { computed } from 'vue'
import { wardrobe } from '../stores/wardrobe'
import { categoryBreakdown, colorBreakdown, formatMoney, idleGarments, idleLabel, mostWorn, seasonBreakdown, summarize, type Slice } from '../domain/stats'
import { conditions } from '../domain/conditions'
import AssetImage from './AssetImage.vue'
import AppIcon from './AppIcon.vue'
const emit = defineEmits<{ edit: [id: string] }>()
const data = computed(() => wardrobe.ui.data)
const summary = computed(() => summarize(data.value))
const top = computed(() => mostWorn(data.value, 5))
const idle = computed(() => idleGarments(data.value).slice(0, 8))
const categories = computed(() => categoryBreakdown(data.value))
const colors = computed(() => colorBreakdown(data.value))
const seasons = computed(() => seasonBreakdown(data.value))
const width = (slice: Slice, list: Slice[]) => `${Math.max(4, Math.round((slice.count / Math.max(1, ...list.map((s) => s.count))) * 100))}%`
const tiles = computed(() => [
  { label: '已有衣物', value: `${summary.value.owned} 件`, note: `${summary.value.favorites} 件是心头好` },
  { label: '衣橱总价值', value: summary.value.pricedCount ? formatMoney(summary.value.totalValue) : '—', note: summary.value.pricedCount ? `已记录价格的 ${summary.value.pricedCount} 件` : '填写价格后统计' },
  { label: '近30天穿着', value: `${summary.value.wearsLast30} 次`, note: '只统计点过“穿过了”的记录' },
  { label: '该多穿穿了', value: `${summary.value.idle} 件`, note: `${summary.value.neverWorn} 件还没穿过` },
])
</script>
<template>
  <view v-if="!summary.owned" class="empty">
    <view class="empty-icon"><AppIcon name="hanger" :size="35" color="#344B9B" /></view>
    <text class="empty-title">衣橱里还没有衣物</text>
    <text class="empty-copy">添加几件衣服，并在日历里记录穿过，这里就会告诉你哪些穿得多、哪些该多穿穿。</text>
  </view>
  <view v-else class="stats">
    <view class="stat-tiles">
      <view v-for="tile in tiles" :key="tile.label" class="stat-tile">
        <text class="stat-label">{{ tile.label }}</text>
        <text class="stat-value">{{ tile.value }}</text>
        <text class="stat-note">{{ tile.note }}</text>
      </view>
    </view>

    <view class="stats-grid">
      <view class="panel">
        <text class="section-title">穿得最多</text>
        <view v-if="top.length">
          <button v-for="(u, i) in top" :key="u.garment.id" class="usage-row" :aria-label="`${u.garment.name}，穿过${u.wears}次`" @click="emit('edit', u.garment.id)">
            <text class="rank">{{ i + 1 }}</text>
            <view class="thumb"><AssetImage :media-id="u.garment.mediaId" :label="u.garment.name" /></view>
            <view class="usage-text"><text class="usage-name">{{ u.garment.name }}</text><text class="small muted">穿过 {{ u.wears }} 次{{ u.costPerWear !== null ? ` · 平均每次 ${formatMoney(u.costPerWear)}` : '' }}</text></view>
          </button>
        </view>
        <text v-else class="small muted quiet">还没有穿着记录。在日历里点“今天穿过了”，这里才会有数据。</text>
      </view>

      <view class="panel">
        <text class="section-title">该多穿穿了</text>
        <text class="small muted hint">{{ conditions(data.settings).season }}季能穿、超过60天没穿（或买了两周还没穿）的衣物，已收起的不提醒。</text>
        <view v-if="idle.length">
          <button v-for="u in idle" :key="u.garment.id" class="usage-row" :aria-label="`${u.garment.name}，${idleLabel(u)}`" @click="emit('edit', u.garment.id)">
            <view class="thumb"><AssetImage :media-id="u.garment.mediaId" :label="u.garment.name" /></view>
            <view class="usage-text"><text class="usage-name">{{ u.garment.name }}</text><text class="small muted">{{ idleLabel(u) }}</text></view>
          </button>
        </view>
        <text v-else class="small muted quiet">这个季节的衣物都穿得很均匀，不需要提醒。</text>
      </view>
    </view>

    <view class="panel mix">
      <text class="section-title">衣橱的构成</text>
      <view class="mix-grid">
        <view>
          <text class="mix-title">类别</text>
          <view v-for="s in categories" :key="s.key" class="bar-row"><text class="bar-label">{{ s.label }}</text><view class="bar-track"><view class="bar-fill" :style="{ width: width(s, categories) }" /></view><text class="bar-count">{{ s.count }}</text></view>
        </view>
        <view>
          <text class="mix-title">颜色</text>
          <view v-for="s in colors" :key="s.key" class="bar-row"><view class="swatch" :style="{ background: s.hex }" /><text class="bar-label">{{ s.label }}</text><view class="bar-track"><view class="bar-fill" :style="{ width: width(s, colors) }" /></view><text class="bar-count">{{ s.count }}</text></view>
        </view>
        <view>
          <text class="mix-title">季节<text class="small muted">（可多选，会重复计数）</text></text>
          <view v-for="s in seasons" :key="s.key" class="bar-row"><text class="bar-label">{{ s.label }}</text><view class="bar-track"><view class="bar-fill" :style="{ width: width(s, seasons) }" /></view><text class="bar-count">{{ s.count }}</text></view>
        </view>
      </view>
    </view>
  </view>
</template>
<style scoped>
.stat-tiles { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 14px; margin-bottom: 22px; }
.stat-tile { background: white; border: 1px solid var(--line); border-radius: 13px; padding: 18px 18px 16px; }
.stat-label { display: block; font-size: 12px; color: var(--muted); }
.stat-value { display: block; font-size: 26px; font-weight: 550; margin: 8px 0 6px; color: var(--ink); }
.stat-note { display: block; font-size: 11px; color: var(--muted); line-height: 1.6; }
.stats-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 22px; margin-bottom: 22px; }
.hint { display: block; margin: 8px 0 4px; line-height: 1.7; }
.quiet { display: block; margin-top: 16px; line-height: 1.8; }
.usage-row { display: flex; align-items: center; gap: 12px; width: 100%; text-align: left; padding: 10px 0; border-top: 1px solid var(--line); margin-top: 8px; }
.usage-row:first-of-type { margin-top: 14px; }
.rank { width: 18px; font-size: 13px; color: var(--accent); font-weight: 600; text-align: center; flex-shrink: 0; }
.thumb :deep(.asset-image) { width: 100%; height: 100%; }
.thumb { width: 46px; height: 56px; border-radius: 8px; overflow: hidden; background: #f1f4f8; flex-shrink: 0; }
.usage-text { min-width: 0; }
.usage-name { display: block; font-size: 14px; font-weight: 550; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.mix-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 30px; margin-top: 18px; }
.mix-title { display: block; font-size: 12px; font-weight: 600; margin-bottom: 12px; color: var(--muted); }
.bar-row { display: flex; align-items: center; gap: 9px; margin-bottom: 11px; font-size: 12px; }
.bar-label { width: 44px; flex-shrink: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.bar-track { flex: 1; height: 8px; background: #edf1f6; border-radius: 4px; overflow: hidden; }
.bar-fill { height: 100%; background: var(--accent); border-radius: 4px; }
.bar-count { width: 22px; text-align: right; color: var(--muted); }
.swatch { width: 12px; height: 12px; border-radius: 50%; border: 1px solid #00000018; flex-shrink: 0; }
@media (max-width: 1050px) { .mix-grid { grid-template-columns: 1fr; gap: 22px; } }
@media (max-width: 760px) {
  .stat-tiles { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
  .stat-tile { padding: 14px; } .stat-value { font-size: 22px; }
  .stats-grid { grid-template-columns: 1fr; gap: 16px; }
}
</style>
