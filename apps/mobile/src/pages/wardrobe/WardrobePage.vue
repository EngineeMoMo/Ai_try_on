<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, toRefs, watch } from 'vue'
import { wardrobe } from '../../stores/wardrobe'
import { WARDROBE_PART, wardrobeView } from '../../stores/views'
import { adding, addPhotos } from '../../stores/adding'
import { CATEGORIES, type Garment } from '../../domain/schema'
import { collectTags, hasAllTags, tagKey } from '../../domain/tags'
import { holdBack } from '../../platform/back'
import { toListStart } from '../../platform/motion'
import { notify, messageOf } from '../../platform/utils'
import { offerUndo } from '../../platform/undo'
import AddMenu from '../../components/AddMenu.vue'
import AppIcon from '../../components/AppIcon.vue'
import BatchEditSheet from '../../components/BatchEditSheet.vue'
import GarmentCard from '../../components/GarmentCard.vue'
import ModalSheet from '../../components/ModalSheet.vue'
import PageBar from '../../components/PageBar.vue'
import ShowMore from '../../components/ShowMore.vue'
import TagManageSheet from '../../components/TagManageSheet.vue'
import WardrobeStats from '../../components/WardrobeStats.vue'
const emit = defineEmits<{ open: [id: string, list: string[]], added: [id: string], compose: [ids: string[]], studio: [ids: string[]], navigate: [tab: string] }>()
// Which list, the words searched for, the filters and how far the list had grown outlive the page: the tab brings one back to them.
const { collection, showStats, query, category, state, tagFilter, limit } = toRefs(wardrobeView)
// A link elsewhere in the app can change the list (“想买”); nothing chosen in the other one goes along.
watch(collection, () => { stopSelecting() })

/* ---- finding ---- */
const filterOpen = ref(false), tagsOpen = ref(false)
const STATES = [{ id: 'ready', label: '可穿' }, { id: 'laundry', label: '洗护中' }, { id: 'stored', label: '已收起' }] as const
const own = computed(() => wardrobe.ui.data.garments.filter((g) => g.collection === collection.value))
const tagStats = computed(() => collectTags(own.value))
// A chosen tag that no longer exists (its last garment was edited) stops filtering by itself.
const activeTags = computed(() => tagFilter.value.filter((t) => tagStats.value.some((s) => tagKey(s.tag) === tagKey(t))))
const isOn = (tag: string) => activeTags.value.some((t) => tagKey(t) === tagKey(tag))
function toggleTag(tag: string) { tagFilter.value = isOn(tag) ? activeTags.value.filter((t) => tagKey(t) !== tagKey(tag)) : [...activeTags.value, tag]; selection.value = [] }
const visible = computed(() => own.value.filter((g) => (category.value === 'all' || g.category === category.value) && (!state.value || g.availability === state.value) && hasAllTags(g, activeTags.value) && [g.name, g.brand, g.color, g.location, ...g.tags].join(' ').toLowerCase().includes(query.value.trim().toLowerCase())))
const filters = computed(() => activeTags.value.length + (state.value ? 1 : 0))
const filtering = computed(() => !!query.value.trim() || category.value !== 'all' || !!filters.value)
const counts = computed(() => ({ owned: wardrobe.ui.data.garments.filter((g) => g.collection === 'owned').length, wishlist: wardrobe.ui.data.garments.filter((g) => g.collection === 'wishlist').length }))
function clearFilters() { state.value = ''; tagFilter.value = [] }
function clearAll() { clearFilters(); query.value = ''; category.value = 'all' }
function show(value: Garment['collection']) { collection.value = value; showStats.value = false; clearFilters(); stopSelecting() }
// A few hundred cards with photos at once keep a phone busy for seconds, so the page starts with one part and grows while scrolling.
const PART = WARDROBE_PART
const shown = computed(() => visible.value.slice(0, limit.value))
watch([collection, category, state, query, tagFilter], async () => { limit.value = PART; await nextTick(); toListStart('.finder') })

