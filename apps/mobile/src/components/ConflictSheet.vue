<script setup lang="ts">
import { ref } from 'vue'
import { resolveConflict, vault } from '../platform/vaultSync'
import { confirmAction, messageOf, notify } from '../platform/utils'
import ModalSheet from './ModalSheet.vue'

const busy = ref(false)
async function choose(keep: 'cloud' | 'mine') {
  const ok = keep === 'cloud'
    ? await confirmAction('保留云端的版本', '这台设备上还没同步的改动会被云端的版本替换，无法恢复。确定吗？', '保留云端的')
    : await confirmAction('保留这台设备的版本', '云端上别的设备的新改动会被这台设备的版本覆盖，无法恢复。确定吗？', '保留这台的')
  if (!ok || busy.value) return
  busy.value = true
  try { await resolveConflict(keep) } catch (e) { notify(messageOf(e)) } finally { busy.value = false }
}
</script>
<template>
  <ModalSheet title="两边都有新的改动" @close="() => undefined">
    <view class="notice warning">云端和这台设备各自有新的改动。衣序<b>不会自动合并</b>，也不会悄悄覆盖任何一边，请选一份保留。</view>
    <text class="small muted line">云端版本：第 {{ vault.conflict?.remoteVersion }} 版（来自你的另一台设备）。</text>
    <text class="small muted line">想保险一点，可以先到「我的」里的“加密备份 / 恢复”导出一份这台设备的数据，再回来选择。</text>
    <view class="choices">
      <button class="secondary" :disabled="busy" @click="choose('cloud')"><text class="choice-title">保留云端的</text><text class="small muted">这台设备没同步的改动会丢失</text></button>
      <button class="secondary" :disabled="busy" @click="choose('mine')"><text class="choice-title">保留这台设备的</text><text class="small muted">云端上别处的新改动会被覆盖</text></button>
    </view>
  </ModalSheet>
</template>
<style scoped>
.line { display: block; margin: 8px 0; line-height: 1.7; }
.choices { display: grid; gap: 10px; margin-top: 16px; }
.choices button { display: flex; flex-direction: column; align-items: flex-start; gap: 2px; padding: 14px 18px; height: auto; border-radius: 8px; }
.choice-title { font-weight: 600; } .choices .small { font-weight: 400; }
</style>
