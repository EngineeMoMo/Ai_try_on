<script setup lang="ts">
import { computed, ref } from 'vue'
import type { Garment } from '../domain/schema'
import { ACCESSORY_TYPES, CATEGORIES, COLORS, SEASONS, OCCASIONS, TRY_ON_CATEGORIES } from '../domain/schema'
import { wardrobe } from '../stores/wardrobe'
import { chooseImages, croppedCopy, removeMedia } from '../platform/media'
import { openLink } from '../platform/openLink'
import { catalogItem } from '../domain/catalog'
import { garmentWords, linkInText, linkName, shopLinks } from '../domain/shops'
import { confirmAction, messageOf, notify } from '../platform/utils'
import { wearCount } from '../domain/outfits'
import { collectTags, parseTags, tagKey } from '../domain/tags'
import { MAX_TAG_LENGTH, MAX_TAGS } from '../domain/schema'
import { cutoutSupported } from '../platform/cutout'
import { cutoutState } from '../stores/cutouts'
import ModalSheet from './ModalSheet.vue'
import CutoutSheet from './CutoutSheet.vue'
import AssetImage from './AssetImage.vue'
import AppIcon from './AppIcon.vue'
import ShopLinks from './ShopLinks.vue'
const props=defineProps<{id:string}>()
const emit=defineEmits<{close:[],fitting:[id:string],studio:[ids:string[]]}>()
const original=wardrobe.ui.data.garments.find(g=>g.id===props.id)!
const form=ref<Garment>(JSON.parse(JSON.stringify(original)))
const price=ref(original.price===null?'':String(original.price)),busy=ref(false)
const asset=computed(()=>wardrobe.ui.data.media.find(m=>m.id===form.value.mediaId))
const tagText=ref(original.tags.join(' '))
const tagSuggestions=computed(()=>{const used=new Set(parseTags(tagText.value).tags.map(tagKey));return collectTags(wardrobe.ui.data.garments).filter(t=>!used.has(tagKey(t.tag))).slice(0,10)})
function addTag(tag:string){tagText.value=(tagText.value.trim()+' '+tag).trim()}
function applyTags(){const parsed=parseTags(tagText.value);if(parsed.tooLong.length)throw new Error('标签「'+parsed.tooLong[0]!.slice(0,12)+'…」太长，每个标签最多'+MAX_TAG_LENGTH+'个字。');if(parsed.overflow.length)throw new Error('一件衣物最多'+MAX_TAGS+'个标签，请去掉'+parsed.overflow.length+'个。');form.value.tags=parsed.tags}
const cutoutOpen=ref(false)
const live=computed(()=>wardrobe.ui.data.garments.find(g=>g.id===props.id))
const canCutout=computed(()=>cutoutSupported()&&!wardrobe.ui.demo&&asset.value?.storage==='indexeddb')
const cutoutText=computed(()=>{const c=live.value?.cutout;if(cutoutState.working[props.id])return '正在抠图…';if(!c)return '还没有抠图。放到搭配台或拿去 AI 试穿时会自动抠。';if(!c.enabled)return c.checked?'没有使用抠图，搭配台和 AI 试穿都用原照片。':'自动抠图没有把握，搭配台和 AI 试穿暂时用原照片。点“调整抠图”看一眼，没问题就保存。';const use=c.tryOn?'搭配台和 AI 试穿都用抠好的样子。':'搭配台用抠好的样子，AI 试穿用原照片。';return c.quality==='good'||c.checked?'已抠图，'+use:'已抠图，边缘可能不准，看一眼。'+use})
function toggle<T>(list:T[],value:T):T[]{return list.includes(value)?list.filter(x=>x!==value):[...list,value]}
/** The shops' apps copy a whole sentence with the address in it; only the address is kept. Other text stays as typed, so saving can say what is wrong. */
const linkText=ref(original.productUrl)
const link=computed(()=>linkInText(linkText.value))
const similar=computed(()=>shopLinks(catalogItem(form.value.catalogId)?.search??garmentWords(form.value)))
function openShop(){try{openLink(link.value)}catch(e){notify(messageOf(e))}}
function store(change:Partial<Garment>={}):boolean{
  try{applyTags();form.value.productUrl=link.value||linkText.value.trim();wardrobe.saveGarment({...form.value,cutout:live.value?.cutout??null,price:price.value.trim()===''?null:Number(price.value),...change});return true}
  catch(e){notify(messageOf(e));return false}
}
function save(){if(store()){notify('衣物已保存');emit('close')}}
function moveToWardrobe(){if(store({collection:'owned',shoppingStatus:'purchased'})){notify('已放入已有衣橱');emit('close')}}
/** What was changed here goes along: trousers that were just filed under 下装 must not be tried on as a top. */
function studio(){if(store())emit('studio',[form.value.id])}
function fitting(){if(store())emit('fitting',form.value.id)}
async function changePhoto(){
  if(busy.value)return
  try{
    wardrobe.assertReal();busy.value=true
    const photo=(await chooseImages('garment',false,false))[0]
    if(!photo)return
    try{wardrobe.replaceGarmentMedia(props.id,photo)}catch(e){await removeMedia(photo);throw e}
    form.value.mediaId=photo.id;notify('照片已更新')
  }catch(e){notify(messageOf(e))}finally{busy.value=false}
}
async function crop(){if(!asset.value)return;try{busy.value=true;const result=await croppedCopy(asset.value);try{wardrobe.replaceGarmentMedia(props.id,result);form.value.mediaId=result.id;notify('已保存裁剪副本，原图仍保留')}catch(e){await removeMedia(result);throw e}}catch(e){notify(messageOf(e))}finally{busy.value=false}}
async function remove(){if(await confirmAction('删除这件衣物','存在搭配或穿着历史的衣物不能直接删除，可以改为“收起”。','删除')){try{wardrobe.deleteGarment(props.id);emit('close');notify('衣物已删除')}catch(e){notify(messageOf(e))}}}
</script>
<template>
  <ModalSheet title="这件衣服" wide @close="emit('close')">
    <view class="editor-layout">
      <view>
        <view class="editor-picture"><AssetImage :media-id="form.mediaId" :label="form.name" /></view>
        <view class="photo-actions"><button class="text-button" :disabled="busy||wardrobe.ui.demo" @click="changePhoto"><AppIcon name="photo" :size="18" tone="rail" />{{form.mediaId?'换一张照片':'添加照片'}}</button><button v-if="form.mediaId" class="text-button" :disabled="busy||wardrobe.ui.demo" @click="crop">居中裁剪副本</button></view>
        <text v-if="form.mediaId" class="editor-hint">裁剪的是副本，原图保留。</text>
        <view v-if="canCutout" class="cutout-row"><text class="editor-hint">{{cutoutText}}</text><button class="text-button" @click="cutoutOpen=true">调整抠图</button></view>
        <view class="wear-note"><text>已穿 {{wearCount(wardrobe.ui.data,form.id)}} 次</text><text v-if="form.price!==null">{{form.collection==='owned'?'购入':'标价'}} ¥{{form.price}}</text></view>
      </view>
      <view>
        <view class="field"><text class="field-label">衣物名称</text><input v-model="form.name" class="field-input" maxlength="80" aria-label="衣物名称" /></view>
        <view v-if="form.collection==='wishlist'" class="shopping">
          <view class="field"><text class="field-label">商品链接（只保存，不会自动抓取）</text><input v-model="linkText" class="field-input" maxlength="2048" placeholder="粘贴链接或整段分享文字" aria-label="商品链接" /></view>
          <button v-if="link" class="secondary open-shop" @click="openShop">去{{linkName(link)}}看看<AppIcon name="outside" :size="17" /></button>
          <view class="field"><text class="field-label">购物状态</text><picker :range="['考虑中','已买入','暂时不买','已退货']" :value="['considering','purchased','passed','returned'].indexOf(form.shoppingStatus)" @change="form.shoppingStatus=(['considering','purchased','passed','returned'] as const)[Number($event.detail.value)]!"><view class="field-select">{{{considering:'考虑中',purchased:'已买入',passed:'暂时不买',returned:'已退货'}[form.shoppingStatus]}}</view></picker></view>
          <text class="field-label">找同款</text>
          <ShopLinks :links="similar" />
          <button class="secondary bought" @click="moveToWardrobe">买下了，放进衣橱</button>
        </view>
        <view class="field-grid"><view class="field"><text class="field-label">类别</text><picker :range="CATEGORIES" range-key="label" :value="CATEGORIES.findIndex(c=>c.id===form.category)" @change="form.category=CATEGORIES[Number($event.detail.value)]!.id"><view class="field-select">{{CATEGORIES.find(c=>c.id===form.category)?.label}}</view></picker></view><view class="field"><text class="field-label">状态</text><picker :range="['可穿','洗护中','已收起']" :value="['ready','laundry','stored'].indexOf(form.availability)" @change="form.availability=(['ready','laundry','stored'] as const)[Number($event.detail.value)]!"><view class="field-select">{{{ready:'可穿',laundry:'洗护中',stored:'已收起'}[form.availability]}}</view></picker></view></view>
        <view v-if="form.category==='accessories'" class="field"><text class="field-label">配饰类型（搭配台据此摆放）</text><view class="chips"><button v-for="t in ACCESSORY_TYPES" :key="t.id" class="chip" :class="{selected:form.accessory===t.id}" :aria-pressed="form.accessory===t.id" @click="form.accessory=t.id">{{t.label}}</button></view></view>
        <view class="field"><text class="field-label">颜色：{{form.color}}</text><view class="color-options"><button v-for="c in COLORS" :key="c.name" :aria-label="c.name" class="color-choice" :class="{chosen:form.color===c.name}" :aria-pressed="form.color===c.name" :style="{background:c.hex}" @click="form.color=c.name;form.colorHex=c.hex" /></view></view>
        <view class="field"><text class="field-label">标签（空格或逗号分隔，最多10个）</text><input v-model="tagText" class="field-input" maxlength="240" placeholder="例如：面试 出差 基础款" aria-label="标签" /><view v-if="tagSuggestions.length" class="chips tag-suggest" role="group" aria-label="常用标签"><button v-for="t in tagSuggestions" :key="t.tag" class="chip" @click="addTag(t.tag)">+ {{t.tag}}</button></view></view>
        <view class="field"><text class="field-label">适合季节</text><view class="chips"><button v-for="s in SEASONS" :key="s" class="chip" :class="{selected:form.seasons.includes(s)}" :aria-pressed="form.seasons.includes(s)" @click="form.seasons=toggle(form.seasons,s)">{{s}}</button></view></view>
        <view class="field"><text class="field-label">穿着场景</text><view class="chips"><button v-for="s in OCCASIONS" :key="s" class="chip" :class="{selected:form.occasions.includes(s)}" :aria-pressed="form.occasions.includes(s)" @click="form.occasions=toggle(form.occasions,s)">{{s}}</button></view></view>
        <view class="field-grid"><view class="field"><text class="field-label">品牌</text><input v-model="form.brand" class="field-input" maxlength="120" placeholder="选填" /></view><view class="field"><text class="field-label">尺码</text><input v-model="form.size" class="field-input" maxlength="120" placeholder="如 M / 38" /></view><view class="field"><text class="field-label">价格（元）</text><input v-model="price" class="field-input" type="digit" placeholder="选填" /></view><view class="field"><text class="field-label">收纳位置</text><input v-model="form.location" class="field-input" maxlength="120" placeholder="如 衣柜左侧" /></view></view>
        <view class="field"><text class="field-label">备注 / 退货原因</text><textarea v-model="form.note" class="field-textarea" maxlength="2000" placeholder="记录面料、搭配想法或不合适的地方" /></view>
        <button class="danger" @click="remove">删除衣物</button>
      </view>
    </view>
    <CutoutSheet v-if="cutoutOpen" :garment-id="props.id" @close="cutoutOpen=false" />
    <template #footer><button class="secondary" @click="studio">放到搭配台</button><button v-if="TRY_ON_CATEGORIES.includes(form.category)" class="secondary" @click="fitting">去AI试穿</button><button class="primary" @click="save">保存修改</button></template>
  </ModalSheet>
