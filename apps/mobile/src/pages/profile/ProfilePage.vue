<script setup lang="ts">
import { ref, computed, onMounted } from 'vue'
import { wardrobe } from '../../stores/wardrobe'
import { request, setToken, hasToken, clearToken, validBaseUrl, type Provider } from '../../platform/api'
import { BackupCanceled, exportBackup, selectBackup, stageRestore, type BackupProgress } from '../../platform/backup'
import { confirmAction, messageOf, notify } from '../../platform/utils'
import { isApp, storageEstimate } from '../../platform/media'
import { pwa, promptInstall, requestPersistence } from '../../platform/pwa'
import { downloadText } from '../../platform/files'
import { garmentsToCsv } from '../../domain/csv'
import CsvImportSheet from '../../components/CsvImportSheet.vue'
import { conditions } from '../../domain/conditions'
import { dateKey } from '../../domain/outfits'
import { formatBytes, type MediaAudit } from '../../domain/mediaAudit'
import AppIcon from '../../components/AppIcon.vue'
import ModalSheet from '../../components/ModalSheet.vue'
import AccountPanel from '../../components/AccountPanel.vue'
import { account, loadConfig, resetAccount, restoreSession } from '../../platform/account'
const name=ref(wardrobe.ui.data.settings.displayName),server=ref(wardrobe.ui.data.settings.serverUrl||suggestedServer()),token=ref(''),password=ref(''),backupOpen=ref(false),busy=ref(false),connection=ref(''),temperature=ref(String(conditions(wardrobe.ui.data.settings).temperature??''))
function saveProfile(){try{const typed=String(temperature.value).trim(),value=Number(typed);if(typed&&!(value>=-30&&value<=50))throw new Error('气温请填 -30 到 50 之间的数字，或者留空。');wardrobe.settings({displayName:name.value.trim(),...(typed?{temperature:value,temperatureSetOn:dateKey()}:{temperatureSetOn:null})});notify('偏好已保存')}catch(e){notify(messageOf(e))}}
async function connect(){
  if(busy.value)return
  try{
    wardrobe.assertReal();busy.value=true;connection.value=''
    const base=validBaseUrl(server.value)
    const changed=base!==wardrobe.ui.data.settings.serverUrl
    // A token or login from another server is never carried over. This must happen BEFORE the new token is stored: resetAccount() also clears
    // the household token, so doing it afterwards threw away the token the person had just typed (the first connection to a server always lost it).
    if(changed)resetAccount()
    wardrobe.settings({serverUrl:base})
    if(token.value.trim())setToken(token.value)
    await request('/api/health','GET',undefined,true)
    const accounts=await loadConfig()
    if(accounts&&!account.session)await restoreSession().catch(()=>false)
    if(hasToken()&&!account.session){
      const data=await request<{providers:Provider[]}>('/api/capabilities')
      const count=data.providers.flatMap(p=>p.modes).filter(m=>m.available).length
      connection.value=`服务已连接，当前${count}项模型能力可用。`
    }else connection.value=accounts?'服务已连接。可以在下方登录账号；试穿服务的访问口令可以稍后再填。':'服务已连接。要使用试穿，请填写访问口令。'
    token.value=''
  }catch(e){connection.value=messageOf(e)}finally{busy.value=false}
}
const csvImportOpen=ref(false)
const progress=ref<{label:string,percent:number}|null>(null);let abort:AbortController|null=null
function backupHooks(){abort=new AbortController();progress.value={label:'准备中…',percent:0};return{signal:abort.signal,onProgress:(p:BackupProgress)=>{progress.value={label:p.label,percent:p.total?Math.min(99,Math.round(p.done/p.total*100)):0}}}}
function cancelBackup(){abort?.abort()}
async function backup(){try{wardrobe.assertReal();busy.value=true;await exportBackup(wardrobe.snapshot(),password.value,backupHooks());notify('加密备份已生成，请保存好密码');password.value='';backupOpen.value=false}catch(e){notify(e instanceof BackupCanceled?e.message:messageOf(e))}finally{busy.value=false;progress.value=null;abort=null}}
async function restore(){
  try{wardrobe.assertReal();if(!password.value)throw new Error('先输入这份备份的密码。');const file=await selectBackup();if(!file)return;if(!(await confirmAction('恢复会替换当前衣橱','请先备份当前数据。恢复会替换衣物、搭配和计划，不会合并。密码错误或校验失败不会覆盖现有数据。','确认恢复')))return;busy.value=true;const staged=await stageRestore(file,password.value,backupHooks());try{wardrobe.restore(staged.state)}catch(e){await staged.rollback();throw e}notify('衣橱已恢复');password.value='';backupOpen.value=false}catch(e){notify(e instanceof BackupCanceled?e.message:messageOf(e))}finally{busy.value=false;progress.value=null;abort=null}
}
async function deletePerson(id:string){if(await confirmAction('删除这份本人素材','删除本机照片或视频；已上传到试穿服务的副本需要在服务中另行删除。','删除')){try{await wardrobe.deletePerson(id);notify('本机素材已删除')}catch(e){notify(messageOf(e))}}}
const audit=ref<MediaAudit|null>(null),usage=ref<{usage:number,quota:number}|null>(null)
async function refreshAudit(){try{audit.value=await wardrobe.auditMedia();usage.value=await storageEstimate()}catch{audit.value=null}}
async function cleanup(){
  if(busy.value||!audit.value)return
  const count=audit.value.unused.length+audit.value.untrackedIds.length
  if(!count)return
  if(!(await confirmAction('清理未使用的照片',`将删除${count}份没有被任何衣物或本人档案使用的照片${audit.value.unusedBytes?`，约${formatBytes(audit.value.unusedBytes)}`:''}。已保存的试穿结果不会被清理。清理后无法恢复。`,'清理')))return
  try{wardrobe.assertReal();busy.value=true;const result=await wardrobe.cleanupUnusedMedia();notify(result.failed?`已清理${result.removed}份，${result.failed}份清理失败，可稍后重试`:`已清理${result.removed}份未使用照片`)}catch(e){notify(messageOf(e))}finally{busy.value=false;await refreshAudit()}
}
onMounted(()=>{void refreshAudit();void loadConfig().then((on)=>on&&!account.session?restoreSession().catch(()=>false):false)})
const installHint=computed(()=>{
  if(isApp())return ''
  if(pwa.standalone||pwa.installed)return '已作为应用安装使用。'
  if(!pwa.secure)return '当前地址不是HTTPS，浏览器不允许安装。请用受信任的HTTPS地址打开（见部署说明）。'
  if(pwa.ios)return '在Safari中点分享按钮，选择“添加到主屏幕”。'
  return '点击浏览器菜单里的“安装应用”或“添加到主屏幕”。'
})
async function install(){const outcome=await promptInstall();if(outcome==='accepted')notify('已添加到主屏幕');else if(outcome==='unavailable')notify('浏览器暂未提供安装入口，请使用浏览器菜单')}
function exportCsv(){try{wardrobe.assertReal();downloadText(`衣序衣物清单-${dateKey()}.csv`,garmentsToCsv(wardrobe.snapshot()));notify('已导出衣物清单（不含照片）')}catch(e){notify(messageOf(e))}}
async function persist(){const ok=await requestPersistence();notify(ok?'已启用持久存储':'浏览器没有同意持久存储，请定期导出备份')}
function suggestedServer(){if(typeof location==='undefined'||location.port==='5173')return '';try{return validBaseUrl(location.origin)}catch{return ''}}
</script>
<template>
  <view class="page-heading"><view><text class="title">我的小天地</text><text class="subtitle">偏好、素材和数据，都由你决定。</text></view><text class="pill">本地优先</text></view>
  <view class="profile-layout"><view><view class="panel"><view class="profile-identity"><view class="profile-avatar">{{wardrobe.ui.data.settings.displayName.slice(0,1)||'衣'}}</view><view><text class="section-title">{{wardrobe.ui.data.settings.displayName||'我的私人衣橱'}}</text><text class="subtitle">不是买更多，而是更喜欢已有的。</text></view></view><view class="field-grid"><view class="field"><text class="field-label">怎么称呼你</text><input v-model="name" class="field-input" maxlength="32" placeholder="选填昵称" aria-label="昵称" /></view><view class="field"><text class="field-label">今天的气温（选填，℃）</text><input v-model="temperature" class="field-input" type="number" placeholder="不填就按季节判断" aria-label="今天的气温" /></view></view><text class="profile-note temperature-note">气温只用于今天的推荐，明天起恢复按季节判断要不要加外套。</text><button class="secondary" @click="saveProfile">保存偏好</button></view>
  <view class="panel profile-section"><view class="row"><AppIcon name="cloud" color="#344B9B" /><text class="section-title">连接服务</text></view><text class="profile-copy">衣橱无需服务器也能使用。连接你自己的服务后，可以登录账号使用云存储，也可以使用试穿（电脑关闭时，本地模型不可用）。</text><view class="field"><text class="field-label">服务地址</text><input v-model="server" class="field-input" maxlength="512" placeholder="https://你的服务地址" aria-label="试穿服务地址" /></view><view class="field"><text class="field-label">访问口令（试穿用；只登录账号时可以留空，也不是云厂商API Key）</text><input v-model="token" class="field-input" password maxlength="256" :placeholder="hasToken()?'本次运行已输入，可留空':'仅保存在本次运行内存，不写入备份'" aria-label="服务访问口令" /></view><view class="notice">云厂商API Key只能配置在服务端。局域网本人素材使用HTTPS；手机上的localhost不是你的电脑。</view><button class="primary" :disabled="busy" @click="connect">{{busy?'连接中…':'保存并检查连接'}}</button><text v-if="connection" class="connection-note">{{connection}}</text></view></view>
  <view><AccountPanel /><view class="panel profile-section"><view class="row"><AppIcon name="lock" color="#344B9B" /><text class="section-title">你的数据，你保管</text></view><text class="profile-copy">衣物和穿搭计划保存在本机。浏览器清理站点数据或卸载App可能清除照片，请定期导出备份。</text><button class="secondary" :disabled="wardrobe.ui.demo" @click="backupOpen=true"><AppIcon name="download" :size="18" />加密备份 / 恢复</button><button class="text-button" :disabled="wardrobe.ui.demo||isApp()" @click="exportCsv">导出衣物清单（CSV，不含照片）</button><button class="text-button" :disabled="wardrobe.ui.demo||isApp()" @click="csvImportOpen=true">从表格导入衣物（CSV）</button><text class="profile-note">{{isApp()?'原生文件备份需要安卓真机验证，当前不开放。':'浏览器版支持含照片的加密备份（分块加密，带进度条，可随时取消），一份备份最多含1GB照片和视频。'}}备份密码无法找回。</text></view>
  <view class="panel profile-section" v-if="!isApp()"><view class="row"><AppIcon name="photo" color="#344B9B" /><text class="section-title">安装到手机</text></view><text class="profile-copy">安装后像普通App一样从桌面打开，没有网络时衣橱也能使用。照片仍只保存在这台设备的浏览器存储中。</text><button v-if="pwa.installable" class="primary" @click="install">添加到主屏幕</button><text v-else class="small muted">{{installHint}}</text><text v-if="pwa.offlineReady" class="profile-note">离线打开已就绪。试穿服务仍需要网络和电脑在线。</text></view>
  <view class="panel profile-section"><view class="row"><AppIcon name="delete" color="#344B9B" /><text class="section-title">存储与清理</text></view><text class="profile-copy">换掉衣物照片或删除衣物后，旧照片可能仍留在本机。这里可以清理没有被使用的照片，已保存的试穿结果不受影响。</text><template v-if="wardrobe.ui.demo"><text class="small muted">示例衣橱中不提供清理。</text></template><template v-else-if="audit"><view v-if="!isApp()&&pwa.persisted!==null" class="storage-row"><text>防止浏览器自动清除</text><text v-if="pwa.persisted" class="storage-value">已启用持久存储</text><button v-else class="text-button small" @click="persist">申请持久存储</button></view><view class="storage-row"><text>未使用的照片</text><text class="storage-value">{{audit.unused.length}} 份 · {{formatBytes(audit.unusedBytes)}}</text></view><view v-if="audit.untrackedIds.length" class="storage-row"><text>未登记的残留文件</text><text class="storage-value">{{audit.untrackedIds.length}} 份</text></view><view v-if="usage" class="storage-row"><text>本站已用空间</text><text class="storage-value">{{formatBytes(usage.usage)}} / {{formatBytes(usage.quota)}}</text></view><button class="secondary" :disabled="busy||(!audit.unused.length&&!audit.untrackedIds.length)" @click="cleanup">{{audit.unused.length||audit.untrackedIds.length?'清理未使用照片':'没有可清理的照片'}}</button><text v-if="isApp()" class="profile-note">App端只清理衣橱记录里登记的照片；未登记文件的扫描需要真机验证后才开放。</text></template><text v-else class="small muted">暂时无法读取存储信息。</text></view>
  <view class="panel profile-section"><text class="section-title">本人素材</text><text class="profile-copy">只保存已获得本人同意的素材。删除本机素材，不代表第三方服务已同步删除。</text><view v-for="p in wardrobe.ui.data.people" :key="p.id" class="person-row"><view class="row"><AppIcon :name="p.kind==='image'?'photo':'video'" :size="20" /><text>{{p.name}}</text></view><button class="text-button small" @click="deletePerson(p.id)">删除</button></view><text v-if="!wardrobe.ui.data.people.length" class="small muted">还没有本人素材，可到试衣间添加。</text></view>
  <view class="privacy-bottom"><text>关于试穿</text><text>生成图与视频仅供视觉搭配参考，不保证尺码合身、真实垂坠或每一处花纹准确。原视频换装与图生动态是不同能力，会分别标记状态。</text></view></view></view>
  <CsvImportSheet v-if="csvImportOpen" @close="csvImportOpen=false" />
  <ModalSheet v-if="backupOpen" title="加密备份与恢复" @close="backupOpen=false"><view class="notice">备份含私人照片，请使用至少10个字符的独立密码，不要和备份文件放在一起。文件校验通过前不会覆盖当前衣橱。</view><view class="field"><text class="field-label">备份密码</text><input v-model="password" class="field-input" password maxlength="128" placeholder="至少10个字符" aria-label="备份密码" /></view><text class="small muted">恢复已有备份时，输入创建它时使用的密码。一份备份最多含 1GB 照片和视频，大备份需要一些时间，可以随时取消。</text><view v-if="progress" class="backup-progress"><text class="small">{{progress.label}}</text><view class="bp-meter" role="progressbar" :aria-valuenow="progress.percent" aria-valuemin="0" aria-valuemax="100" aria-label="备份进度"><view class="bp-fill" :style="{width:progress.percent+'%'}" /></view><view class="between row"><text class="small muted">{{progress.percent}}%</text><button class="text-button small" aria-label="取消备份或恢复" @click="cancelBackup">取消</button></view></view><template #footer><button class="secondary" :disabled="busy" @click="restore">选择文件恢复</button><button class="primary" :disabled="busy" @click="backup">{{busy?'处理中…':'导出加密备份'}}</button></template></ModalSheet>
