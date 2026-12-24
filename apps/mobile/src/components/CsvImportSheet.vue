<script setup lang="ts">
import { computed, ref } from 'vue'
import { CATEGORIES } from '../domain/schema'
import { decodeCsvBytes, importTemplateCsv, planGarmentImport, type ImportPlan } from '../domain/csvImport'
import { wardrobe } from '../stores/wardrobe'
import { chooseSpreadsheet, downloadText } from '../platform/files'
import { makeId, messageOf, notify } from '../platform/utils'
import ModalSheet from './ModalSheet.vue'
const emit = defineEmits<{ close: [] }>()
const step = ref<'start' | 'preview' | 'done'>('start')
const busy = ref(false), plan = ref<ImportPlan | null>(null), fileName = ref(''), encoding = ref(''), added = ref<string[]>([])
const label = (id: string) => CATEGORIES.find((c) => c.id === id)?.label ?? id
const errors = computed(() => plan.value?.issues.filter((i) => i.level === 'error') ?? [])
const warnings = computed(() => plan.value?.issues.filter((i) => i.level === 'warning') ?? [])
const skipped = computed(() => plan.value?.issues.filter((i) => i.level === 'skipped') ?? [])
const shown = computed(() => [...errors.value, ...warnings.value, ...skipped.value].slice(0, 40))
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
  try { const result = wardrobe.deleteGarments(added.value); notify(`已撤销，移除了${result.deleted}件`); emit('close') } catch (e) { notify(messageOf(e)) }
}
function template() { try { downloadText('衣序导入模板.csv', importTemplateCsv()) } catch (e) { notify(messageOf(e)) } }
</script>
<template>
  <ModalSheet title="从表格导入衣物" wide @close="emit('close')">
    <view v-if="step === 'start'">
      <view class="notice">导入的是衣物的<b>文字信息</b>（名称、类别、颜色、标签、品牌、价格等），<b>不含照片</b>；穿着次数和穿着记录也不会导入。导入后可以在衣橱里逐件补照片。</view>
      <view class="steps">
        <text>第一行是列名，只有“名称”必填；列的顺序随意，英文列名也认。</text>
        <text>用本应用“导出衣物清单”得到的文件可以直接导入；已经在衣橱里的衣物（名称、类别、品牌、颜色、尺码相同）会被跳过，不会重复。</text>
        <text>Excel 另存的 CSV（UTF-8 或 GBK）都能读。多个季节、场景、标签用 / 或逗号分开。</text>
        <text>先看预览，确认后才会导入；导入后可以立刻撤销。</text>
      </view>
    </view>
    <view v-else-if="step === 'preview' && plan">
      <text class="small muted">{{ fileName }}，共 {{ plan.rows }} 行，编码 {{ encoding === 'gbk' ? 'GBK' : 'UTF-8' }}</text>
      <view class="counts" role="status">
        <text class="pill ok">可导入 {{ plan.garments.length }} 件</text>
        <text v-if="plan.skippedDuplicates" class="pill">跳过重复 {{ plan.skippedDuplicates }}</text>
        <text v-if="plan.rejected" class="pill bad">有问题没导入 {{ plan.rejected }}</text>
        <text v-if="warnings.length" class="pill">已自动调整 {{ warnings.length }} 处</text>
      </view>
      <text v-if="plan.ignoredColumns.length" class="small muted note">没有用到的列：{{ plan.ignoredColumns.join('、') }}</text>
      <view v-if="plan.garments.length" class="sample">
        <text class="small block-title">将导入（前 {{ Math.min(6, plan.garments.length) }} 件）</text>
        <view v-for="g in plan.garments.slice(0, 6)" :key="g.id" class="sample-row"><text class="name">{{ g.name }}</text><text class="small muted">{{ g.color }}{{ label(g.category) }}{{ g.collection === 'wishlist' ? '，想买清单' : '' }}{{ g.tags.length ? '，' + g.tags.map((t) => '#' + t).join(' ') : '' }}</text></view>
      </view>
      <view v-if="plan.issues.length" class="issues" tabindex="0" aria-label="需要留意的问题列表">
        <text class="small block-title">需要留意（{{ plan.issues.length }}{{ plan.issuesTruncated ? '+' : '' }}）</text>
        <view v-for="(issue, i) in shown" :key="i" class="issue" :class="issue.level"><text class="small"><b>第 {{ issue.line }} 行，{{ LEVEL[issue.level] }}：</b>{{ issue.message }}</text></view>
        <text v-if="plan.issues.length > shown.length" class="small muted">…还有 {{ plan.issues.length - shown.length }} 条没有显示。</text>
      </view>
    </view>
    <view v-else>
      <view class="notice" role="status">已导入 {{ added.length }} 件。它们还没有照片，可以在衣橱里点开逐件添加。</view>
      <text class="small muted">想反悔？现在可以撤销这次导入（只移除刚导入的这些衣物）。</text>
    </view>
    <template v-if="step === 'start'" #footer><button class="secondary" :disabled="busy" @click="template">下载导入模板</button><button class="primary" :disabled="busy" @click="pick">{{ busy ? '读取中…' : '选择表格文件' }}</button></template>
    <template v-else-if="step === 'preview'" #footer><button class="secondary" :disabled="busy" @click="step = 'start'">重新选择</button><button class="primary" :disabled="busy || !plan || !plan.garments.length" @click="runImport">导入 {{ plan ? plan.garments.length : 0 }} 件</button></template>
    <template v-else #footer><button class="secondary" @click="undo">撤销这次导入</button><button class="primary" @click="emit('close')">完成</button></template>
  </ModalSheet>
</template>
<style scoped>
.steps { display: grid; gap: 12px; margin: 4px 0 10px; }
.steps > * { display: block; padding-left: 16px; border-left: 3px solid var(--line); }
.counts { display: flex; flex-wrap: wrap; gap: 8px; margin: 12px 0; }
.pill.ok { background: #dcefe6; color: #225a44; } .pill.bad { background: #fbecee; color: #97202f; }
.note { display: block; margin-bottom: 10px; }
.block-title { display: block; font-weight: 600; margin: 14px 0 6px; }
.sample-row { display: flex; flex-direction: column; padding: 8px 0; border-top: 1px solid var(--line); }
.sample-row .name { font-weight: 600; }
.issues { margin-top: 6px; max-height: 240px; overflow-y: auto; }
.issue { padding: 6px 12px; border-radius: 4px; margin-bottom: 4px; background: var(--tile); }
.issue.error { background: #fbecee; color: #97202f; }
.issue.skipped { color: var(--muted); }
</style>
