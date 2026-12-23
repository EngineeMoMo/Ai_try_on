<script setup lang="ts">
import { useAssetUrl } from './assetUrl'
import AppIcon from './AppIcon.vue'
const props = withDefaults(defineProps<{ mediaId?: string | null, label?: string, mode?: 'aspectFit' | 'aspectFill' }>(), { mode: 'aspectFit', label: '衣物照片' })
const { src, failed } = useAssetUrl(() => props.mediaId)
</script>
<template>
  <image v-if="src && !failed" class="asset-image" :src="src" :mode="mode" :aria-label="label" @error="failed = true" />
  <view v-else class="asset-missing"><AppIcon name="hanger" :size="38" color="#91A0B5" /><text class="small">{{ failed ? '素材无法读取' : '等待添加照片' }}</text></view>
</template>
