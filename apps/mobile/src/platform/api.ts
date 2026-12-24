import { reactive, watch } from 'vue'
import type { MediaAsset } from '../domain/schema'
import { wardrobe } from '../stores/wardrobe'
import { appPath, isApp, photoForUpload, saveBlob, persistAppFile, removeMedia } from './media'
import { friendlyNetworkError } from './network'

export type TryOnMode = 'photo_tryon'|'video_tryon'|'image_to_video'
export interface ModeCapability { mode:TryOnMode; available:boolean; reason:string|null; categories:string[]; /** A top and a bottom in one job. */ pairs?:boolean; max_duration_seconds:number|null; max_bytes:number }
export interface Provider { id:string; name:string; location:'local'|'cloud'; configured:boolean; modes:ModeCapability[]; privacy:string; price_note:string }
export interface RemoteMedia { id:string; mime_type:string; width:number|null; height:number|null; duration_seconds:number|null; size_bytes:number }
export interface Cost { amount:number; unit:string }
export interface JobInput { provider_id:string; mode:TryOnMode; person_media_id?:string; garment_media_id?:string; bottoms_media_id?:string; source_job_id?:string; category?:string; duration_seconds:number }
export interface Job { id:string; provider_id:string; mode:TryOnMode; status:string; created_at:string; updated_at:string; input:JobInput; output_media_ids:string[]; error:{code:string;message:string}|null; cancel_requested:boolean; estimated_cost:Cost|null; actual_cost:Cost|null }
export interface Estimate { can_submit:boolean; reason:string|null; estimate:Cost|null; requires_cloud_consent:boolean; provider_id:string }
const credentials = reactive({ token: '', origin: '', session: '', sessionOrigin: '' })
let requestGeneration = 0
watch(() => wardrobe.ui.data.settings.serverUrl, () => { requestGeneration++ }, { flush: 'sync' })
export interface RequestContext { origin: string, generation: number, headers: Record<string, string> }
export function captureRequestContext(): RequestContext { return { origin: base(), generation: requestGeneration, headers: auth() } }
export function assertRequestContext(captured: RequestContext): void {
  if (captured.generation !== requestGeneration || captured.origin !== base() || captured.headers.Authorization !== auth().Authorization) throw new Error('账号或服务已改变，本次操作已停止，请在原账号重新下载。')
}
export class ApiError extends Error {
  constructor(message: string, readonly status: number) { super(message) }
}
export function setToken(token:string):void {
  requestGeneration++
  const origin=validBaseUrl(wardrobe.ui.data.settings.serverUrl)
  credentials.token=token.trim()
  credentials.origin=origin
}
/** A login session (from an account) takes precedence over the household access token; both live in memory only unless the user chose "保持登录". */
export function setSessionToken(token:string):void {
  requestGeneration++
  credentials.session=token
  credentials.sessionOrigin=token?validBaseUrl(wardrobe.ui.data.settings.serverUrl):''
}
function activeToken():string {
  try {
    const origin=validBaseUrl(wardrobe.ui.data.settings.serverUrl)
    if(credentials.session&&credentials.sessionOrigin===origin)return credentials.session
    if(credentials.token&&credentials.origin===origin)return credentials.token
  } catch { /* No valid server address yet. */ }
  return ''
}
export function hasToken():boolean { return !!activeToken() }
export function clearToken():void { requestGeneration++; credentials.token=''; credentials.origin=''; credentials.session=''; credentials.sessionOrigin='' }
export function validBaseUrl(value:string):string {
  const url=value.trim().replace(/\/+$/,'')
  if(!url)throw new Error('请先在「我的」中设置试穿服务地址。')
  const parsed=new URL(url)
  if(parsed.username||parsed.password||parsed.search||parsed.hash||parsed.pathname!=='/')throw new Error('服务地址只填写来源地址，例如 https://wardrobe.example.com，不包含账号、路径或查询参数。')
  if(parsed.protocol!=='https:' && !(parsed.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(parsed.hostname)))throw new Error('本人素材仅通过HTTPS发送；HTTP只允许本机localhost调试。局域网请配置受信任的HTTPS。')
  return parsed.origin
}
function base():string{return validBaseUrl(wardrobe.ui.data.settings.serverUrl)}
/** For code that must send raw bytes (the encrypted vault) and so cannot use request(). */
export function serverBase():string{return base()}
export function authHeader():Record<string,string>{return auth()}
function auth():Record<string,string>{const token=activeToken();if(!token)throw new Error('请先输入当前服务的访问口令或登录账号。切换服务后需重新输入，口令只存在本次运行内存中。');return {Authorization:`Bearer ${token}`}}
function errorText(data:any,status:number):string {
  if(typeof data?.detail==='string')return data.detail
  if(typeof data?.detail?.message==='string')return data.detail.message
  if(typeof data?.error?.message==='string')return data.error.message
  if(status===401)return '访问口令无效，请重新输入。'
  if(status===413)return '内容太大，服务拒绝接收。'
  if(status===429)return '操作太频繁，服务让你稍等一会儿再试。'
  if(status===502||status===504)return '服务暂时连不上它依赖的部分（可能正在重启），请稍后重试。'
  if(status===503)return '服务或模型尚未配置，或正忙，请稍后重试；若一直如此请检查本地模型连接。'
  return `服务返回错误（${status}），请稍后重试。`
}
export async function request<T>(path:string,method:'GET'|'POST'|'PUT'|'DELETE'='GET',data?:unknown,publicRoute=false):Promise<T>{
  const url=`${base()}${path}`, headers=publicRoute?{}:auth()
  return new Promise((resolve,reject)=>uni.request({url,method,data:data as Record<string,unknown>|undefined,header:{'Content-Type':'application/json',...headers},timeout:20000,success:(r)=>{if(r.statusCode>=200&&r.statusCode<300)resolve(r.data as T);else reject(new ApiError(errorText(r.data,r.statusCode),r.statusCode))},fail:()=>reject(friendlyNetworkError(new TypeError('network')))}))
}
export async function upload(asset:MediaAsset,kind:string):Promise<RemoteMedia>{
  const url=`${base()}/api/media`,header=auth()
  if(isApp())return new Promise((resolve,reject)=>uni.uploadFile({url,filePath:asset.storage==='bundled'?plus.io.convertLocalFileSystemURL(appPath(asset)):asset.path,name:'file',formData:{kind},header,timeout:60000,success:(r)=>{let data:unknown;try{data=JSON.parse(r.data)}catch{reject(new Error('上传返回的数据无法读取。'));return}if(r.statusCode>=200&&r.statusCode<300)resolve(data as RemoteMedia);else reject(new Error(errorText(data,r.statusCode)))},fail:()=>reject(new Error('素材上传失败，请检查网络。'))}))
  const form=new FormData();form.append('kind',kind);form.append('file',await photoForUpload(asset),asset.mime.startsWith('video/')?'video.mp4':'photo.jpg')
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),60000)
  try{const response=await fetch(url,{method:'POST',headers:header,body:form,signal:controller.signal});const data=await response.json();if(!response.ok)throw new Error(errorText(data,response.status));return data as RemoteMedia}catch(e){throw friendlyNetworkError(e)}finally{clearTimeout(timer)}
}
export async function downloadResult(id:string, assertActive:()=>void = () => undefined):Promise<MediaAsset>{
  if(!/^[a-zA-Z0-9_-]+$/.test(id))throw new Error('结果编号格式无效。')
  const captured=captureRequestContext(),url=`${captured.origin}/api/media/${id}`,header=captured.headers
  const guard=()=>{assertRequestContext(captured);assertActive()}
  guard()
  const info=await request<RemoteMedia>(`/api/media/${id}/info`)
  guard()
  const limit=100*1024*1024
  if(!Number.isFinite(info.size_bytes)||info.size_bytes<=0||info.size_bytes>limit||!['image/png','image/jpeg','video/mp4'].includes(info.mime_type))throw new Error('结果类型或大小异常，未下载。')
  const persist=async(work:()=>Promise<MediaAsset>)=>{
    guard()
    const asset=await work()
    try{guard();return asset}catch(error){await removeMedia(asset);throw error}
  }
  if(isApp()){
    const path=await new Promise<string>((resolve,reject)=>{
      const task=uni.downloadFile({url,header,timeout:60000,success:r=>r.statusCode===200?resolve(r.tempFilePath):reject(new Error('结果下载失败。')),fail:()=>reject(new Error('结果下载失败，请稍后重试。'))})
      task.onProgressUpdate(progress=>{if(progress.totalBytesWritten>limit){task.abort();reject(new Error('结果超过大小限制。'))}})
    })
    return persist(()=>persistAppFile(path,'result','试穿结果',info.mime_type,info.size_bytes))
  }
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),60000)
  try{
    const response=await fetch(url,{headers:header,signal:controller.signal,redirect:'error'})
    guard()
    if(!response.ok)throw new ApiError('结果下载失败，请确认访问口令。',response.status)
    if(response.headers.get('content-type')?.split(';')[0]!==info.mime_type||!response.body)throw new Error('结果响应类型不匹配，未保存。')
    const reader=response.body.getReader(),chunks:Uint8Array[]=[]
    let size=0
    try{
      while(true){
        const part=await reader.read();guard();if(part.done)break
        size+=part.value.byteLength
        if(size>limit||size>info.size_bytes){await reader.cancel();throw new Error('结果超过声明的大小，未保存。')}
        chunks.push(new Uint8Array(part.value))
      }
    }finally{reader.releaseLock()}
    if(size!==info.size_bytes)throw new Error('结果下载不完整，请重试。')
    return await persist(()=>saveBlob(new Blob(chunks,{type:info.mime_type}),'result','试穿结果'))
  }catch(e){throw friendlyNetworkError(e)}finally{controller.abort();clearTimeout(timer)}
}
export const MODE_LABELS:Record<TryOnMode,string>={photo_tryon:'照片试穿',video_tryon:'原视频换装',image_to_video:'动态展示'}
export const STATUS_LABELS:Record<string,string>={queued:'排队中',running:'处理中',succeeded:'已完成',failed:'未完成',canceled:'已取消',cancel_requested:'已请求取消',submission_unknown:'提交结果待核对'}