</template>
<style scoped>
.editor-layout { display: grid; grid-template-columns: 300px minmax(0, 1fr); gap: 36px; }
.editor-picture { height: 390px; padding: 10px; background: var(--tile); border-radius: 6px; }
.editor-picture :deep(.asset-image) { mix-blend-mode: multiply; }
.photo-actions { display: flex; flex-wrap: wrap; gap: 0 4px; margin: 6px 0 0 -10px; }
.editor-hint { display: block; font-size: 13px; line-height: 1.6; color: var(--muted); }
.cutout-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-top: 8px; } .cutout-row .editor-hint { flex: 1; } .cutout-row .text-button { flex-shrink: 0; margin-right: -10px; }
.wear-note { display: flex; justify-content: space-between; margin-top: 14px; padding-top: 12px; border-top: 1px solid var(--line); }
.shopping { margin-bottom: 26px; padding: 18px 20px 20px; background: var(--tile); border-radius: 6px; }
.shopping .field-input, .shopping .field-select { background: var(--white); }
.open-shop { margin: -6px 0 18px; min-height: 40px; padding: 7px 16px; }
.bought { margin-top: 18px; }
.color-options { display: flex; gap: 10px; flex-wrap: wrap; }
.color-choice { width: 34px; height: 34px; border-radius: 50%; box-shadow: inset 0 0 0 1px #16243a2e; }
.color-choice.chosen { box-shadow: inset 0 0 0 1px #16243a2e, 0 0 0 3px var(--white), 0 0 0 5px var(--rail); }
.tag-suggest { margin-top: 10px; } .tag-suggest .chip { min-height: 34px; padding: 4px 13px; }
@media (max-width: 760px) { .editor-layout { grid-template-columns: minmax(0, 1fr); gap: 22px; } .editor-picture { height: 270px; } .shopping { padding: 16px; } }
</style>
