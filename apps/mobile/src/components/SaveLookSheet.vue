<script setup lang="ts">
import { computed, ref } from 'vue'
import { OCCASIONS, type Outfit } from '../domain/schema'
import { wardrobe } from '../stores/wardrobe'
import ModalSheet from './ModalSheet.vue'
import OutfitBoard from './OutfitBoard.vue'

/** What a look is called and where it is worn, asked when it is saved and not before. `problems` keep it from being worn, not from being saved. */
const props = withDefaults(defineProps<{ garmentIds: string[], name?: string, occasion?: Outfit['occasion'] | '', editing?: boolean, problems?: string[], busy?: boolean }>(), { name: '', occasion: '', editing: false, problems: () => [], busy: false })
const emit = defineEmits<{ close: [], save: [name: string, occasion: Outfit['occasion'], next: 'stay' | 'plan' | 'copy'] }>()
const name = ref(props.name), occasion = ref<Outfit['occasion']>(props.occasion || wardrobe.ui.data.settings.occasion)
const fallback = computed(() => `${occasion.value}的搭配`)
const save = (next: 'stay' | 'plan' | 'copy') => emit('save', name.value.trim() || fallback.value, occasion.value, next)
</script>
<template>
  <ModalSheet title="保存搭配" @close="emit('close')">
    <view class="look"><OutfitBoard :garment-ids="garmentIds" compact /></view>
    <view v-if="problems.length" class="notice warning"><text v-for="p in problems" :key="p" class="problem">{{ p }}</text></view>
    <view class="field"><text class="field-label">名称</text><input v-model="name" class="field-input" maxlength="80" :placeholder="fallback" aria-label="搭配名称" @confirm="save('stay')" /></view>
    <view class="field"><text class="field-label">场合</text><view class="chips"><button v-for="o in OCCASIONS" :key="o" class="chip" :class="{ selected: occasion === o }" :aria-pressed="occasion === o" @click="occasion = o">{{ o }}</button></view></view>
    <button v-if="editing" class="text-button small copy" :disabled="busy" @click="save('copy')">另存为新搭配</button>
    <template #footer><button class="secondary" :disabled="busy" @click="save('plan')">保存并安排</button><button class="primary" :disabled="busy" @click="save('stay')">{{ busy ? '保存中…' : editing ? '保存修改' : '保存' }}</button></template>
  </ModalSheet>
</template>
<style scoped>
.look { width: 240px; max-width: 70%; margin: 0 auto 16px; }
.problem { display: block; } .copy { margin: -4px 0 0 -8px; }
</style>
