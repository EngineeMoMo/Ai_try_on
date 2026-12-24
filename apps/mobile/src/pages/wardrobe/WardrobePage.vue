<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { wardrobe } from '../../stores/wardrobe'
import { CATEGORIES, type Garment } from '../../domain/schema'
import { chooseImages } from '../../platform/media'
import { notify, messageOf } from '../../platform/utils'
import AppIcon from '../../components/AppIcon.vue'
import GarmentCard from '../../components/GarmentCard.vue'
import RailStrips from '../../components/RailStrips.vue'
import ShowMore from '../../components/ShowMore.vue'
import WardrobeStats from '../../components/WardrobeStats.vue'
import BatchEditSheet from '../../components/BatchEditSheet.vue'
import CsvImportSheet from '../../components/CsvImportSheet.vue'
import TagManageSheet from '../../components/TagManageSheet.vue'
import { collectTags, hasAllTags, tagKey } from '../../domain/tags'
import { confirmAction } from '../../platform/utils'
const props = withDefaults(defineProps<{ initialCollection?: 'owned'|'wishlist' }>(), { initialCollection: 'owned' })
const emit = defineEmits<{ edit:[id:string], compose:[ids:string[]], studio:[ids:string[]], navigate:[tab:string] }>()
const collection = ref<Garment['collection']>(props.initialCollection)
const showStats = ref(false)
watch(()=>props.initialCollection, (value)=> { collection.value=value; showStats.value=false; tagFilter.value=[] })
const query = ref(''), category = ref('all'), readyOnly = ref(false), selection = ref<string[]>([]), selecting = ref(false), busy = ref(false)
const tagFilter = ref<string[]>([]), showAllTags = ref(false), importOpen = ref(false), tagsOpen = ref(false)
const TAG_LIMIT = 12
const tagStats = computed(() => collectTags(wardrobe.ui.data.garments.filter((g) => g.collection === collection.value)))
// A chosen tag that no longer exists (its last garment was edited) stops filtering by itself.
const activeTags = computed(() => tagFilter.value.filter((t) => tagStats.value.some((s) => tagKey(s.tag) === tagKey(t))))
const shownTags = computed(() => showAllTags.value ? tagStats.value : tagStats.value.filter((s, i) => i < TAG_LIMIT || activeTags.value.some((t) => tagKey(t) === tagKey(s.tag))))
function toggleTag(tag: string) { tagFilter.value = activeTags.value.some((t) => tagKey(t) === tagKey(tag)) ? activeTags.value.filter((t) => tagKey(t) !== tagKey(tag)) : [...activeTags.value, tag]; selection.value = [] }
const visible = computed(()=>wardrobe.ui.data.garments.filter((g)=>g.collection===collection.value && (category.value==='all'||g.category===category.value) && (!readyOnly.value||g.availability==='ready') && hasAllTags(g, activeTags.value) && [g.name,g.brand,g.color,g.location,...g.tags].join(' ').toLowerCase().includes(query.value.trim().toLowerCase())))
const filtering = computed(()=>!!query.value.trim()||category.value!=='all'||readyOnly.value||!!activeTags.value.length)
const counts = computed(()=>({owned:wardrobe.ui.data.garments.filter(g=>g.collection==='owned').length,wishlist:wardrobe.ui.data.garments.filter(g=>g.collection==='wishlist').length}))
function show(value:Garment['collection']){collection.value=value;selection.value=[];showStats.value=false;tagFilter.value=[]}
// A few hundred cards with photos at once keep a phone busy for seconds, so the page starts with one part and grows while scrolling.
const PART = 24 // Whole rows with two, three or four columns.
const limit = ref(PART)
const shown = computed(() => visible.value.slice(0, limit.value))
watch([collection, category, readyOnly, query, tagFilter], () => { limit.value = PART })
async function add(camera = false) {
  if(busy.value)return
  const selectedCollection=collection.value
  try { wardrobe.assertReal(); busy.value=true; const assets=await chooseImages('garment',camera); if(!assets.length)return; const ids=await wardrobe.importGarments(assets,selectedCollection); notify(`已保存${ids.length}件，接着完善分类`); if(ids[0])emit('edit',ids[0]) } catch(error){notify(messageOf(error))} finally{busy.value=false}
}
function open(id:string){ if(!selecting.value){emit('edit',id);return} selection.value=selection.value.includes(id)?selection.value.filter(x=>x!==id):[...selection.value,id] }
function toggleSelection(){selecting.value=!selecting.value;selection.value=[]}
const batchOpen=ref(false)
function batchDone(){batchOpen.value=false;selection.value=[];selecting.value=false}
async function removeSelected(){
  if(!selection.value.length)return
  if(!(await confirmAction(`删除${selection.value.length}件衣物`,'有搭配或穿着记录的衣物不会被删除，会保留并提示，可以改为“收起”。照片稍后可在「我的→存储与清理」中清理。','删除')))return
  try{const result=wardrobe.deleteGarments(selection.value);notify(`已删除${result.deleted}件${result.kept?`，${result.kept}件因有搭配或穿着记录被保留`:''}`);selection.value=result.kept?selection.value.filter(id=>wardrobe.ui.data.garments.some(g=>g.id===id)):[];if(!selection.value.length)selecting.value=false}catch(e){notify(messageOf(e))}
}
</script>
<template>
  <view v-if="counts[collection]" class="wardrobe-rail"><RailStrips :garments="showStats?wardrobe.ui.data.garments.filter(g=>g.collection==='owned'):visible" :picked="selection" :label="`衣杆上挂着 ${visible.length} 件衣服，按类别和深浅排开`" /></view>
  <view class="page-heading"><view><text class="title">我的衣橱</text><text class="subtitle">看得见，才会记得穿。</text></view><view class="actions heading-actions"><button class="text-button" :disabled="busy||wardrobe.ui.demo" @click="importOpen=true">导入表格</button><button class="secondary camera-button" :disabled="busy" @click="add(true)"><AppIcon name="camera" :size="18" />拍照</button><button class="primary" :disabled="busy" @click="add()"><AppIcon name="plus" :size="18" />{{busy?'保存中…':'添加衣物'}}</button></view></view>
  <view class="tabs"><button class="tab" :class="{active:!showStats&&collection==='owned'}" :aria-pressed="!showStats&&collection==='owned'" @click="show('owned')">已有衣服 <text class="count">{{counts.owned}}</text></button><button class="tab" :class="{active:!showStats&&collection==='wishlist'}" :aria-pressed="!showStats&&collection==='wishlist'" @click="show('wishlist')">想买清单 <text class="count">{{counts.wishlist}}</text></button><button class="tab" :class="{active:showStats}" :aria-pressed="showStats" @click="showStats=true;selection=[];selecting=false">衣橱统计</button></view>
  <WardrobeStats v-if="showStats" @edit="emit('edit',$event)" />
  <template v-else>
  <view v-if="collection==='wishlist'&&counts.wishlist" class="notice wish-note"><text>想买的先放在这里，穿上搭一搭再决定。它们不会混进每日推荐，买下后再放进衣橱。</text><button class="text-button" @click="emit('navigate','browse')">去挑衣服</button></view>
  <template v-if="counts[collection]">
  <view class="toolbar"><view class="search-field"><AppIcon name="search" :size="19" tone="muted" /><input v-model="query" placeholder="找衣服、品牌、颜色或收纳位置" aria-label="搜索衣橱" /></view><button class="chip" :class="{selected:readyOnly}" :aria-pressed="readyOnly" @click="readyOnly=!readyOnly">只看可穿</button></view>
  <view class="chips one-line"><button class="chip" :class="{selected:category==='all'}" :aria-pressed="category==='all'" @click="category='all'">全部</button><button v-for="cat in CATEGORIES" :key="cat.id" class="chip" :class="{selected:category===cat.id}" :aria-pressed="category===cat.id" @click="category=cat.id">{{cat.label}}</button></view>
  <view v-if="tagStats.length" class="chips tag-chips" role="group" aria-label="按标签筛选"><button v-for="t in shownTags" :key="t.tag" class="chip" :class="{selected:activeTags.some(a=>tagKey(a)===tagKey(t.tag))}" :aria-pressed="activeTags.some(a=>tagKey(a)===tagKey(t.tag))" @click="toggleTag(t.tag)">#{{t.tag}} {{t.count}}</button><button v-if="tagStats.length>TAG_LIMIT" class="text-button small" @click="showAllTags=!showAllTags">{{showAllTags?'收起':`更多（${tagStats.length-TAG_LIMIT}）`}}</button><button v-if="activeTags.length" class="text-button small" @click="tagFilter=[];selection=[]">清除标签筛选</button><button class="text-button small" @click="tagsOpen=true">管理标签</button></view>
  <view class="section-heading list-heading"><text class="muted">{{visible.length}} 件{{collection==='owned'?'衣物':'想买的'}}{{wardrobe.ui.demo?'（示例插画）':''}}</text><button class="text-button" @click="toggleSelection">{{selecting?'取消选择':'多选 / 批量'}}</button></view>
  </template>
  <view v-if="selecting" class="select-tools"><button class="text-button small" @click="selection=visible.map(g=>g.id)">全选当前{{visible.length}}件</button><button class="text-button small" :disabled="!selection.length" @click="selection=[]">清除选择</button></view>
  <view v-if="visible.length" class="garment-grid"><GarmentCard v-for="g in shown" :key="g.id" :garment="g" :selected="selection.includes(g.id)" :selectable="selecting" @open="open(g.id)" @favorite="wardrobe.favorite(g.id)" /></view>
  <ShowMore v-if="visible.length>shown.length" :key="shown.length" :rest="visible.length-shown.length" @more="limit+=PART" />
  <view v-if="!visible.length&&filtering" class="empty"><text class="empty-title">没有找到这些衣服</text><text class="empty-copy">试试其他关键词、分类或标签。</text></view>
  <view v-else-if="!visible.length&&collection==='wishlist'" class="empty"><view class="empty-icon"><AppIcon name="tag" :size="40" tone="rail" /></view><text class="empty-title">想买清单还是空的</text><text class="empty-copy">从内置款式里挑，或者把商店里的商品链接粘贴过来，先搭搭看再决定。</text><view class="actions empty-actions"><button class="primary" @click="emit('navigate','browse')">去挑衣服</button><button class="text-button" :disabled="busy" @click="add()">上传商品截图</button></view></view>
  <view v-else-if="!visible.length" class="empty"><view class="empty-icon"><AppIcon name="hanger" :size="44" tone="rail" /></view><text class="empty-title">先从常穿的那几件开始</text><text class="empty-copy">拍一张、存一件。类别和颜色稍后再补，不用一次整理完整个衣橱。</text><view class="actions empty-actions"><button class="primary" :disabled="busy" @click="add()">添加第一件衣服</button><button class="text-button" @click="emit('navigate','browse')">先试试内置款式</button><button v-if="!wardrobe.ui.demo" class="text-button" @click="wardrobe.beginDemo()">看看示例衣橱</button></view></view>
  <view v-if="selecting" class="selection-bar"><text class="selection-count">已选择 {{selection.length}} 件</text><view class="selection-actions"><button class="text-button" :disabled="!selection.length" @click="removeSelected">删除</button><button class="secondary" :disabled="!selection.length" @click="batchOpen=true">批量修改</button><button class="secondary" :disabled="!selection.length" @click="emit('studio',selection)">去搭配台</button><button class="primary" :disabled="!selection.length" @click="emit('compose',selection)">保存为搭配</button></view></view>
  <CsvImportSheet v-if="importOpen" @close="importOpen=false" />
  <TagManageSheet v-if="tagsOpen" @close="tagsOpen=false" />
  <BatchEditSheet v-if="batchOpen" :ids="selection" @close="batchOpen=false" @done="batchDone" />
  </template>
  <view class="wardrobe-foot"><AppIcon name="lock" :size="17" tone="muted" /><text>衣物照片默认保存在本机。删除应用前记得导出备份。</text></view>
