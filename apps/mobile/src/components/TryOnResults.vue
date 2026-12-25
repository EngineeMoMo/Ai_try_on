<script setup lang="ts">
import { ref } from 'vue'
import type { MediaAsset } from '../domain/schema'
import AppIcon from './AppIcon.vue'
import AssetImage from './AssetImage.vue'
import ShowMore from './ShowMore.vue'

/** The try-on pictures that were kept on this device. */
defineProps<{ results: MediaAsset[], busy: boolean }>()
const emit = defineEmits<{ show: [id: string], remove: [id: string] }>()
// Every result is a whole photo; a long list of them is shown in parts, like the wardrobe.
const PART = 12, limit = ref(PART)
</script>

<template>
  <template v-if="results.length">
    <view class="section-heading"><text class="section-title">保存的结果</text></view>
    <view class="saved-results">
      <view v-for="asset in results.slice(0, limit)" :key="asset.id" class="saved-result">
        <button class="saved-preview daylight" :aria-label="`看${new Date(asset.createdAt).toLocaleDateString('zh-CN')}的结果`" @click="emit('show', asset.id)"><AppIcon v-if="asset.mime.startsWith('video/')" name="video" :size="44" tone="muted" /><AssetImage v-else :media-id="asset.id" label="试穿结果" small /></button>
        <view class="saved-foot"><text class="small muted">{{ new Date(asset.createdAt).toLocaleDateString('zh-CN') }}</text><button class="icon-button" aria-label="删除这张结果" :disabled="busy" @click="emit('remove', asset.id)"><AppIcon name="delete" :size="18" tone="muted" /></button></view>
      </view>
    </view>
    <ShowMore v-if="results.length > limit" :key="limit" :rest="results.length - limit" unit="张" @more="limit += PART" />
  </template>
</template>

<style scoped>
.saved-results { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 12px 16px; }
.saved-preview { display: flex; align-items: center; justify-content: center; width: 100%; aspect-ratio: 3 / 4; background: var(--tile); border-radius: 8px; overflow: hidden; }
.saved-foot { display: flex; align-items: center; justify-content: space-between; min-height: 40px; } .saved-foot .icon-button { width: 36px; height: 36px; margin-right: -8px; }
@media (max-width: 760px) {
  .saved-results { grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; }
}
</style>