/* ---- choosing several: the button, or a finger that stays on a card ---- */
const selection = ref<string[]>([]), selecting = ref(false), batchOpen = ref(false)
function select(id = '') { selecting.value = true; selection.value = id ? [id] : [] }
function stopSelecting() { selecting.value = false; selection.value = []; batchOpen.value = false }
let release = () => {}
watch(selecting, (on) => { release(); release = on ? holdBack(stopSelecting) : () => {} })
onBeforeUnmount(() => release())
const all = computed(() => !!visible.value.length && selection.value.length === visible.value.length)
function open(id: string) {
  if (!selecting.value) { emit('open', id, visible.value.map((g) => g.id)); return }
  selection.value = selection.value.includes(id) ? selection.value.filter((x) => x !== id) : [...selection.value, id]
}
function removeSelected() {
  let result = { deleted: 0, kept: 0 }
  try {
    const restore = wardrobe.undoable(() => { result = wardrobe.deleteGarments(selection.value) })
    if (!result.deleted) { notify('这些衣服在搭配或穿着记录里，不能删除，可以收起来'); return }
    offerUndo(`已删除 ${result.deleted} 件${result.kept ? `，${result.kept} 件在搭配或记录里，没有删` : ''}`, restore)
    if (result.kept) selection.value = selection.value.filter((id) => wardrobe.ui.data.garments.some((g) => g.id === id)); else stopSelecting()
  } catch (e) { notify(messageOf(e)) }
}
async function start(camera: boolean) { const id = await addPhotos(collection.value, camera); if (id) emit('added', id) }
</script>
<template>
  <PageBar v-if="selecting" :title="`已选 ${selection.length} 件`"><template #actions><button class="text-button" @click="selection = all ? [] : visible.map((g) => g.id)">{{ all ? '全不选' : '全选' }}</button><button class="text-button" @click="stopSelecting">取消</button></template></PageBar>
  <PageBar v-else title="衣橱" quiet>
    <view class="search-field"><AppIcon name="search" :size="20" tone="faint" /><input v-model="query" :placeholder="`搜索 ${counts[collection]} 件衣服`" aria-label="搜索衣橱" /><button v-if="query" class="search-clear reach" aria-label="清空搜索" @click="query = ''"><AppIcon name="close" :size="18" tone="faint" /></button></view>
    <template #actions><AddMenu wide :collection="collection" @added="emit('added', $event)" /></template>
  </PageBar>
  <view v-if="!selecting" class="tabs"><button class="tab" :class="{ active: !showStats && collection === 'owned' }" :aria-pressed="!showStats && collection === 'owned'" @click="show('owned')">已有<text class="count">{{ counts.owned }}</text></button><button class="tab" :class="{ active: !showStats && collection === 'wishlist' }" :aria-pressed="!showStats && collection === 'wishlist'" @click="show('wishlist')">想买<text class="count">{{ counts.wishlist }}</text></button><button class="tab" :class="{ active: showStats }" :aria-pressed="showStats" @click="showStats = true">统计</button></view>
  <WardrobeStats v-if="showStats" @open="(id, list) => emit('open', id, list)" />
  <template v-else>
    <view v-if="counts[collection]" class="finder" :class="{ selecting }">
      <view class="chips plain one-line kinds" role="group" aria-label="类别"><button class="chip" :class="{ selected: category === 'all' }" :aria-pressed="category === 'all'" @click="category = 'all'">全部</button><button v-for="cat in CATEGORIES" :key="cat.id" class="chip" :class="{ selected: category === cat.id }" :aria-pressed="category === cat.id" @click="category = cat.id">{{ cat.label }}</button></view>
      <button class="finder-button reach" :aria-label="filters ? `筛选，已选 ${filters} 项` : '筛选'" @click="filterOpen = true"><AppIcon name="filter" :size="18" /><text>筛选</text><text v-if="filters" class="finder-count">{{ filters }}</text></button>
      <button v-if="!selecting" class="finder-button reach" @click="select()">选择</button>
    </view>
    <view v-if="filters" class="chips active-filters" role="group" aria-label="正在筛选"><button v-if="state" class="chip" :aria-label="`去掉“${STATES.find((s) => s.id === state)!.label}”`" @click="state = ''">{{ STATES.find((s) => s.id === state)!.label }}<AppIcon name="close" :size="14" tone="muted" /></button><button v-for="t in activeTags" :key="t" class="chip" :aria-label="`去掉“${t}”`" @click="toggleTag(t)">{{ t }}<AppIcon name="close" :size="14" tone="muted" /></button></view>
    <view v-if="visible.length" class="garment-grid"><GarmentCard v-for="g in shown" :key="g.id" :garment="g" :selected="selection.includes(g.id)" :selectable="selecting" @open="open(g.id)" @hold="select(g.id)" @favorite="wardrobe.favorite(g.id)" /></view>
    <ShowMore v-if="visible.length > shown.length" :key="shown.length" :rest="visible.length - shown.length" @more="limit += PART" />
    <view v-if="!visible.length && filtering" class="empty"><view class="empty-icon"><AppIcon name="search" :size="44" tone="faint" /></view><text class="empty-title">没有找到</text><text class="empty-copy">换个词，或者少选几个条件。</text><button class="secondary" @click="clearAll">清除条件</button></view>
    <view v-else-if="!visible.length && collection === 'wishlist'" class="empty"><view class="empty-icon"><AppIcon name="bag" :size="44" tone="faint" /></view><text class="empty-title">还没有想买的衣服</text><text class="empty-copy">在商店看中的，把链接粘贴进来，先搭搭看再买。</text><view class="actions"><button class="primary" @click="adding.sheet = 'link'">粘贴商品链接</button><button class="secondary" @click="emit('navigate', 'browse')">挑衣服</button></view></view>
    <view v-else-if="!visible.length" class="empty"><view class="empty-icon"><AppIcon name="hanger" :size="48" tone="faint" /></view><text class="empty-title">衣橱还是空的</text><text class="empty-copy">先放几件常穿的，类别和颜色可以以后再补。</text><view class="actions"><button class="primary" :disabled="adding.busy" @click="start(false)">从相册选</button><button class="secondary" :disabled="adding.busy" @click="start(true)">拍照</button><button v-if="!wardrobe.ui.demo" class="text-button" @click="wardrobe.beginDemo()">看看示例</button></view></view>
    <text v-if="visible.length && visible.length === shown.length && !wardrobe.ui.demo" class="stored-here">衣服和照片只存在这台设备上，记得定期备份</text>
  </template>
  <view v-if="selecting" class="select-bar raised" role="group" aria-label="对选中的衣服">
    <button class="select-tool" :disabled="!selection.length" @click="emit('studio', selection)"><AppIcon name="shirt" :size="22" :tone="selection.length ? 'ink' : 'faint'" /><text>去搭配</text></button>
    <button class="select-tool" :disabled="!selection.length" @click="emit('compose', selection)"><AppIcon name="plus" :size="22" :tone="selection.length ? 'ink' : 'faint'" /><text>存为搭配</text></button>
    <button class="select-tool" :disabled="!selection.length" @click="batchOpen = true"><AppIcon name="edit" :size="22" :tone="selection.length ? 'ink' : 'faint'" /><text>批量修改</text></button>
    <button class="select-tool" :disabled="!selection.length" @click="removeSelected"><AppIcon name="delete" :size="22" :tone="selection.length ? 'ink' : 'faint'" /><text>删除</text></button>
  </view>

  <ModalSheet v-if="filterOpen" title="筛选" @close="filterOpen = false">
    <view class="field"><text class="field-label">状态</text><view class="chips"><button v-for="s in STATES" :key="s.id" class="chip" :class="{ selected: state === s.id }" :aria-pressed="state === s.id" @click="state = state === s.id ? '' : s.id">{{ s.label }}</button></view></view>
    <view v-if="tagStats.length" class="field"><view class="tag-head"><text class="field-label">标签</text><button class="section-more" @click="tagsOpen = true">管理标签<AppIcon name="right" :size="16" tone="muted" /></button></view><view class="chips tag-chips" role="group" aria-label="按标签筛选"><button v-for="t in tagStats" :key="t.tag" class="chip" :class="{ selected: isOn(t.tag) }" :aria-pressed="isOn(t.tag)" @click="toggleTag(t.tag)">{{ t.tag }} {{ t.count }}</button></view></view>
    <template #footer><button class="secondary" :disabled="!filters" @click="clearFilters">重置</button><button class="primary" @click="filterOpen = false">看 {{ visible.length }} 件</button></template>
  </ModalSheet>
  <TagManageSheet v-if="tagsOpen" @close="tagsOpen = false" />
  <BatchEditSheet v-if="batchOpen" :ids="selection" @close="batchOpen = false" @done="stopSelecting" />