</template>
<style scoped>
.backup-progress { margin-top: 14px; padding: 12px 14px; background: #f4f6fb; border-radius: 10px; }
.bp-meter { height: 8px; background: #e1e6f0; border-radius: 4px; overflow: hidden; margin: 10px 0 6px; }
.bp-fill { height: 100%; background: var(--accent); border-radius: 4px; transition: width .2s; }
.profile-layout{display:grid;grid-template-columns:1.35fr 1fr;gap:24px}.profile-identity{display:flex;align-items:center;gap:16px;margin-bottom:25px}.profile-avatar{width:58px;height:58px;border-radius:19px;background:var(--accent-soft);color:var(--accent);font-size:27px;display:flex;align-items:center;justify-content:center}.profile-section{margin-top:24px}.profile-copy{display:block;font-size:13px;line-height:1.9;color:var(--muted);margin:14px 0 20px}.profile-note{display:block;font-size:11px;color:var(--muted);margin-top:16px;line-height:1.8}.temperature-note{margin:-4px 0 14px}.connection-note{display:block;margin-top:14px;font-size:12px;line-height:1.7;color:var(--accent)}.person-row{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:12px 0;border-top:1px solid var(--line);font-size:13px}.storage-row{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:11px 0;border-top:1px solid var(--line);font-size:13px}.storage-row:last-of-type{margin-bottom:14px}.storage-value{color:var(--muted);font-size:12px}.privacy-bottom{padding:22px 8px;color:var(--muted);font-size:11px;line-height:1.9}.privacy-bottom text{display:block}.privacy-bottom text:first-child{font-size:12px;font-weight:600;margin-bottom:7px}@media(max-width:1050px){.profile-layout{grid-template-columns:1fr}}@media(max-width:760px){.profile-section{margin-top:18px}.profile-layout{gap:18px}}
</style>
