<script setup lang="ts">
import { MODE_LABELS, STATUS_LABELS, type Job } from '../platform/api'
import AppIcon from './AppIcon.vue'

/** What the try-on service was asked to do: one row for every task, with what can be done about it now. */
defineProps<{ jobs: Job[], busy: boolean }>()
const emit = defineEmits<{ view: [job: Job], cancel: [job: Job], resume: [job: Job], remove: [job: Job] }>()
</script>

<template>
  <template v-if="jobs.length">
    <view class="section-heading"><text class="section-title">试穿记录</text></view>
    <view v-for="job in jobs" :key="job.id" class="job-row">
      <view class="job-words"><view class="job-name"><text>{{ MODE_LABELS[job.mode] }}{{ job.input.bottoms_media_id ? '，上装和下装' : '' }}</text><text class="pill">{{ STATUS_LABELS[job.status] || job.status }}</text></view><text class="small muted">{{ new Date(job.created_at).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) }}</text><text v-if="job.cancel_requested && job.status === 'succeeded'" class="job-line muted">取消前已经生成完，费用以账单为准。</text><text v-if="job.error" class="job-line danger-text">{{ job.error.message }}</text></view>
      <view class="job-actions">
        <button v-if="job.status === 'succeeded'" class="secondary small" :disabled="busy" @click="emit('view', job)">查看</button>
        <button v-if="['queued', 'running'].includes(job.status)" class="secondary small" :disabled="busy" @click="emit('cancel', job)">取消</button>
        <button v-if="job.status === 'submission_unknown'" class="secondary small" :disabled="busy" @click="emit('resume', job)">重新查询</button>
        <button v-if="['succeeded', 'failed', 'canceled'].includes(job.status)" class="icon-button" aria-label="删除这条记录" :disabled="busy" @click="emit('remove', job)"><AppIcon name="delete" :size="20" tone="muted" /></button>
      </view>
    </view>
  </template>
</template>

<style scoped>
.job-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 10px 0; border-top: 1px solid var(--line); }
.job-words { min-width: 0; } .job-name { display: flex; flex-wrap: wrap; align-items: center; gap: 2px 8px; } .job-line { display: block; font-size: 13px; }
.job-actions { display: flex; align-items: center; gap: 4px; flex-shrink: 0; }
</style>
