<script setup lang="ts">
import { computed, ref } from 'vue'
import { wardrobe } from '../stores/wardrobe'
import { checkTagName, collectTags, tagKey } from '../domain/tags'
import { confirmAction, messageOf, notify } from '../platform/utils'
import { MAX_TAG_LENGTH } from '../domain/schema'
import ModalSheet from './ModalSheet.vue'
const emit = defineEmits<{ close: [] }>()
// Tags are shared by the wardrobe and the wish list, so this lists every tag in use.
const tags = computed(() => collectTags(wardrobe.ui.data.garments))
const editing = ref(''), draft = ref('')
const draftCheck = computed(() => checkTagName(draft.value))
const target = computed(() => draftCheck.value.problem ? null : tags.value.find((t) => tagKey(t.tag) === tagKey(draftCheck.value.tag) && tagKey(t.tag) !== tagKey(editing.value)))
function begin(tag: string) { editing.value = tag; draft.value = tag }
function cancel() { editing.value = ''; draft.value = '' }
async function save() {
  const from = editing.value
  const { tag, problem } = draftCheck.value
  if (problem === 'empty') { notify('标签不能是空的'); return }
  if (problem === 'too-long') { notify(`标签太长，最多 ${MAX_TAG_LENGTH} 个字`); return }
  const merge = target.value
  if (merge && !(await confirmAction('合并标签', `「${from}」会并入已有的「${merge.tag}」，用到「${from}」的衣物都改为「${merge.tag}」。这一步不能自动撤销。`, '合并'))) return
  try {
    const count = wardrobe.renameTag(from, tag)
    notify(count ? (merge ? `已合并，改了 ${count} 件衣物` : `已改名，改了 ${count} 件衣物`) : '没有变化')
    cancel()
  } catch (e) { notify(messageOf(e)) }
}
async function remove(tag: string, count: number) {
  if (!(await confirmAction('删除标签', `从 ${count} 件衣物上去掉「${tag}」。衣物本身不会被删除。`, '删除'))) return
  try { const n = wardrobe.deleteTag(tag); notify(`已从 ${n} 件衣物上去掉「${tag}」`); if (editing.value && tagKey(editing.value) === tagKey(tag)) cancel() } catch (e) { notify(messageOf(e)) }
}
</script>
<template>
  <ModalSheet title="管理标签" @close="emit('close')">
    <view class="notice">改名或合并会同时作用于已有衣服和想买清单里的所有衣物。改成一个已存在的标签，就是把两个合并。</view>
    <view v-if="!tags.length" class="empty-note"><text>还没有标签。在衣物的编辑窗口里添加，或者用批量修改一次加给多件。</text></view>
    <view v-else class="tag-list" role="list" aria-label="所有标签">
      <view v-for="t in tags" :key="t.tag" class="tag-row" role="listitem">
        <template v-if="editing && tagKey(editing) === tagKey(t.tag)">
          <input v-model="draft" class="field-input tag-input" :maxlength="MAX_TAG_LENGTH * 2" :aria-label="`把标签「${t.tag}」改名为`" @confirm="save" />
          <text v-if="target" class="small hint">已有「{{ target.tag }}」，保存会合并。</text>
          <view class="row-actions"><button class="primary small-btn" @click="save">{{ target ? '合并' : '保存' }}</button><button class="text-button small" @click="cancel">取消</button></view>
        </template>
        <template v-else>
          <view class="tag-name"><text class="tag-text">#{{ t.tag }}</text><text class="small muted">{{ t.count }} 件</text></view>
          <view class="row-actions"><button class="text-button small" :aria-label="`重命名标签「${t.tag}」`" @click="begin(t.tag)">重命名</button><button class="text-button small danger-text" :aria-label="`删除标签「${t.tag}」`" @click="remove(t.tag, t.count)">删除</button></view>
        </template>
      </view>
    </view>
    <template #footer><button class="primary" @click="emit('close')">完成</button></template>
  </ModalSheet>
</template>
<style scoped>
.tag-list { margin-top: 6px; }
.tag-row { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px 12px; padding: 10px 0; border-top: 1px solid var(--line); }
.tag-name { display: flex; align-items: baseline; gap: 10px; min-width: 0; }
.tag-text { font-size: 15px; font-weight: 550; overflow-wrap: anywhere; }
.row-actions { display: flex; align-items: center; gap: 4px; }
.tag-input { flex: 1 1 160px; min-width: 0; }
.hint { flex-basis: 100%; color: #465a86; }
.small-btn { min-height: 38px; padding: 6px 14px; font-size: 13px; }
.danger-text { color: var(--danger); }
.empty-note { padding: 18px 0 6px; font-size: 13px; color: #4F5D72; line-height: 1.8; }
</style>
