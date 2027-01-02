<script setup lang="ts">
import { computed } from 'vue'
import { formatBytes } from '../domain/mediaAudit'
import { RELEASES, appUpdate, getUpdate, lookForUpdate } from '../platform/appUpdate'
import { openLink } from '../platform/openLink'

/** The version of the Android app, and the way to a newer one. Only shown inside the app. */
const busy = computed(() => appUpdate.step === 'loading' || appUpdate.step === 'looking')
const percent = computed(() => appUpdate.size ? Math.min(99, Math.floor(appUpdate.loaded / appUpdate.size * 100)) : 0)
/** All of it is here, perhaps since another day: nothing is fetched any more. */
const here = computed(() => appUpdate.step === 'ready' || appUpdate.size > 0 && appUpdate.loaded === appUpdate.size)
const toFetch = computed(() => here.value ? '已经下载好了' : appUpdate.loaded && !busy.value ? `还要下载 ${formatBytes(appUpdate.size - appUpdate.loaded)}` : `要下载 ${formatBytes(appUpdate.size)}`)
const state = computed(() => appUpdate.step === 'looking' ? '正在检查' : appUpdate.step === 'current' ? '已经是最新版本' : '')
</script>
<template>
  <view class="app-update">
    <template v-if="appUpdate.next">
      <text class="section-title">有新版本 {{ appUpdate.next }}</text>
      <text class="panel-note">现在是 {{ appUpdate.version }}，{{ toFetch }}。</text>
      <view v-if="appUpdate.notes.length" class="changes"><text v-for="line in appUpdate.notes" :key="line" class="change">{{ line }}</text></view>
      <view v-if="busy && !here" class="notice coming"><view class="between row"><text>正在下载</text><text class="small muted">{{ percent }}%</text></view><view class="meter" role="progressbar" :aria-valuenow="percent" aria-valuemin="0" aria-valuemax="100" aria-label="下载进度"><view class="meter-fill" :style="{ width: percent + '%' }" /></view></view>
      <view v-else-if="appUpdate.problem" class="notice error" role="status">{{ appUpdate.problem }}</view>
      <view v-if="here || !busy" class="actions"><button class="primary" :disabled="busy" @click="getUpdate">{{ appUpdate.problem ? '再试一次' : here ? '安装' : '更新' }}</button><button v-if="appUpdate.problem" class="secondary" @click="openLink(RELEASES)">用浏览器下载</button></view>
      <text class="panel-note">{{ here ? '' : '下载好以后' }}手机会问要不要更新，第一次要先允许衣序安装应用。衣服和照片都会保留。</text>
    </template>
    <template v-else>
      <view class="cells inset"><view class="cell"><view class="cell-main"><text class="line">版本 {{ appUpdate.version }}</text><text v-if="state" class="line small muted" role="status">{{ state }}</text></view><button class="secondary small" :disabled="busy" @click="lookForUpdate">检查更新</button></view></view>
      <view v-if="appUpdate.problem" class="notice error" role="status">{{ appUpdate.problem }}</view>
    </template>
  </view>
</template>
<style scoped>
.app-update { margin-bottom: 24px; } .app-update .section-title, .app-update .panel-note, .line { display: block; }
.inset { background: var(--tile); } .inset .secondary { background: var(--white); }
.changes { margin: 12px 0; padding-left: calc(18px * var(--text)); } .change { display: list-item; list-style: disc; font-size: 15px; line-height: 1.6; } .change + .change { margin-top: 4px; }
.notice { margin: 14px 0 0; } .actions { margin: 14px 0 10px; }
</style>
