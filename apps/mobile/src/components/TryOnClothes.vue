<script setup lang="ts">
import { computed, onBeforeUnmount, ref, toRef, toRefs, watch } from 'vue'
import { CATEGORIES, TRY_ON_CATEGORIES, type Garment } from '../domain/schema'
import { gaveWay, pickForFitting } from '../domain/fitting'
import { inWords } from '../domain/words'
import { offerUndo } from '../platform/undo'
import { builtIn, usePicking } from '../stores/fitting'
import { fittingView } from '../stores/views'
import AppIcon from './AppIcon.vue'
import CutoutSheet from './CutoutSheet.vue'
import GarmentImage from './GarmentImage.vue'
import TryOnPiece from './TryOnPiece.vue'

/** The clothes to try on: one's own or the built-in ones, by kind, and below them the ones that are picked. */
const props = defineProps<{ pairs: boolean, busy: boolean }>()
// What is picked and which list is open outlive the page (stores/views).
const { picked, kind } = toRefs(fittingView)
const { mine, garments, chosen, chosenIds } = usePicking(toRef(props, 'pairs'))
const source = computed({ get: () => fittingView.source || 'mine', set: (value: 'mine' | 'catalog') => { fittingView.source = value } })
const PART = 10
const limit = ref(PART)
const offered = computed(() => source.value === 'mine' ? mine.value : builtIn)
const listed = computed(() => offered.value.filter(g => kind.value === 'all' || g.category === kind.value))
watch([source, kind], () => { limit.value = PART })
function choose(value: 'mine' | 'catalog') { source.value = value; kind.value = 'all' }
/** What cannot be tried on together with the new pick is said: it may be in the other list, or further down than the screen reaches. */
let withdraw = () => {}
function pick(garment: Garment) {
  const before = chosenIds.value, after = pickForFitting(before, garment, garments.value, props.pairs)
  withdraw(); picked.value = after
  const gone = after.includes(garment.id) ? gaveWay(before, after, garments.value) : []
  if (gone.length) withdraw = offerUndo(`已换下${inWords(gone)}`, () => { picked.value = before })
}
watch(() => props.busy, (busy) => { if (busy) withdraw() }) // What is being sent stays as it is.
onBeforeUnmount(() => withdraw())
/** The garment whose cut-out is being put right. */
const adjusting = ref('')
</script>

<template>
  <view class="pick-tools"><view class="chips sources" role="group" aria-label="从哪里选"><button class="chip reach" :class="{ selected: source === 'mine' }" :aria-pressed="source === 'mine'" @click="choose('mine')">我的衣服</button><button class="chip reach" :class="{ selected: source === 'catalog' }" :aria-pressed="source === 'catalog'" @click="choose('catalog')">内置款式</button></view>
    <view v-if="offered.length > PART" class="chips plain kinds" role="group" aria-label="类别"><button class="chip" :class="{ selected: kind === 'all' }" :aria-pressed="kind === 'all'" @click="kind = 'all'">全部</button><button v-for="k in TRY_ON_CATEGORIES" :key="k" class="chip" :class="{ selected: kind === k }" :aria-pressed="kind === k" @click="kind = k">{{ CATEGORIES.find(c => c.id === k)?.label }}</button></view></view>
  <view v-if="offered.length" class="fitting-garments">
    <button v-for="g in listed.slice(0, limit)" :key="g.id" class="fitting-item" :class="{ selected: chosenIds.includes(g.id) }" :aria-pressed="chosenIds.includes(g.id)" :disabled="busy" @click="pick(g)"><view class="fitting-thumb daylight"><GarmentImage :garment="g" fill small /><view v-if="chosenIds.includes(g.id)" class="fitting-mark"><AppIcon name="check" :size="14" tone="white" /></view></view><text class="fitting-name">{{ g.name }}</text></button>
    <button v-if="listed.length > limit" class="fitting-item more-garments" @click="limit = listed.length"><view class="fitting-thumb daylight"><text>还有 {{ listed.length - limit }} 件</text></view></button>
  </view>
  <text v-else class="panel-copy">衣橱里还没有上装、下装或连衣裙，可以先用内置款式。</text>
  <view v-if="chosen.length" class="picked"><TryOnPiece v-for="g in chosen" :key="g.id" :garment="g" :disabled="busy" @adjust="adjusting = g.id" /></view>
  <CutoutSheet v-if="adjusting" :garment-id="adjusting" @close="adjusting = ''" />
</template>

<style scoped>
.pick-tools { display: flex; align-items: center; flex-wrap: wrap; gap: 4px 16px; margin-bottom: 12px; } .kinds { flex-wrap: nowrap; }
.fitting-garments { display: grid; grid-template-columns: repeat(auto-fill, minmax(104px, 1fr)); gap: 16px 12px; }
.fitting-item { min-width: 0; text-align: left; }
.fitting-thumb { position: relative; aspect-ratio: 3 / 4; background: var(--tile); border-radius: 8px; overflow: hidden; transition: transform .15s; } .fitting-item:active .fitting-thumb { transform: scale(.96); }
.fitting-item.selected .fitting-thumb::after { content: ''; position: absolute; inset: 0; border: 2px solid var(--ink); border-radius: 8px; }
.fitting-mark { position: absolute; right: 6px; top: 6px; z-index: 1; width: 20px; height: 20px; display: flex; align-items: center; justify-content: center; border-radius: 50%; background: var(--ink); }
.fitting-name { display: block; margin-top: 6px; font-size: 13px; line-height: 1.4; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.more-garments .fitting-thumb { display: flex; align-items: center; justify-content: center; color: var(--muted); font-size: 13px; }
.picked { display: grid; grid-template-columns: repeat(auto-fit, minmax(270px, 1fr)); gap: 12px 24px; margin-top: 20px; padding-top: 16px; border-top: 1px solid var(--line); }
@media (max-width: 760px) {
  .sources .chip { min-height: 32px; } .pick-tools { row-gap: 6px; }
  .fitting-garments { display: flex; gap: 8px; margin: 0 calc(-1 * var(--edge)); padding: 0 var(--edge); overflow-x: auto; scrollbar-width: none; } .fitting-garments::-webkit-scrollbar { display: none; }
  .fitting-item { flex: 0 0 92px; } .fitting-name { margin-top: 4px; font-size: calc(12px * var(--bar-text)); }
  .picked { margin-top: 14px; padding-top: 12px; }
}
</style>
