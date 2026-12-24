<script setup lang="ts">
import { ref } from 'vue'
import { resolveConflict, vault } from '../platform/vaultSync'
import { confirmAction, messageOf, notify } from '../platform/utils'
import ModalSheet from './ModalSheet.vue'

const busy = ref(false)
async function choose(keep: 'cloud' | 'mine') {
  const ok = keep === 'cloud'
    ? await confirmAction('保留云端的版本', '这台设备上还没同步的改动会丢失，不能恢复。', '保留云端的')
    : await confirmAction('保留这台设备的版本', '云端上别处的新改动会被覆盖，不能恢复。', '保留这台的')
  if (!ok || busy.value) return
  busy.value = true
  try { await resolveConflict(keep) } catch (e) { notify(messageOf(e)) } finally { busy.value = false }
}
</script>
<template>
  <ModalSheet title="两边都有新的改动" locked>
    <text class="panel-copy">云端和这台设备都改过，不能自动合并，请选一份保留。</text>
        <view class="choices">
      <button class="secondary" :disabled="busy" @click="choose('cloud')"><text class="choice-title">保留云端的（第 {{ vault.conflict?.remoteVersion }} 版）</text><text class="small muted">这台设备没同步的改动会丢失</text></button>
      <button class="secondary" :disabled="busy" @click="choose('mine')"><text class="choice-title">保留这台设备的</text><text class="small muted">云端上别处的新改动会被覆盖</text></button>
    </view>
  </ModalSheet>
</template>
<style scoped>
.choices { display: grid; gap: 10px; margin-bottom: 8px; }
.choices button { display: flex; flex-direction: column; align-items: flex-start; gap: 2px; padding: 12px 16px; height: auto; }
.choice-title { font-weight: 600; } .choices .small { font-weight: 400; }
</style>