</template>
<style scoped>
.wardrobe-rail { height: 104px; overflow: hidden; }
.wardrobe-rail + .page-heading { margin-top: 18px; }
.wish-note { display: flex; align-items: center; justify-content: space-between; gap: 8px 20px; }
.wish-note .text-button { flex-shrink: 0; }
.tag-chips { align-items: center; margin-top: 10px; }
.tag-chips .chip { min-height: 34px; padding: 4px 13px; font-size: 13px; }
.list-heading { align-items: center; margin: 22px 0 12px; }
.select-tools { display: flex; gap: 6px; margin: -8px 0 12px -10px; }
.empty-actions { justify-content: center; }
.selection-bar { display: flex; align-items: center; justify-content: space-between; gap: 10px 20px; position: sticky; bottom: 20px; z-index: 5; margin-top: 26px; padding: 12px 14px 12px 22px; background: var(--white); border-radius: 8px; box-shadow: 0 8px 34px #0b152938, 0 0 0 1px var(--line); }
.selection-count { font-weight: 600; }
.selection-actions { display: flex; align-items: center; gap: 8px; }
.wardrobe-foot { display: flex; align-items: center; gap: 9px; font-size: 13px; color: var(--muted); margin-top: 44px; }
@media (max-width: 760px) {
  .wardrobe-rail { height: 82px; margin: 0 calc(-1 * var(--edge)); }
  .wardrobe-rail + .page-heading { margin-top: 10px; }
  .camera-button { display: none; }
  .heading-actions { gap: 2px; } .heading-actions .text-button { padding: 7px 6px; font-size: 14px; } .heading-actions .primary { padding: 9px 16px; }
  .wish-note { flex-direction: column; align-items: flex-start; } .wish-note .text-button { margin-left: -10px; }
  .tag-chips { margin-top: 6px; }
  .selection-bar { bottom: calc(72px + env(safe-area-inset-bottom)); display: block; padding: 10px 12px 12px; }
  .selection-actions { flex-wrap: wrap; gap: 6px; margin-top: 8px; } .selection-actions button { flex: 1 0 auto; padding: 9px 8px; font-size: 14px; }
  .wardrobe-foot { align-items: flex-start; margin-top: 32px; }
}
</style>
