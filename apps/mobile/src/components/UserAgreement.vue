<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { acceptAgreement, endSession, type Agreement } from '../platform/account'
import { messageOf } from '../platform/utils'

const props = defineProps<{ agreement: Agreement, username?: string }>()
const checked = ref(false), busy = ref(false), error = ref('')

onMounted(() => {
  if (!props.username) return
  uni.pageScrollTo({ scrollTop: 0, duration: 0 })
  if (typeof document !== 'undefined') document.getElementById('account-agreement-title')?.focus({ preventScroll: true })
})

async function confirm() {
  if (!checked.value || busy.value) return
  busy.value = true; error.value = ''
  try { await acceptAgreement(props.agreement.version) }
  catch (cause) { error.value = messageOf(cause) }
  finally { busy.value = false }
}
</script>

<template>
  <view :class="{ 'agreement-page': username }">
    <view :class="{ 'panel agreement-card': username }" :role="username ? 'main' : undefined">
      <template v-if="username">
        <text class="small muted">衣序 · 已登录为 {{ username }}</text>
        <text id="account-agreement-title" class="agreement-title" role="heading" aria-level="1" tabindex="-1">衣序用户协议</text>
        <text class="agreement-copy">请先阅读以下条款，再决定是否使用账号服务。不同意可以退出，仍可使用本机衣橱。</text>
      </template>
      <text class="small muted">协议版本：{{ agreement.version }}<template v-if="agreement.accepted_at"> · 已于 {{ new Date(agreement.accepted_at).toLocaleDateString('zh-CN') }} 同意</template></text>
      <view v-for="section in agreement.sections" :key="section.title" class="agreement-section">
        <text class="section-title">{{ section.title }}</text>
        <text class="agreement-copy">{{ section.text }}</text>
      </view>
      <template v-if="username">
        <text class="small muted">确认后，服务器会为此账号记录协议版本和同意时间。</text>
        <checkbox-group @change="checked = $event.detail.value.includes('agree')">
          <label class="agreement-check"><checkbox value="agree" :checked="checked" :disabled="busy" aria-label="我已阅读并同意《衣序用户协议》" />我已阅读并同意《衣序用户协议》</label>
        </checkbox-group>
        <text v-if="error" class="notice error" role="alert">{{ error }}</text>
        <view class="agreement-actions">
          <button class="primary" :disabled="!checked || busy" @click="confirm">{{ busy ? '正在确认…' : '同意并继续' }}</button>
          <button class="secondary" :disabled="busy" @click="endSession()">不同意，退出登录</button>
        </view>
      </template>
    </view>
  </view>
</template>

<style scoped>
.agreement-page { padding: 24px 16px; min-height: 100vh; box-sizing: border-box; }
.agreement-card { max-width: 640px; margin: 0 auto; padding: 24px; }
.agreement-title { display: block; font-size: 24px; font-weight: 650; margin: 8px 0; }
.agreement-copy { display: block; line-height: 1.7; margin: 6px 0 12px; }
.agreement-section { margin: 16px 0; }
.agreement-check, .agreement-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.agreement-check { min-height: 44px; margin: 12px 0; }
</style>
