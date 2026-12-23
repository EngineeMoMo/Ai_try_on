<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { wardrobe } from '../../stores/wardrobe'
import { CATEGORIES, type Garment } from '../../domain/schema'
import { chooseImages } from '../../platform/media'
import { notify, messageOf } from '../../platform/utils'
import AppIcon from '../../components/AppIcon.vue'
import GarmentCard from '../../components/GarmentCard.vue'
import ShowMore from '../../components/ShowMore.vue'
import WardrobeStats from '../../components/WardrobeStats.vue'
import BatchEditSheet from '../../components/BatchEditSheet.vue'
import CsvImportSheet from '../../components/CsvImportSheet.vue'
import TagManageSheet from '../../components/TagManageSheet.vue'
import { collectTags, hasAllTags, tagKey } from '../../domain/tags'
import { confirmAction } from '../../platform/utils'
const props = withDefaults(defineProps<{ initialCollection?: 'owned'|'wishlist' }>(), { initialCollection: 'owned' })
const emit = defineEmits<{ edit:[id:string], compose:[ids:string[]], studio:[ids:string[]] }>()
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
  <view class="page-heading"><view><text class="title">我的衣橱</text><text class="subtitle">看得见，才会记得穿。</text></view><view class="actions"><button class="secondary camera-button" :disabled="busy" @click="add(true)"><AppIcon name="camera" :size="18" />拍照</button><button class="primary" :disabled="busy" @click="add()"><AppIcon name="plus" :size="18" color="#fff" />{{busy?'保存中…':'添加衣物'}}</button><button class="text-button" :disabled="busy||wardrobe.ui.demo" @click="importOpen=true">导入表格</button></view></view>
  <view class="tabs"><button class="tab" :class="{active:!showStats&&collection==='owned'}" @click="collection='owned';selection=[];showStats=false;tagFilter=[]">已有衣服 <text class="count">{{wardrobe.ui.data.garments.filter(g=>g.collection==='owned').length}}</text></button><button class="tab" :class="{active:!showStats&&collection==='wishlist'}" @click="collection='wishlist';selection=[];showStats=false;tagFilter=[]">想买清单 <text class="count">{{wardrobe.ui.data.garments.filter(g=>g.collection==='wishlist').length}}</text></button><button class="tab" :class="{active:showStats}" @click="showStats=true;selection=[];selecting=false">衣橱统计</button></view>
  <WardrobeStats v-if="showStats" @edit="emit('edit',$event)" />
  <template v-else>
  <view v-if="collection==='wishlist'" class="notice">先收集商品截图，试着搭配再决定。这里的衣服不会混进每日推荐，买下后再放入已有衣橱。</view>
  <view class="toolbar"><view class="search-field"><AppIcon name="search" :size="19" /><input v-model="query" placeholder="找衣服、品牌、颜色或收纳位置" aria-label="搜索衣橱" /></view><button class="secondary" :class="{filterOn:readyOnly}" @click="readyOnly=!readyOnly"><AppIcon name="settings" :size="17" />{{readyOnly?'只看可穿':'全部状态'}}</button></view>
  <view class="chips"><button class="chip" :class="{selected:category==='all'}" @click="category='all'">全部</button><button v-for="cat in CATEGORIES" :key="cat.id" class="chip" :class="{selected:category===cat.id}" @click="category=cat.id">{{cat.label}}</button></view>
  <view v-if="tagStats.length" class="chips tag-chips" role="group" aria-label="按标签筛选"><text class="small muted tag-label">标签</text><button v-for="t in shownTags" :key="t.tag" class="chip" :class="{selected:activeTags.some(a=>tagKey(a)===tagKey(t.tag))}" :aria-pressed="activeTags.some(a=>tagKey(a)===tagKey(t.tag))" @click="toggleTag(t.tag)">#{{t.tag}} {{t.count}}</button><button v-if="tagStats.length>TAG_LIMIT" class="text-button small" @click="showAllTags=!showAllTags">{{showAllTags?'收起':`更多（${tagStats.length-TAG_LIMIT}）`}}</button><button v-if="activeTags.length" class="text-button small" @click="tagFilter=[];selection=[]">清除标签筛选</button><button class="text-button small" @click="tagsOpen=true">管理标签</button></view>
  <view class="section-heading"><text class="small muted">{{visible.length}} 件{{collection==='owned'?'衣物':'购物候选'}}{{wardrobe.ui.demo?' · 示例插画':''}}</text><button class="text-button" @click="toggleSelection">{{selecting?'取消选择':'多选 / 批量'}}</button></view>
  <view v-if="selecting" class="select-tools"><button class="text-button small" @click="selection=visible.map(g=>g.id)">全选当前{{visible.length}}件</button><button class="text-button small" :disabled="!selection.length" @click="selection=[]">清除选择</button></view>
  <view v-if="visible.length" class="garment-grid"><GarmentCard v-for="g in shown" :key="g.id" :garment="g" :selected="selection.includes(g.id)" :selectable="selecting" @open="open(g.id)" @favorite="wardrobe.favorite(g.id)" /></view>
  <ShowMore v-if="visible.length>shown.length" :key="shown.length" :rest="visible.length-shown.length" @more="limit+=PART" />
  <view v-if="!visible.length" class="empty"><view class="empty-icon"><AppIcon name="hanger" :size="35" color="#344B9B" /></view><text class="empty-title">{{query||category!=='all'||activeTags.length?'没有找到这些衣服':'先从常穿的那几件开始'}}</text><text class="empty-copy">{{query||category!=='all'||activeTags.length?'试试其他关键词、分类或标签。':'拍一张、存一件。类别和颜色稍后再补，不用一次整理完整个衣橱。'}}</text><view class="actions" style="justify-content:center"><button class="primary" @click="add()">添加第一件衣服</button><button v-if="!wardrobe.ui.demo&&!query" class="text-button" @click="wardrobe.beginDemo()">看看示例衣橱</button></view></view>
  <view v-if="selecting" class="selection-bar"><text>已选择 {{selection.length}} 件</text><view class="selection-actions"><button class="text-button" :disabled="!selection.length" @click="removeSelected">删除</button><button class="secondary" :disabled="!selection.length" @click="batchOpen=true">批量修改</button><button class="secondary" :disabled="!selection.length" @click="emit('studio',selection)">去搭配台</button><button class="primary" :disabled="!selection.length" @click="emit('compose',selection)">保存为搭配</button></view></view>
  <CsvImportSheet v-if="importOpen" @close="importOpen=false" />
  <TagManageSheet v-if="tagsOpen" @close="tagsOpen=false" />
  <BatchEditSheet v-if="batchOpen" :ids="selection" @close="batchOpen=false" @done="batchDone" />
  </template>
  <view class="wardrobe-foot"><AppIcon name="lock" :size="15" /><text>衣物照片默认保存在本机。删除应用前记得导出备份。</text></view>
</template>
<style scoped>
.count { background:#EBEFF4; color:#4F5D72; font-size:10px; padding:1px 6px; border-radius:8px; margin-left:5px; }
.filterOn { color:var(--accent); border-color:#A7B7DF; }
.selection-bar { display:flex; align-items:center; justify-content:space-between; position:sticky; bottom:24px; padding:14px 18px; background:white; border:1px solid #C3D0E8; border-radius:12px; box-shadow:0 5px 25px #17233715; margin-top:24px; font-size:13px; }
.select-tools { display:flex; gap:6px; margin:-4px 0 12px; }
.selection-actions { display:flex; align-items:center; gap:8px; }
.wardrobe-foot { display:flex; align-items:center; gap:8px; font-size:11px; color:var(--muted); margin-top:34px; }
.tag-chips{align-items:center;margin-top:-4px}.tag-label{margin-right:4px}
@media(max-width:760px){.camera-button{display:none}.toolbar .secondary{font-size:11px;padding:10px}.search-field input{font-size:12px}.selection-bar{bottom:76px;flex-wrap:wrap;gap:10px}.selection-actions{flex-wrap:wrap;justify-content:flex-end}.wardrobe-foot{align-items:flex-start;line-height:1.8}}
</style>