</template>
<style scoped>
.search-field { max-width: 420px; }
.finder { position: sticky; top: calc(var(--bar) + var(--pinned)); z-index: 10; display: flex; align-items: center; min-height: 48px; margin: 0 0 12px; background: var(--white); }
.kinds { flex: 1; min-width: 0; flex-wrap: nowrap; overflow-x: auto; scrollbar-width: none; } .kinds::-webkit-scrollbar { display: none; } .kinds .chip:first-child { margin-left: 0; padding-left: 0; }
.finder-button { display: inline-flex; align-items: center; gap: 4px; height: 40px; flex-shrink: 0; padding: 0 0 0 14px; font-size: calc(14px * var(--bar-text)); white-space: nowrap; }
.finder-button:hover { color: var(--muted); } .finder-button:active { opacity: .6; }
.finder-count { min-width: 16px; padding: 0 4px; border-radius: 8px; background: var(--ink); color: var(--white); font-size: calc(11px * var(--bar-text)); line-height: calc(16px * var(--bar-text)); text-align: center; }
.active-filters { margin: -4px 0 14px; } .active-filters .chip { min-height: 30px; padding: 0 8px 0 10px; font-size: 13px; }
.stored-here { display: block; margin-top: 40px; text-align: center; font-size: 12px; color: var(--muted); }
.tag-head { display: flex; justify-content: space-between; align-items: center; } .tag-head .field-label { margin: 0; }
.select-bar { position: fixed; left: 50%; bottom: 24px; z-index: 40; display: flex; gap: 4px; padding: 6px; transform: translateX(-50%); background: var(--white); border-radius: 12px; box-shadow: var(--shadow); }
.select-tool { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 2px; min-width: 84px; height: 54px; border-radius: 8px; font-size: calc(12px * var(--bar-text)); line-height: 1.3; }
.select-tool:hover { background: var(--tile); } .select-tool:active { opacity: .6; } .select-tool[disabled][disabled]:not([type]) { opacity: 1; color: var(--hint); }
@media (max-width: 760px) {
  .finder { margin: 0 -16px 6px; padding: 0 16px 0 0; min-height: 44px; top: calc(var(--bar) + var(--pinned) + env(safe-area-inset-top)); }
  .kinds { margin: 0; padding: 0 0 0 16px; } .kinds .chip:first-child { margin-left: -9px; padding-left: 9px; }
  .finder-button { height: 40px; padding-left: 10px; font-size: calc(13px * var(--bar-text)); }
  .active-filters { margin: 0 0 10px; }
  .stored-here { margin-top: 28px; }
  .select-bar { left: 0; right: 0; bottom: 0; transform: none; gap: 0; padding: 0 0 env(safe-area-inset-bottom); border-radius: 0; box-shadow: 0 -1px 0 var(--line); } .select-tool { flex: 1; min-width: 0; }
}
</style>
