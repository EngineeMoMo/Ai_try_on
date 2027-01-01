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
        <BrandMark />
        <text class="small muted signed-in">已登录为 {{ username }}</text>
        <text id="account-agreement-title" class="title agreement-title" role="heading" aria-level="1" tabindex="-1">衣序用户协议</text>
        <text class="agreement-copy">同意后才能使用账号和云存储。不同意也可以退出登录，继续用这台设备上的衣橱。</text>
      </template>
      <text class="small muted">协议版本：{{ agreement.version }}<template v-if="agreement.accepted_at">，已于 {{ new Date(agreement.accepted_at).toLocaleDateString('zh-CN') }} 同意</template></text>
      <view v-for="section in agreement.sections" :key="section.title" class="agreement-section">
        <text class="section-title">{{ section.title }}</text>
        <text class="agreement-copy">{{ section.text }}</text>
      </view>
      <template v-if="username">
        <text class="small muted">服务器会记录协议版本和同意的时间。</text>
        <checkbox-group @change="checked = $event.detail.value.includes('agree')">
          <label class="agreement-check"><checkbox value="agree" :checked="checked" :disabled="busy" color="var(--ink)" aria-label="我已阅读并同意《衣序用户协议》" />我已阅读并同意《衣序用户协议》</label>
        </checkbox-group>
        <text v-if="error" class="notice error" role="alert">{{ error }}</text>
        <view class="agreement-actions">
          <button class="primary" :disabled="!checked || busy" @click="confirm">{{ busy ? '正在确认' : '同意并继续' }}</button>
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
.agreement-copy { display: block; line-height: 1.7; margin: 4px 0 12px; }
.agreement-section { margin: 22px 0; }
.agreement-check, .agreement-actions { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.agreement-check { flex-wrap: nowrap; min-height: 44px; margin: 14px 0; }
</style>
