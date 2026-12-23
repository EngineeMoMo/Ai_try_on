<script setup lang="ts">
import { ref, computed, onMounted } from 'vue'
import { wardrobe } from '../../stores/wardrobe'
import { OCCASIONS } from '../../domain/schema'
import { dateKey } from '../../domain/outfits'
import { notify, messageOf } from '../../platform/utils'
import AppIcon from '../../components/AppIcon.vue'
import TodayPage from '../today/TodayPage.vue'
import WardrobePage from '../wardrobe/WardrobePage.vue'
import FittingPage from '../fitting/FittingPage.vue'
import StudioPage from '../studio/StudioPage.vue'
import { openInStudio } from '../../stores/studio'
import { account, loadConfig, paymentReturn, restoreSession, takePaymentReturn } from '../../platform/account'
import UserAgreement from '../../components/UserAgreement.vue'
import { wireVault } from '../../platform/vaultSync'
import { network, OFFLINE_TEXT, watchNetwork } from '../../platform/network'
import PlannerPage from '../planner/PlannerPage.vue'
import ProfilePage from '../profile/ProfilePage.vue'
import GarmentEditor from '../../components/GarmentEditor.vue'
import ModalSheet from '../../components/ModalSheet.vue'
import OutfitBoard from '../../components/OutfitBoard.vue'
const tabs=[{id:'today',name:'今天',icon:'sun'},{id:'wardrobe',name:'衣橱',icon:'wardrobe'},{id:'fitting',name:'试衣间',icon:'mirror'},{id:'planner',name:'计划',icon:'calendar'},{id:'profile',name:'我的',icon:'user'}]
const fittingMode=ref<'studio'|'ai'>('studio')
const tab=ref('today'),collection=ref<'owned'|'wishlist'>('owned'),editing=ref(''),fittingGarment=ref(''),composing=ref(false),composedIds=ref<string[]>([]),outfitName=ref(''),scheduling=ref(''),planDate=ref(dateKey()),planOccasion=ref<typeof OCCASIONS[number]>('通勤')
const scheduledOutfit=computed(()=>wardrobe.ui.data.outfits.find(o=>o.id===scheduling.value))
onMounted(()=>{watchNetwork();takePaymentReturn();if(paymentReturn.state)tab.value='profile';wireVault();void wardrobe.initialize().then(async()=>{if(await loadConfig())await restoreSession().catch(()=>false)})})
function navigate(value:string){if(value==='wishlist'){collection.value='wishlist';tab.value='wardrobe'}else{tab.value=value;if(value==='wardrobe')collection.value='owned'}if(typeof window!=='undefined')window.scrollTo({top:0,behavior:'instant' as ScrollBehavior})}
function fitting(id:string){editing.value='';fittingGarment.value=id;fittingMode.value='ai';navigate('fitting')}
function studioWith(ids:string[]){editing.value='';openInStudio(ids);fittingMode.value='studio';navigate('fitting')}
function studioOutfit(id:string){const outfit=wardrobe.ui.data.outfits.find(o=>o.id===id);if(!outfit)return;openInStudio(outfit.garmentIds,outfit);fittingMode.value='studio';navigate('fitting')}
function compose(ids:string[]){composedIds.value=[...ids];outfitName.value='';composing.value=true}
function saveOutfit(){try{const outfit=wardrobe.createOutfit(composedIds.value,outfitName.value);composing.value=false;notify('搭配已收藏');scheduling.value=outfit.id}catch(e){notify(messageOf(e))}}
function schedule(id:string){scheduling.value=id;planDate.value=dateKey();planOccasion.value=wardrobe.ui.data.outfits.find(o=>o.id===id)?.occasion??'通勤'}
function savePlan(){try{wardrobe.schedule(scheduling.value,planDate.value,planOccasion.value);scheduling.value='';notify('已加入穿搭计划');navigate('planner')}catch(e){notify(messageOf(e))}}
</script>
<template>
  <UserAgreement v-if="account.session && account.agreement && !account.agreement.accepted_at" :key="account.session.token + account.agreement.version" :agreement="account.agreement" :username="account.session.username" />
  <view v-else class="app-shell"><view class="app-header"><button class="brand" @click="navigate('today')"><view class="brand-symbol" aria-hidden="true">衣</view><text class="brand-name">衣序</text><text class="brand-subtitle">把喜欢的衣服，穿进每一天</text></button><view class="header-right"><text class="header-local">私人衣橱 · 本地保存</text><button class="avatar" aria-label="我的设置" @click="navigate('profile')">{{wardrobe.ui.data.settings.displayName.slice(0,1)||'我'}}</button></view></view>
  <view v-if="!network.online" class="offline-banner" role="status"><text>{{OFFLINE_TEXT}}</text></view>
  <view v-if="wardrobe.ui.demo" class="demo-banner"><text>正在体验示例衣橱 · 插画仅为演示，不是真实衣物或AI试穿结果</text><button @click="wardrobe.endDemo()">返回我的衣橱</button></view>
  <view class="workspace"><view class="sidebar"><button v-for="item in tabs" :key="item.id" class="nav-item" :class="{active:tab===item.id}" :aria-current="tab===item.id?'page':undefined" @click="navigate(item.id)"><AppIcon :name="item.icon" :color="tab===item.id?'#344B9B':'#617086'" /><text>{{item.name}}</text></button><view class="sidebar-footer"><AppIcon name="hanger" color="#8B9BB3" :size="26" /><text style="display:block;margin-top:12px;line-height:1.9">少一点纠结，<br />多一点自己的样子。</text></view></view><view class="main"><view v-if="!wardrobe.ui.initialized" class="loading">正在打开衣橱…</view><view v-else-if="wardrobe.ui.loadingError" class="notice error">{{wardrobe.ui.loadingError}}</view><template v-else><view v-if="wardrobe.ui.notice" class="notice warning">{{wardrobe.ui.notice}}</view><TodayPage v-if="tab==='today'" @navigate="navigate" @edit="editing=$event" @fitting="fitting" @studio="studioWith" @schedule="schedule" @compose="compose" /><WardrobePage v-else-if="tab==='wardrobe'" :initial-collection="collection" @edit="editing=$event" @compose="compose" @studio="studioWith" /><template v-else-if="tab==='fitting'"><view class="tabs mode-tabs"><button class="tab" :class="{active:fittingMode==='studio'}" @click="fittingMode='studio'">搭配台</button><button class="tab" :class="{active:fittingMode==='ai'}" @click="fittingMode='ai'">AI 试穿</button></view><StudioPage v-if="fittingMode==='studio'" @schedule="schedule" @navigate="navigate" @ai="fittingMode='ai'" /><FittingPage v-else :initial-garment-id="fittingGarment" @navigate="navigate" /></template><PlannerPage v-else-if="tab==='planner'" @navigate="navigate" @schedule="schedule" @studio="studioOutfit" /><ProfilePage v-else /></template></view></view>
  <view class="bottom-nav"><button v-for="item in tabs" :key="item.id" :class="{active:tab===item.id}" :aria-label="item.name" @click="navigate(item.id)"><AppIcon :name="item.icon" :size="21" :color="tab===item.id?'#344B9B':'#7E8A9D'" /><text>{{item.name}}</text></button></view>
  <GarmentEditor v-if="editing&&wardrobe.ui.data.garments.some(g=>g.id===editing)" :id="editing" @close="editing=''" @fitting="fitting" @studio="studioWith" />
  <ModalSheet v-if="composing" title="给这套搭配起个名字" @close="composing=false"><OutfitBoard :garment-ids="composedIds" compact /><view class="field" style="margin-top:20px"><text class="field-label">搭配名称</text><input v-model="outfitName" class="field-input" maxlength="80" placeholder="如 周末的轻松感" aria-label="搭配名称" /></view><text class="small muted">保存的是衣物组合，不是AI生成的试穿照片。</text><template #footer><button class="secondary" @click="composing=false">取消</button><button class="primary" @click="saveOutfit">收藏搭配</button></template></ModalSheet>
  <ModalSheet v-if="scheduling" title="安排哪天穿？" @close="scheduling=''"><OutfitBoard :garment-ids="scheduledOutfit?.garmentIds||[]" compact /><text class="section-title" style="display:block;margin:16px 0">{{scheduledOutfit?.name}}</text><view class="field-grid"><view class="field"><text class="field-label">日期</text><picker mode="date" :value="planDate" @change="planDate=$event.detail.value"><view class="field-select">{{planDate}}</view></picker></view><view class="field"><text class="field-label">场景</text><picker :range="OCCASIONS" :value="OCCASIONS.indexOf(planOccasion)" @change="planOccasion=OCCASIONS[Number($event.detail.value)]??'日常'"><view class="field-select">{{planOccasion}}</view></picker></view></view><text class="small muted">安排只记录计划，穿过以后再标记，穿着次数才会更新。</text><template #footer><button class="secondary" @click="scheduling=''">稍后安排</button><button class="primary" @click="savePlan">加入穿搭计划</button></template></ModalSheet>
  </view>
</template>
