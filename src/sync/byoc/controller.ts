import { create } from 'zustand'
import { initialNotebook } from '../../data'
import type { ImageAsset,Notebook } from '../../types'
import { attachDirectNotebook,migrateLegacyDirectNotebook,readSyncNotebook,switchDirectSpace,transactDirectNotebook } from '../../store'
import { attachDirect,resolveDirectConflict,resolveDirectConflictVersion } from './model'
import { canonical,clone,connectionKey,decodeConnection,parseConnectionInfo,type ConnectionInfo } from './protocol'
import { DirectRunner } from './engine'
import { bootstrapDirect,checkDirectCredentials,directError,directInvoke,DirectError,joinDirect,nativeDirectTransport,readDirectConnections,saveDirectCredentials } from './client'

export type DirectPhase='unavailable'|'disconnected'|'checking'|'ready'|'initializing'|'preview'|'syncing'|'offline'|'paused'|'error'
export type DirectPreview={local:number;remote:number;images:number;switching:boolean;migration:boolean}
type State={phase:DirectPhase;busy:boolean;appId:string;credentialReady:boolean;connection?:ConnectionInfo;pendingConnection?:ConnectionInfo;connections:ConnectionInfo[];preview?:DirectPreview;error?:{code:string;message:string}}
export type DirectCloudState=State
export const useDirectCloud=create<State>(()=>({phase:'disconnected',busy:false,appId:'',credentialReady:false,connections:[]}))
let active:Promise<void>|undefined,generation=0,runner:DirectRunner|undefined
const getRunner=()=>runner??=new DirectRunner(nativeDirectTransport(),{read:readSyncNotebook,commit:transactDirectNotebook})
const report=(error:unknown)=>{const e=directError(error);useDirectCloud.setState({phase:e.code==='NATIVE_REQUIRED'?'unavailable':e.retryable?'offline':'error',error:{code:e.code,message:e.message},busy:false})}
function action(phase:DirectPhase,work:(check:()=>void)=>Promise<void>):Promise<void>{
  if(active)return active
  const version=++generation,check=()=>{if(version!==generation)throw new DirectError('CANCELLED','操作已取消。')}
  useDirectCloud.setState({phase,busy:true,error:undefined})
  const task=Promise.resolve().then(()=>work(check)).catch(e=>{if(version===generation)report(e)}).finally(()=>{if(version===generation)useDirectCloud.setState({busy:false});if(active===task)active=undefined})
  active=task;return task
}
async function installationId(){return directInvoke<string>('feishu_device_id',{seed:crypto.randomUUID()})}
function switchesSpace(n:Notebook,c:ConnectionInfo){
  const key=connectionKey(c)
  if(n.byoc)return connectionKey(n.byoc.connection)!==key
  // A locator in a detached backup is recovery metadata, not proof of cloud
  // entity identities. Rejoin without publishing the backup as new records.
  return Boolean(n.localByocSpaces?.[key]||n.feishuConnection)
}
async function preview(connection:ConnectionInfo,check:()=>void){
  const id=await installationId();check()
  let scratch:Notebook=attachDirect(clone(initialNotebook),connection,id)
  await new DirectRunner(nativeDirectTransport(),{read:()=>scratch,commit:async build=>{check();scratch=build(scratch)}}).run();check()
  const current=readSyncNotebook(),switching=switchesSpace(current,connection)
  const target=switching?current.localByocSpaces?.[connectionKey(connection)]??initialNotebook:current
  useDirectCloud.setState({phase:'preview',connection,preview:{local:target.items.filter(q=>q.status!=='trashed').length,remote:scratch.items.filter(q=>q.status!=='trashed').length,images:target.items.reduce((n,q)=>n+q.images.length,0),switching,migration:Boolean(current.sync)}})
}
export function checkDirectConnection(appId:string,secret:string){return action('checking',async check=>{
  useDirectCloud.setState({credentialReady:false,appId,connection:useDirectCloud.getState().connection?.appId===appId?useDirectCloud.getState().connection:undefined})
  if(secret.trim())await saveDirectCredentials(appId,secret.trim())
  check();await checkDirectCredentials(appId);check()
  useDirectCloud.setState({credentialReady:true,appId,phase:'ready'})
  const pending=useDirectCloud.getState().pendingConnection
  if(pending&&pending.appId===appId){const connection=parseConnectionInfo(await joinDirect(pending));check();useDirectCloud.setState({connection,pendingConnection:undefined});await preview(connection,check)}
})}
export function createDirectLibrary(){return action('initializing',async check=>{
  const state=useDirectCloud.getState();if(!state.credentialReady)throw new DirectError('CREDENTIALS_MISSING','请先检查自己的飞书应用凭据。')
  const connection=parseConnectionInfo(await bootstrapDirect(state.appId,crypto.randomUUID()));check();useDirectCloud.setState({connection,connections:[...state.connections.filter(c=>connectionKey(c)!==connectionKey(connection)),connection]});await preview(connection,check)
})}
export function joinDirectLibrary(value:unknown){return action('checking',async check=>{
  const connection=typeof value==='string'?decodeConnection(value):parseConnectionInfo(value)
  useDirectCloud.setState({appId:connection.appId,pendingConnection:connection,preview:undefined})
  const status=await directInvoke<{hasSecret:boolean}>('feishu_credential_status',{appId:connection.appId});check()
  if(!status.hasSecret){useDirectCloud.setState({phase:'disconnected',credentialReady:false,connection:undefined});return}
  const verified=parseConnectionInfo(await joinDirect(connection));check();useDirectCloud.setState({connection:verified,pendingConnection:undefined,credentialReady:true});await preview(verified,check)
})}
export function previewDirectSync(){return action('checking',async check=>{const c=useDirectCloud.getState().connection;if(!c)throw new DirectError('CONNECTION_MISSING','请先选择或加入一份题库。');await preview(c,check)})}
export function confirmDirectSync(){return action('syncing',async check=>{
  const state=useDirectCloud.getState();if(!state.connection||!state.preview||!state.credentialReady)throw new DirectError('PREVIEW_REQUIRED','请先检查连接并预览首次同步。')
  const c=parseConnectionInfo(state.connection),deviceId=await installationId();check();const n=readSyncNotebook()
  if(n.sync)await migrateLegacyDirectNotebook(c,deviceId)
  else if(switchesSpace(n,c))await switchDirectSpace(c,deviceId)
  else await attachDirectNotebook(c,deviceId)
  check();await transactDirectNotebook(n=>({...n,byoc:{...n.byoc!,paused:false,error:undefined,retryAt:undefined,retryCount:0}}));check()
  useDirectCloud.setState({preview:undefined});await getRunner().run();check();useDirectCloud.setState({phase:'ready'})
})}
export function refreshDirectCloud(force=false){return action('checking',async check=>{
  const connections=(await readDirectConnections()).map(parseConnectionInfo);check()
  const notebook=readSyncNotebook(),locator=notebook.feishuConnection
  if(locator&&!connections.some(c=>canonical(c)===canonical(locator)))connections.unshift(locator)
  useDirectCloud.setState({connections})
  const c=notebook.byoc?.connection
  if(!c){
    const state=useDirectCloud.getState()
    useDirectCloud.setState({phase:state.preview?'preview':state.credentialReady?'ready':'disconnected',appId:state.appId||locator?.appId||''})
    return
  }
  if(readSyncNotebook().byoc?.paused&&!force){useDirectCloud.setState({connection:c,appId:c.appId,phase:'paused',credentialReady:false});return}
  const status=await directInvoke<{hasSecret:boolean}>('feishu_credential_status',{appId:c.appId});check()
  if(!status.hasSecret){useDirectCloud.setState({connection:undefined,pendingConnection:c,appId:c.appId,phase:'disconnected',credentialReady:false});return}
  const verified=parseConnectionInfo(await joinDirect(c));check();useDirectCloud.setState({connection:verified,appId:verified.appId,phase:'ready',credentialReady:true})
})}
export function syncDirectNow(manual=false){
  const state=useDirectCloud.getState(),notebook=readSyncNotebook()
  if(!state.connection||!state.credentialReady||!notebook.byoc||connectionKey(state.connection)!==connectionKey(notebook.byoc.connection)||notebook.byoc.paused)return Promise.resolve()
  return action('syncing',async check=>{if(manual)await transactDirectNotebook(n=>({...n,byoc:{...n.byoc!,retryAt:undefined,error:undefined}}));check();await getRunner().run();check();const n=readSyncNotebook();useDirectCloud.setState({phase:n.byoc?.paused?'paused':n.byoc?.error?'offline':'ready'})})
}
export async function pauseDirectSync(paused:boolean){
  ++generation;active=undefined
  await transactDirectNotebook(n=>n.byoc?{...n,byoc:{...n.byoc,paused,error:undefined,retryAt:undefined,retryCount:0}}:n)
  useDirectCloud.setState({phase:paused?'paused':'disconnected',busy:false})
  if(!paused){await refreshDirectCloud(true);await syncDirectNow(true)}
}
export async function disconnectDirect(){
  ++generation;active=undefined
  await transactDirectNotebook(n=>n.byoc?{...n,byoc:{...n.byoc,paused:true}}:n)
  useDirectCloud.setState({phase:'disconnected',connection:undefined,pendingConnection:undefined,credentialReady:false,preview:undefined,error:undefined,busy:false})
}
export async function restoreDirectBusinessBackup(restore:()=>Promise<void>){
  const version=++generation
  useDirectCloud.setState({phase:'disconnected',connection:undefined,pendingConnection:undefined,credentialReady:false,preview:undefined,error:undefined,appId:'',busy:true})
  const task=Promise.resolve().then(restore)
  active=task
  try{await task}finally{
    if(active===task)active=undefined
    if(version===generation)await refreshDirectCloud()
  }
}
export function downloadDirectImages(){return action('syncing',async check=>{await getRunner().downloadAll();check();useDirectCloud.setState({phase:'ready'})})}
export async function downloadDirectImage(image:ImageAsset){
  const state=readSyncNotebook().byoc;if(!state)throw new DirectError('NOT_ATTACHED','尚未连接直连题库。')
  if(image.cloudAssetHash){try{await getRunner().downloadOne(image.cloudAssetHash);return}catch(e){report(e);throw directError(e)}}
  const {dataUrl:_,...metadata}=image,hashes=new Set<string>()
  for(const heads of Object.values(state.heads))for(const id of heads)for(const c of state.operations[id].changes)if(c.kind==='question')for(const wire of c.payload.images as Array<Record<string,unknown>>){const {blobHash,mime:__,...body}=wire;if(body.id===image.id&&canonical(body)===canonical(metadata)&&typeof blobHash==='string')hashes.add(blobHash)}
  if(hashes.size!==1)throw new DirectError('IMAGE_VERSION_AMBIGUOUS','图片存在多个版本，请先在飞书同步设置中处理冲突。')
  try{await getRunner().downloadOne([...hashes][0])}catch(e){report(e);throw directError(e)}
}
export function chooseDirectConflict(key:string,choice:'local'|'remote'|'both'){return action('syncing',async check=>{await transactDirectNotebook(n=>resolveDirectConflict(n,key,choice));check();await getRunner().run();check();useDirectCloud.setState({phase:'ready'})})}
export function chooseDirectVersion(key:string,head:string,keepAll=false){return action('syncing',async check=>{await transactDirectNotebook(n=>resolveDirectConflictVersion(n,key,head,keepAll));check();await getRunner().run();check();useDirectCloud.setState({phase:'ready'})})}
export function directDiagnostics(){const n=readSyncNotebook();return {protocol:1,provider:'feishu-direct',phase:useDirectCloud.getState().phase,pending:n.byoc?.outbox.length??0,conflicts:n.byoc?.conflicts.length??0,missingParents:n.byoc?.missingParents.length??0,errorCode:useDirectCloud.getState().error?.code}}
