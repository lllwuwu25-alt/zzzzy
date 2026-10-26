import type { Notebook } from '../../types'
import { clone,connectionKey,exact,identifier,record,uuid,type ConnectionInfo } from './protocol'
import { imageBytes,sha256 } from './codec'
import { mergeDirectOperations,parseOperation,type BlobRef,type DirectNotebook,type DirectOperation } from './model'
import { DirectError,directError } from './client'

export type DirectRow={kind:'blob'|'operation';id:string;hash:string;reference:BlobRef}
export type DirectPage={rows:DirectRow[];hasMore:boolean;pageToken?:string|null}
export type DirectTransport={scan:(c:ConnectionInfo,pageToken?:string)=>Promise<DirectPage>;upload:(c:ConnectionInfo,hash:string,dataUrl:string)=>Promise<BlobRef>;append:(c:ConnectionInfo,op:DirectOperation)=>Promise<{id:string}>;download:(c:ConnectionInfo,ref:BlobRef)=>Promise<{dataBase64:string;mime:string;hash:string}>}
type Storage={read:()=>Notebook;commit:(build:(n:Notebook)=>Notebook)=>Promise<void>}
const hashPattern=/^[a-f0-9]{64}$/
const digestBytes=async(bytes:Uint8Array)=>[...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes as Uint8Array<ArrayBuffer>))].map(v=>v.toString(16).padStart(2,'0')).join('')
export function parseBlobRef(value:unknown):BlobRef {
  exact(value,['hash','fileToken','recordId','mime','size'])
  if(typeof value.hash!=='string'||!hashPattern.test(value.hash)||!identifier(value.fileToken)||!identifier(value.recordId)||!Number.isSafeInteger(value.size)||Number(value.size)<1||Number(value.size)>25*1024*1024||!['application/json','image/png','image/jpeg','image/webp','image/gif','image/bmp'].includes(String(value.mime)))throw new DirectError('BLOB_INVALID','附件定位数据损坏，未覆盖本地资料。')
  return clone(value) as BlobRef
}
export function requiredImageHashes(n:Notebook):Map<string,string>{
  const hashes=new Map<string,string>()
  for(const op of Object.values(n.byoc?.operations??{}))for(const c of op.changes)if(c.kind==='question')for(const image of c.payload.images as Array<{blobHash:string;mime:string}>)hashes.set(image.blobHash,image.mime)
  return hashes
}
export class DirectRunner {
  private running?:Promise<void>
  constructor(private transport:DirectTransport,private storage:Storage){}
  run():Promise<void>{return this.running??=this.cycle().finally(()=>{this.running=undefined})}
  private scope(){const s=this.storage.read().byoc;if(!s)throw new DirectError('NOT_ATTACHED','请先连接自己的飞书题库。');return {key:connectionKey(s.connection),connection:clone(s.connection)}}
  private guard(key:string){if(!this.storage.read().byoc||connectionKey(this.storage.read().byoc!.connection)!==key)throw new DirectError('SCOPE_CHANGED','题库已切换；原连接的资料和队列不会写入新题库。')}
  private async commit(key:string,build:(n:DirectNotebook)=>Notebook){await this.storage.commit(n=>{if(!n.byoc||connectionKey(n.byoc.connection)!==key)throw new DirectError('SCOPE_CHANGED','题库已切换，停止应用旧连接的响应。');return build(n as DirectNotebook)})}
  private async bytes(connection:ConnectionInfo,ref:BlobRef,key:string):Promise<Uint8Array>{
    this.guard(key);parseBlobRef(ref)
    const data=await this.transport.download(connection,ref);this.guard(key)
    if(data.dataBase64.length>Math.ceil(25*1024*1024/3)*4)throw new DirectError('BLOB_TOO_LARGE','附件超过安全下载上限。')
    let bytes:Uint8Array
    try{const binary=atob(data.dataBase64);bytes=new Uint8Array(binary.length);for(let i=0;i<binary.length;i++)bytes[i]=binary.charCodeAt(i)}catch{throw new DirectError('BLOB_HASH_MISMATCH','下载编码或完整性校验失败，未替换本机图片。')}
    if(bytes.length!==ref.size||await digestBytes(bytes)!==ref.hash||data.hash!==ref.hash||data.mime!==ref.mime)throw new DirectError('BLOB_HASH_MISMATCH','下载附件校验失败，未替换本机图片或编辑数据。')
    return bytes
  }
  private async scan(connection:ConnectionInfo,key:string):Promise<{operations:Set<string>;blobs:Set<string>}>{
    const seenPages=new Set<string>(),seenOps=new Map<string,string>(),refs:Record<string,BlobRef>={},incoming:DirectOperation[]=[]
    let pageToken:string|undefined,count=0
    do{
      this.guard(key);const page=await this.transport.scan(connection,pageToken);this.guard(key)
      if(!Array.isArray(page.rows)||typeof page.hasMore!=='boolean')throw new DirectError('PAGINATION_INVALID','飞书分页响应不完整。')
      count+=page.rows.length;if(count>50000)throw new DirectError('SCAN_LIMIT','题库超过单轮安全扫描上限，请保留本机资料并联系支持。')
      for(const row of page.rows){
        if(!record(row)||!['blob','operation'].includes(row.kind)||!hashPattern.test(row.hash))throw new DirectError('REMOTE_RECORD_INVALID','云端操作记录无效。')
        const ref=parseBlobRef(row.reference)
        if(row.kind==='blob'){
          if(row.id!==ref.hash||row.hash!==ref.hash)throw new DirectError('BLOB_COLLISION','云端附件标识冲突。')
          if(refs[row.id]&&(refs[row.id].mime!==ref.mime||refs[row.id].size!==ref.size))throw new DirectError('BLOB_COLLISION','相同附件标识对应不同元数据。')
          refs[row.id]??=ref;continue
        }
        if(!uuid(row.id)||ref.mime!=='application/json'||(seenOps.has(row.id)&&seenOps.get(row.id)!==row.hash))throw new DirectError('OPERATION_COLLISION','云端存在损坏或相互冲突的操作记录。')
        if(seenOps.has(row.id))continue
        seenOps.set(row.id,row.hash)
        const known=this.storage.read().byoc!.operations[row.id]
        if(known){if(known.hash!==row.hash)throw new DirectError('OPERATION_COLLISION','同一操作存在不同版本，已停止同步。');incoming.push(known);continue}
        const bytes=await this.bytes(connection,ref,key)
        let envelope:unknown
        try{envelope=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes))}catch{throw new DirectError('OPERATION_INVALID','云端编辑数据无法解析，未覆盖本机题目。')}
        exact(envelope,['body','hash'])
        if(typeof envelope.body!=='string'||envelope.hash!==row.hash||sha256(new TextEncoder().encode(envelope.body))!==row.hash)throw new DirectError('OPERATION_INVALID','云端操作内容校验失败。')
        const op=parseOperation({...JSON.parse(envelope.body),hash:envelope.hash})
        if(op.id!==row.id)throw new DirectError('OPERATION_INVALID','操作正文与索引标识不一致。')
        incoming.push(op)
      }
      if(!page.hasMore)break
      if(typeof page.pageToken!=='string'||!page.pageToken||page.pageToken.length>4096||seenPages.has(page.pageToken))throw new DirectError('PAGINATION_INVALID','飞书分页重复或缺失，未标记同步完成。')
      seenPages.add(page.pageToken);pageToken=page.pageToken
    }while(true)
    await this.commit(key,n=>{const next=mergeDirectOperations(n,incoming);next.byoc.blobRefs=refs;return next})
    return {operations:new Set(seenOps.keys()),blobs:new Set(Object.keys(refs))}
  }
  private async cycle(){
    const start=this.storage.read().byoc;if(!start||start.paused||(start.retryAt&&start.retryAt>Date.now()))return
    const {key,connection}=this.scope()
    try{
      const published=(await this.scan(connection,key)).operations
      for(let i=0;i<200;i++){
        this.guard(key);const state=this.storage.read().byoc!;if(state.paused)return
        const op=state.outbox.find(o=>o.changes.every(c=>c.parents.every(p=>published.has(p))))
        if(!op)break
        const required=new Set(op.changes.flatMap(c=>c.kind==='question'?(c.payload.images as Array<{blobHash:string}>).map(i=>i.blobHash):[]))
        for(const hash of required){
          const current=this.storage.read().byoc!
          if(current.blobRefs[hash])continue
          const original=current.assetCache[hash];if(!original)throw new DirectError('ORIGINAL_MISSING','这张原图尚未下载或已丢失。请先下载云端图片或从本机备份恢复。')
          const data=imageBytes(original);if(await digestBytes(data.bytes)!==hash)throw new DirectError('BLOB_HASH_MISMATCH','本地原图校验失败，已停止上传。')
          this.guard(key);const ref=parseBlobRef(await this.transport.upload(connection,hash,original));this.guard(key)
          if(ref.hash!==hash||ref.mime!==data.mime||ref.size!==data.bytes.length)throw new DirectError('BLOB_HASH_MISMATCH','飞书图片回执不匹配，未标记上传成功。')
          await this.commit(key,n=>({...n,byoc:{...n.byoc,blobRefs:{...n.byoc.blobRefs,[hash]:ref}}}))
        }
        this.guard(key);const result=await this.transport.append(connection,op);this.guard(key)
        if(result.id!==op.id)throw new DirectError('ACK_INCOMPLETE','飞书没有确认这条操作，稍后将重新核对。',true)
        await this.commit(key,n=>mergeDirectOperations(n,[op]));published.add(op.id)
      }
      const finalSeen=await this.scan(connection,key),current=this.storage.read().byoc!
      const missing=Object.keys(current.operations).some(id=>!finalSeen.operations.has(id))
      if(missing&&!current.outbox.length)throw new DirectError('HISTORY_PENDING','云端历史尚未完全可见或有记录缺失；本地内容保留，稍后重新核对。',true)
      if(!current.outbox.length&&[...requiredImageHashes(this.storage.read()).keys()].some(hash=>!finalSeen.blobs.has(hash)))throw new DirectError('BLOB_MISSING','云端缺少原图记录，不能标为同步完成。请用仍保存完整原图的设备或备份恢复。')
      await this.commit(key,n=>({...n,byoc:{...n.byoc,error:undefined,retryCount:0,retryAt:undefined,...(!n.byoc.outbox.length&&!n.byoc.conflicts.length&&!n.byoc.missingParents.length?{lastSuccess:new Date().toISOString()}:{lastSuccess:undefined})}}))
    }catch(caught){
      const error=directError(caught)
      if(this.storage.read().byoc&&connectionKey(this.storage.read().byoc!.connection)===key)await this.commit(key,n=>{const count=(n.byoc.retryCount??0)+1;return {...n,byoc:{...n.byoc,lastSuccess:undefined,error:error.message,retryCount:count,retryAt:error.retryable?Date.now()+Math.max((error.retryAfter??0)*1000,Math.min(300000,1000*2**Math.min(count,8))):undefined,paused:!error.retryable||count>=8}}}).catch(()=>undefined)
      throw error
    }
  }
  async downloadAll(){
    const {key,connection}=this.scope(),required=requiredImageHashes(this.storage.read())
    let pending:Record<string,string>={},pendingBytes=0
    const flush=async()=>{
      if(!Object.keys(pending).length)return
      const completed=pending
      await this.commit(key,n=>mergeDirectOperations({...n,byoc:{...n.byoc,assetCache:{...n.byoc.assetCache,...completed}}},[]))
      pending={};pendingBytes=0
    }
    try{
      for(const [hash,mime] of required){
        this.guard(key);const state=this.storage.read().byoc!
        if(state.assetCache[hash])continue
        const ref=state.blobRefs[hash]
        if(!ref||ref.mime!==mime)throw new DirectError('BLOB_MISSING','云端原图记录缺失，请重新同步或从备份恢复。')
        if(pendingBytes+ref.size>8*1024*1024)await flush()
        pending[hash]=await this.original(connection,ref,key);pendingBytes+=ref.size
        if(Object.keys(pending).length>=10||pendingBytes>=8*1024*1024)await flush()
      }
      await flush()
    }catch(error){await flush();throw error}
  }
  private async original(connection:ConnectionInfo,ref:BlobRef,key:string){
    const bytes=await this.bytes(connection,ref,key)
    let binary='';for(let i=0;i<bytes.length;i+=16384)binary+=String.fromCharCode(...bytes.subarray(i,i+16384))
    return `data:${ref.mime};base64,${btoa(binary)}`
  }
  async downloadOne(hash:string){
    const {key,connection}=this.scope(),state=this.storage.read().byoc!,mime=requiredImageHashes(this.storage.read()).get(hash)
    if(!mime)throw new DirectError('BLOB_MISSING','当前题库未引用这张原图。')
    if(state.assetCache[hash])return
    const ref=state.blobRefs[hash];if(!ref||ref.mime!==mime)throw new DirectError('BLOB_MISSING','云端原图记录缺失，请重新同步或从备份恢复。')
    const dataUrl=await this.original(connection,ref,key)
    await this.commit(key,n=>mergeDirectOperations({...n,byoc:{...n.byoc,assetCache:{...n.byoc.assetCache,[hash]:dataUrl}}},[]))
  }
}
