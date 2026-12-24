<script setup lang="ts">
import { computed, ref } from 'vue'
import { linkInText, linkName, titleInText } from '../domain/shops'
import { addFromLink } from '../stores/adding'
import ModalSheet from './ModalSheet.vue'
const emit = defineEmits<{ close: [], added: [id: string] }>()
const text = ref('')
const link = computed(() => linkInText(text.value))
function add() { const id = addFromLink(text.value); if (id) emit('added', id) }
</script>
<template>
  <ModalSheet title="粘贴商品链接" @close="emit('close')">
    <textarea v-model="text" class="field-textarea" maxlength="2048" placeholder="在商店里点“分享”，把复制到的文字整段粘贴到这里" aria-label="商品链接或分享文字" />
    <view v-if="link" class="found" role="status"><text class="pill">{{ linkName(link) }}</text><text class="found-title">{{ titleInText(text) || link }}</text></view>
    <text v-else class="panel-note">{{ text.trim() ? '这段文字里还没有链接。' : '京东、天猫、淘宝、亚马逊和其他网站的链接都可以。' }}</text>
    <template #footer><button class="primary" :disabled="!link" @click="add">加入想买</button></template>
  </ModalSheet>
</template>
<style scoped>
.found { display: flex; align-items: center; gap: 8px; margin-top: 12px; }
.found-title { min-width: 0; font-size: 14px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
</style>
