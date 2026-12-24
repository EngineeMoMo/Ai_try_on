<script setup lang="ts">
import { computed, ref } from 'vue'
import { CATEGORIES, OCCASIONS, SEASONS, type Garment } from '../domain/schema'
import type { BatchPatch } from '../domain/batch'
import { wardrobe } from '../stores/wardrobe'
import { collectTags, parseTags, tagKey } from '../domain/tags'
import { MAX_TAG_LENGTH } from '../domain/schema'
import { messageOf, notify } from '../platform/utils'
import ModalSheet from './ModalSheet.vue'
const props = defineProps<{ ids: string[] }>()
const emit = defineEmits<{ close: [], done: [] }>()
const AVAILABILITY = [{ id: 'ready', label: '可穿' }, { id: 'laundry', label: '洗护中' }, { id: 'stored', label: '已收起' }] as const
const category = ref<Garment['category'] | ''>(''), availability = ref<Garment['availability'] | ''>(''), favorite = ref<'' | 'yes' | 'no'>('')
const seasonsOn = ref(false), seasons = ref<Array<typeof SEASONS[number]>>([]), occasionsOn = ref(false), occasions = ref<Array<typeof OCCASIONS[number]>>([]), purchase = ref(false)
const addText = ref(''), removeTags = ref<string[]>([])
const selectedGarments = computed(() => wardrobe.ui.data.garments.filter((g) => props.ids.includes(g.id)))
const presentTags = computed(() => collectTags(selectedGarments.value))
const allTags = computed(() => collectTags(wardrobe.ui.data.garments).filter((t) => !parseTags(addText.value).tags.map(tagKey).includes(tagKey(t.tag))).slice(0, 8))
const hasWishlist = computed(() => wardrobe.ui.data.garments.some((g) => props.ids.includes(g.id) && g.collection === 'wishlist'))
function toggle<T>(list: T[], value: T): T[] { return list.includes(value) ? list.filter((x) => x !== value) : [...list, value] }
function save() {
  const patch: BatchPatch = {}
  if (category.value) patch.category = category.value
  if (availability.value) patch.availability = availability.value
  if (seasonsOn.value) patch.seasons = seasons.value
  if (occasionsOn.value) patch.occasions = occasions.value
  if (favorite.value) patch.favorite = favorite.value === 'yes'
  if (purchase.value) patch.markPurchased = true
  const added = parseTags(addText.value)
  if (added.tooLong.length) { notify(`标签「${added.tooLong[0]!.slice(0, 12)}…」太长，每个标签最多${MAX_TAG_LENGTH}个字。`); return }
  if (added.tags.length) patch.addTags = added.tags
  if (removeTags.value.length) patch.removeTags = removeTags.value
  try { const count = wardrobe.batchUpdate(props.ids, patch); notify(`已修改${count}件`); emit('done') } catch (e) { notify(messageOf(e)) }
}
</script>
<template>
  <ModalSheet :title="`批量修改 ${ids.length} 件`" @close="emit('close')">
    <view class="notice">只修改你选择的项目，其余保持不变。所有衣物要么全部修改成功，要么全部不变。</view>
    <view class="field"><text class="field-label">类别</text><view class="chips"><button class="chip" :class="{ selected: !category }" @click="category = ''">不修改</button><button v-for="c in CATEGORIES" :key="c.id" class="chip" :class="{ selected: category === c.id }" @click="category = c.id">{{ c.label }}</button></view></view>
    <view class="field"><text class="field-label">状态</text><view class="chips"><button class="chip" :class="{ selected: !availability }" @click="availability = ''">不修改</button><button v-for="a in AVAILABILITY" :key="a.id" class="chip" :class="{ selected: availability === a.id }" @click="availability = a.id">{{ a.label }}</button></view></view>
    <view class="field"><text class="field-label">适合季节</text><view class="chips"><button class="chip" :class="{ selected: !seasonsOn }" @click="seasonsOn = false">不修改</button><button v-for="s in SEASONS" :key="s" class="chip" :class="{ selected: seasonsOn && seasons.includes(s) }" @click="seasonsOn = true; seasons = toggle(seasons, s)">{{ s }}</button></view><text v-if="seasonsOn" class="small muted hint">将替换为所选季节{{ seasons.length ? '' : '（当前未选，会清空季节）' }}。</text></view>
    <view class="field"><text class="field-label">穿着场景</text><view class="chips"><button class="chip" :class="{ selected: !occasionsOn }" @click="occasionsOn = false">不修改</button><button v-for="s in OCCASIONS" :key="s" class="chip" :class="{ selected: occasionsOn && occasions.includes(s) }" @click="occasionsOn = true; occasions = toggle(occasions, s)">{{ s }}</button></view><text v-if="occasionsOn" class="small muted hint">将替换为所选场景{{ occasions.length ? '' : '（当前未选，会清空场景）' }}。</text></view>
    <view class="field"><text class="field-label">喜欢</text><view class="chips"><button class="chip" :class="{ selected: !favorite }" @click="favorite = ''">不修改</button><button class="chip" :class="{ selected: favorite === 'yes' }" @click="favorite = 'yes'">设为喜欢</button><button class="chip" :class="{ selected: favorite === 'no' }" @click="favorite = 'no'">取消喜欢</button></view></view>
    <view class="field"><text class="field-label">添加标签（空格或逗号分隔，加到每件衣物上，不影响它们原有的标签）</text><input v-model="addText" class="field-input" maxlength="240" placeholder="例如：面试 出差" aria-label="批量添加标签" /><view v-if="allTags.length" class="chips below-input" role="group" aria-label="常用标签"><button v-for="t in allTags" :key="t.tag" class="chip" @click="addText = (addText.trim() + ' ' + t.tag).trim()">+ {{ t.tag }}</button></view></view>
    <view v-if="presentTags.length" class="field"><text class="field-label">移除标签（点选后，从选中的衣物上去掉）</text><view class="chips" role="group" aria-label="要移除的标签"><button v-for="t in presentTags" :key="t.tag" class="chip" :class="{ selected: removeTags.includes(t.tag) }" :aria-pressed="removeTags.includes(t.tag)" @click="removeTags = toggle(removeTags, t.tag)">{{ t.tag }}（{{ t.count }}件）</button></view></view>
    <view v-if="hasWishlist" class="field"><text class="field-label">想买清单</text><view class="chips"><button class="chip" :class="{ selected: purchase }" @click="purchase = !purchase">买下了，放进衣橱</button></view><text class="small muted hint">只影响选中的想买衣物，已有衣物不受影响。</text></view>
    <template #footer><button class="secondary" @click="emit('close')">取消</button><button class="primary" @click="save">应用到 {{ ids.length }} 件</button></template>
  </ModalSheet>
</template>
<style scoped>
.hint { display: block; margin-top: 8px; line-height: 1.7; }
.below-input { margin-top: 10px; }
</style>
