<script setup lang="ts">
import { useAssetUrl } from './assetUrl'
import AppIcon from './AppIcon.vue'
/** `small`: shown small, in a list; the small copy of the photo is used. */
const props = withDefaults(defineProps<{ mediaId?: string | null, label?: string, mode?: 'aspectFit' | 'aspectFill', small?: boolean }>(), { mode: 'aspectFit', label: '衣服照片', small: false })
const { src, failed } = useAssetUrl(() => props.mediaId, props.small)
</script>
<template>
  <image v-if="src && !failed" class="asset-image" :src="src" :mode="mode" :aria-label="label" @error="failed = true" />
  <view v-else class="asset-missing"><AppIcon name="hanger" :size="34" tone="faint" /><text class="small">{{ failed ? '图片打不开' : '还没有照片' }}</text></view>
</template>
