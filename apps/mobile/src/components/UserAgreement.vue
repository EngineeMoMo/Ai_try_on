<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { acceptAgreement, endSession, type Agreement } from '../platform/account'
import { messageOf } from '../platform/utils'
import BrandMark from './BrandMark.vue'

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
    <view :class="{ 'agreement-card': username }" :role="username ? 'main' : undefined">
      <template v-if="username">
        <BrandMark :height="40" />
        <text class="small muted signed-in">已登录为 {{ username }}</text>
        <text id="account-agreement-title" class="title agreement-title" role="heading" aria-level="1" tabindex="-1">衣序用户协议</text>
        <text class="agreement-copy">请先阅读以下条款，再决定是否使用账号服务。不同意可以退出，仍可使用本机衣橱。</text>
      </template>
      <text class="small muted">协议版本：{{ agreement.version }}<template v-if="agreement.accepted_at">，已于 {{ new Date(agreement.accepted_at).toLocaleDateString('zh-CN') }} 同意</template></text>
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
.agreement-page { padding: 40px 20px 60px; min-height: 100vh; }
.agreement-card { max-width: 680px; margin: 0 auto; }
.signed-in { display: block; margin-top: 26px; }
.agreement-title { margin: 2px 0 6px; }
.agreement-title:focus { outline: none; }
.agreement-copy { display: block; line-height: 1.75; margin: 4px 0 12px; }
.agreement-section { margin: 22px 0; }
.agreement-check, .agreement-actions { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.agreement-check { min-height: 44px; margin: 14px 0; }
</style>
