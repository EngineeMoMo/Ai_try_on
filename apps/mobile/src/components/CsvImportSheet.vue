<script setup lang="ts">
import { computed, ref } from 'vue'
import { CATEGORIES } from '../domain/schema'
import { decodeCsvBytes, importTemplateCsv, planGarmentImport, type ImportPlan } from '../domain/csvImport'
import { wardrobe } from '../stores/wardrobe'
import { chooseSpreadsheet, downloadText } from '../platform/files'
import { makeId, messageOf, notify } from '../platform/utils'
import AppIcon from './AppIcon.vue'
import ModalSheet from './ModalSheet.vue'
const emit = defineEmits<{ close: [] }>()
const step = ref<'start' | 'preview' | 'done'>('start')
const busy = ref(false), plan = ref<ImportPlan | null>(null), fileName = ref(''), encoding = ref(''), added = ref<string[]>([])
const label = (id: string) => CATEGORIES.find((c) => c.id === id)?.label ?? id
const errors = computed(() => plan.value?.issues.filter((i) => i.level === 'error') ?? [])
const warnings = computed(() => plan.value?.issues.filter((i) => i.level === 'warning') ?? [])
const skipped = computed(() => plan.value?.issues.filter((i) => i.level === 'skipped') ?? [])
const shown = computed(() => [...errors.value, ...warnings.value, ...skipped.value].slice(0, 40))
const RULES = [['第一行', '列名，只有“名称”必填'], ['多个季节、场合、标签', '用 / 或逗号隔开'], ['已经有的衣服', '自动跳过']] as const
const LEVEL = { error: '没有导入', warning: '已调整', skipped: '已跳过' } as const

async function pick() {
  if (busy.value) return
  try {
    wardrobe.assertReal(); busy.value = true
    const file = await chooseSpreadsheet()
    if (!file) return
    const decoded = decodeCsvBytes(file.bytes)
    fileName.value = file.name; encoding.value = decoded.encoding
    const result = planGarmentImport(decoded.text, wardrobe.ui.data, makeId)
    if (result.fatal) { notify(result.fatal); return }
    plan.value = result; step.value = 'preview'
  } catch (e) { notify(messageOf(e)) } finally { busy.value = false }
}
function runImport() {
  if (!plan.value || busy.value || !plan.value.garments.length) return
  try { busy.value = true; added.value = wardrobe.addGarmentRows(plan.value.garments); step.value = 'done' } catch (e) { notify(messageOf(e)) } finally { busy.value = false }
}
function undo() {
  try { const result = wardrobe.deleteGarments(added.value); notify(`已撤销，移除了 ${result.deleted} 件`); emit('close') } catch (e) { notify(messageOf(e)) }
}
async function template() { try { const where = await downloadText('衣序导入模板.csv', importTemplateCsv()); if (where) notify(where) } catch (e) { notify(messageOf(e)) } }
</script>
<template>
  <ModalSheet title="导入表格" wide @close="emit('close')">
    <view v-if="step === 'start'">
      <text class="panel-copy">把衣服整理成表格，另存为 CSV，一次就能添加很多件。照片之后再补。</text>
      <view class="cells inset"><view v-for="[label, value] in RULES" :key="label" class="cell"><text class="cell-main">{{ label }}</text><text class="cell-value">{{ value }}</text></view></view>
    </view>
    <view v-else-if="step === 'preview' && plan">
      <text class="small muted">{{ fileName }}，{{ plan.rows }} 行，{{ encoding === 'gbk' ? 'GBK' : 'UTF-8' }}</text>
      <view class="counts" role="status">
        <text class="pill ok">可以导入 {{ plan.garments.length }}</text>
        <text v-if="plan.skippedDuplicates" class="pill">跳过重复 {{ plan.skippedDuplicates }}</text>
        <text v-if="plan.rejected" class="pill bad">有问题 {{ plan.rejected }}</text>
        <text v-if="warnings.length" class="pill">已调整 {{ warnings.length }}</text>
      </view>
      <text v-if="plan.ignoredColumns.length" class="small muted note">没有用到的列：{{ plan.ignoredColumns.join('、') }}</text>
      <view v-if="plan.garments.length" class="sample">
        <text class="block-title">要导入的</text>
        <view v-for="g in plan.garments.slice(0, 6)" :key="g.id" class="sample-row"><text class="name">{{ g.name }}</text><text class="small muted">{{ g.color }}{{ label(g.category) }}{{ g.collection === 'wishlist' ? '，想买' : '' }}{{ g.tags.length ? '，' + g.tags.join('、') : '' }}</text></view>
      </view>
      <view v-if="plan.issues.length" class="issues" tabindex="0" aria-label="需要看一下的问题">
        <text class="block-title">需要看一下 {{ plan.issues.length }}{{ plan.issuesTruncated ? '+' : '' }}</text>
        <view v-for="(issue, i) in shown" :key="i" class="issue" :class="issue.level"><text class="small"><b>第 {{ issue.line }} 行，{{ LEVEL[issue.level] }}：</b>{{ issue.message }}</text></view>
        <text v-if="plan.issues.length > shown.length" class="small muted">还有 {{ plan.issues.length - shown.length }} 条没有显示</text>
      </view>
    </view>
    <view v-else>
      <view class="empty" role="status"><view class="empty-icon"><AppIcon name="checkFull" :size="48" tone="success" /></view><text class="empty-title">已导入 {{ added.length }} 件</text><text class="empty-copy">在衣橱里点开，就能给它们补照片。</text></view>
    </view>
    <template v-if="step === 'start'" #footer><button class="secondary" :disabled="busy" @click="template">下载模板</button><button class="primary" :disabled="busy" @click="pick">{{ busy ? '读取中' : '选择文件' }}</button></template>
    <template v-else-if="step === 'preview'" #footer><button class="secondary" :disabled="busy" @click="step = 'start'">重新选择</button><button class="primary" :disabled="busy || !plan || !plan.garments.length" @click="runImport">导入 {{ plan ? plan.garments.length : 0 }} 件</button></template>
    <template v-else #footer><button class="secondary" @click="undo">撤销导入</button><button class="primary" @click="emit('close')">完成</button></template>
  </ModalSheet>
</template>
<style scoped>
.inset { background: var(--tile); } .inset .cell { flex-wrap: wrap; gap: 2px 20px; } .inset .cell-main { flex: none; max-width: 100%; } .inset .cell-value { flex: 1 1 calc(90px * var(--text)); }
.counts { display: flex; flex-wrap: wrap; gap: 8px; margin: 12px 0; }
.pill.ok { background: var(--ok-soft); color: var(--ok-ink); } .pill.bad { background: var(--error-soft); color: var(--error-ink); }
.note { display: block; margin-bottom: 10px; }
.block-title { display: block; font-weight: 600; margin: 14px 0 6px; }
.sample-row { display: flex; flex-direction: column; padding: 8px 0; border-top: 1px solid var(--line); }
.issues { margin-top: 6px; max-height: 240px; overflow-y: auto; }
.issue { padding: 6px 12px; border-radius: 6px; margin-bottom: 4px; background: var(--tile); }
.issue.error { background: var(--error-soft); color: var(--error-ink); }
.issue.skipped { color: var(--muted); }
</style>
