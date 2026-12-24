<script setup lang="ts">
import { adding, addPhotos } from '../stores/adding'
import type { Garment } from '../domain/schema'
import PopMenu, { type MenuItem } from './PopMenu.vue'
import AppIcon from './AppIcon.vue'

/** The plus in the corner. `wide` shows it as a button with words on a wide screen. */
const props = withDefaults(defineProps<{ collection?: Garment['collection'], wide?: boolean }>(), { collection: 'owned', wide: false })
const emit = defineEmits<{ added: [id: string] }>()
const items: MenuItem[] = [{ id: 'photo', label: '从相册选', icon: 'photo' }, { id: 'camera', label: '拍照', icon: 'camera' }, { id: 'link', label: '粘贴商品链接', icon: 'link' }, { id: 'table', label: '导入表格', icon: 'table' }]
async function pick(id: string) {
  if (id === 'link' || id === 'table') { adding.sheet = id; return }
  const added = await addPhotos(props.collection, id === 'camera')
  if (added) emit('added', added)
}
</script>
<template>
  <PopMenu label="添加衣服" :items="items" @pick="pick"><template #default="{ open }"><button class="add" :class="{ wide }" aria-label="添加衣服" aria-haspopup="menu" :aria-expanded="open" :disabled="adding.busy"><view class="add-phone"><AppIcon name="plus" /></view><view class="add-wide"><AppIcon name="plus" :size="20" tone="white" /><text>{{ adding.busy ? '正在保存' : '添加衣服' }}</text></view></button></template></PopMenu>
</template>
<style scoped>
.add { display: inline-flex; align-items: center; justify-content: center; width: 44px; height: 44px; border-radius: 8px; }
.add:hover { background: var(--tile); } .add:active { opacity: .6; }
.add-phone { display: flex; } .add-wide { display: none; }
@media (min-width: 761px) {
  .add.wide { width: auto; padding: 0 18px 0 14px; background: var(--ink); color: var(--white); font-weight: 600; }
  .wide .add-phone { display: none; } .wide .add-wide { display: flex; align-items: center; gap: 6px; }
}
</style>
