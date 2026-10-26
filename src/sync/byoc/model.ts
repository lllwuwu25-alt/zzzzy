import type { Notebook, Mistake, Review } from '../../types'
import { initialNotebook } from '../../data'
import { parseNotebookBackup } from '../../lib/notebook'
import { canonical, clone, connectionKey, exact, parseConnectionInfo, record, uuid, type ConnectionInfo } from './protocol'
import { hashJson, packImage, safePayload, type WireImage } from './codec'

export type EntityKind = 'question'|'review'|'taxonomy'|'settings'
export type EntityChange = { kind: EntityKind; id: string; parents: string[]; payload: Record<string,unknown>; deleted?: boolean }
export type DirectOperation = { version: 1; id: string; deviceId: string; sequence: number; changes: EntityChange[]; hash: string }
export type DirectConflict = { key: string; heads: string[] }
export type BlobRef = { hash: string; fileToken: string; mime: string; size: number; recordId: string }
export type DirectState = { version: 1; connection: ConnectionInfo; deviceId: string; sequence: number; paused: boolean; idMap: Record<string,string>; operations: Record<string,DirectOperation>; outbox: DirectOperation[]; heads: Record<string,string[]>; conflicts: DirectConflict[]; missingParents: string[]; assetCache: Record<string,string>; blobRefs: Record<string,BlobRef>; lastSuccess?: string; error?: string; retryAt?: number; retryCount?: number }
export type DirectNotebook = Notebook & { byoc: DirectState }
export const changeKey = (c: Pick<EntityChange,'kind'|'id'>) => `${c.kind}:${c.id}`
const taxId='00000000-0000-4000-8000-000000000001', settingsId='00000000-0000-4000-8000-000000000002'
const placeholder = 'data:image/png;base64,'
export function parseOperation(value: unknown): DirectOperation {
  exact(value,['version','id','deviceId','sequence','changes','hash'])
  if (value.version!==1 || !uuid(value.id) || typeof value.deviceId!=='string' || !value.deviceId || value.deviceId.length>128 || !Number.isSafeInteger(value.sequence) || Number(value.sequence)<1 || !Array.isArray(value.changes) || !value.changes.length || value.changes.length>10000 || typeof value.hash!=='string') throw Error('DIRECT_INVALID_OPERATION')
  const keys = new Set<string>()
  for (const c of value.changes) {
    exact(c,['kind','id','parents','payload','deleted'])
    if (!['question','review','taxonomy','settings'].includes(String(c.kind)) || !uuid(c.id) || !Array.isArray(c.parents) || c.parents.some(p=>!uuid(p)) || new Set(c.parents).size!==c.parents.length || !record(c.payload) || (c.deleted!==undefined && typeof c.deleted!=='boolean')) throw Error('DIRECT_INVALID_OPERATION')
    const key=`${c.kind}:${c.id}`; if(keys.has(key)) throw Error('DIRECT_DUPLICATE_CHANGE'); keys.add(key)
    safePayload(c.payload)
    validateBusiness(c.kind as EntityKind,c.payload)
  }
  const {hash,...body}=value
  if(hashJson(body)!==hash) throw Error('DIRECT_OPERATION_HASH_MISMATCH')
  return clone(value) as DirectOperation
}
function validateBusiness(kind:EntityKind,p:Record<string,unknown>):void {
  if(kind==='question') {
    if(!Array.isArray(p.images))throw Error('DIRECT_INVALID_QUESTION')
    const images=p.images.map(i=>{
      exact(i,['id','name','rotation','crop','annotations','editorVersion','sourceWidth','sourceHeight','recognizedText','recognizedAt','blobHash','mime'])
      if(typeof i.blobHash!=='string' || !/^[a-f0-9]{64}$/.test(i.blobHash) || typeof i.mime!=='string' || !/^image\/(png|jpeg|webp|gif|bmp)$/.test(i.mime))throw Error('DIRECT_INVALID_IMAGE')
      return {...i,dataUrl:placeholder}
    })
    parseNotebookBackup({...clone(initialNotebook),items:[{...p,images}]})
  } else if(kind==='review') {
    if(!uuid(p.questionEntityId))throw Error('DIRECT_INVALID_REVIEW')
    parseNotebookBackup({...clone(initialNotebook),reviews:[{...p,mistakeId:p.questionEntityId}]})
  } else if(kind==='taxonomy')parseNotebookBackup({...clone(initialNotebook),taxonomy:p})
  else parseNotebookBackup({...clone(initialNotebook),reviewSettings:p})
}
function idFor(s: DirectState, kind: EntityKind, id: string): string { return s.idMap[`${kind}:${id}`] ??= crypto.randomUUID() }
function localFor(s: DirectState, kind: EntityKind, id: string, hint: string): string {
  const key=Object.keys(s.idMap).find(k=>k.startsWith(`${kind}:`) && s.idMap[k]===id)
  if(key) return key.slice(kind.length+1)
  const local=s.idMap[`${kind}:${hint}`]===undefined ? hint : id; s.idMap[`${kind}:${local}`]=id; return local
}
function snapshot(n: Notebook, s: DirectState): EntityChange[] {
  const changes: EntityChange[]=[]
  for(const q of n.items) idFor(s,'question',q.id)
  for(const q of n.items) {
    const images=q.images.map(image=> {
      if(image.dataUrl===placeholder) {
        const key=`question:${idFor(s,'question',q.id)}`
        const old=(s.heads[key]??[]).flatMap(id=>s.operations[id].changes).filter(c=>changeKey(c)===key).flatMap(c=>Array.isArray(c.payload.images)?c.payload.images:[]).find(i=>record(i) && i.id===image.id && typeof i.blobHash==='string' && (!image.cloudAssetHash||i.blobHash===image.cloudAssetHash))
        if(!record(old)) throw Error('DIRECT_IMAGE_MISSING')
        const {dataUrl:_,cloudAssetHash:__,...metadata}=clone(image);return {...metadata,blobHash:old.blobHash,mime:old.mime} as WireImage
      }
      const packed=packImage(image); s.assetCache[packed.blobHash]=image.dataUrl; return packed
    })
    const { images: _, ...body }=q
    changes.push({kind:'question',id:idFor(s,'question',q.id),parents:[],payload:{...body,images}})
  }
  for(const r of n.reviews) { const {mistakeId,...body}=r; changes.push({kind:'review',id:idFor(s,'review',r.id),parents:[],payload:{...body,questionEntityId:idFor(s,'question',mistakeId)}}) }
  if(n.taxonomy.exams.length) changes.push({kind:'taxonomy',id:taxId,parents:[],payload:clone(n.taxonomy)})
  if(n.items.length || n.reviews.length || canonical(n.reviewSettings)!==canonical(initialNotebook.reviewSettings)) changes.push({kind:'settings',id:settingsId,parents:[],payload:clone(n.reviewSettings)})
  return changes
}
function addOperation(n: DirectNotebook, changes: EntityChange[]): DirectNotebook {
  if(!changes.length) return n
  const s=n.byoc
  const body={version:1 as const,id:crypto.randomUUID(),deviceId:s.deviceId,sequence:++s.sequence,changes:changes.map(c=>({...c,parents:c.parents.length?c.parents:[...(s.heads[changeKey(c)]??[])]}))}
  const op=parseOperation({...body,hash:hashJson(body)})
  s.outbox.push(op); s.operations[op.id]=op
  return rebuild(n)
}
export function attachDirect(notebook: Notebook, connection: ConnectionInfo, deviceId: string): DirectNotebook {
  const current=(notebook as DirectNotebook).byoc
  if(current) { if(connectionKey(current.connection)!==connectionKey(connection)) throw Error('DIRECT_SCOPE_MISMATCH'); return {...clone(notebook),byoc:{...clone(current),deviceId}} }
  if(!deviceId || deviceId.length>128) throw Error('DIRECT_INVALID_DEVICE')
  if(notebook.sync) throw Error('DIRECT_LEGACY_MIGRATION_REQUIRED')
  const n={...clone(notebook),byoc:{version:1 as const,connection:parseConnectionInfo(connection),deviceId,sequence:0,paused:false,idMap:{},operations:{},outbox:[],heads:{},conflicts:[],missingParents:[],assetCache:{},blobRefs:{}}} as DirectNotebook
  return addOperation(n,snapshot(n,n.byoc))
}
export function prepareDirectCommit(previous: Notebook, next: Notebook): DirectNotebook {
  const p=previous as DirectNotebook; if(!p.byoc) throw Error('DIRECT_NOT_ATTACHED')
  const n={...clone(next),byoc:clone(p.byoc)} as DirectNotebook
  const old=snapshot(p,clone(p.byoc)), desired=snapshot(n,n.byoc), changes:EntityChange[]=[]
  for(const d of desired) {
    const before=old.find(c=>changeKey(c)===changeKey(d))
    if(before && canonical(before.payload)===canonical(d.payload)) continue
    if(before && d.kind==='review')throw Error('DIRECT_REVIEW_IMMUTABLE')
    if(n.byoc.conflicts.some(c=>c.key===changeKey(d))) throw Error('DIRECT_RESOLVE_FIRST')
    changes.push(d)
  }
  for(const before of old) if(!desired.some(c=>changeKey(c)===changeKey(before))) changes.push({...before,deleted:true})
  n.byoc.lastSuccess=undefined
  return addOperation(n,changes)
}
export function mergeDirectOperations(notebook: Notebook, incoming: DirectOperation[]): DirectNotebook {
  const n=clone(notebook) as DirectNotebook; if(!n.byoc) throw Error('DIRECT_NOT_ATTACHED')
  for(const value of incoming) {
    const op=parseOperation(value), old=n.byoc.operations[op.id]
    if(old && old.hash!==op.hash) throw Error('DIRECT_OPERATION_ID_COLLISION')
    n.byoc.operations[op.id]=op
    n.byoc.outbox=n.byoc.outbox.filter(p=>p.id!==op.id)
  }
  return rebuild(n)
}
function rebuild(n: DirectNotebook): DirectNotebook {
  const s=n.byoc, available=new Set<string>(), missing=new Set<string>(), degrees:Record<string,number>={}, children:Record<string,string[]>={}, facts:Record<string,string>={}
  for(const op of Object.values(s.operations)) {
    const parents=new Set<string>()
    for(const c of op.changes) {
      if(c.kind==='review') {const text=canonical(c.payload);if(facts[c.id] && facts[c.id]!==text)throw Error('DIRECT_REVIEW_IMMUTABLE');facts[c.id]=text}
      for(const parent of c.parents) {
        parents.add(parent)
        if(!s.operations[parent])missing.add(parent)
        else if(!s.operations[parent].changes.some(p=>changeKey(p)===changeKey(c)))throw Error('DIRECT_INVALID_PARENT')
      }
    }
    degrees[op.id]=parents.size
    for(const p of parents)(children[p]??=[]).push(op.id)
  }
  const queue=Object.keys(degrees).filter(id=>degrees[id]===0)
  for(let i=0;i<queue.length;i++){const id=queue[i];available.add(id);for(const child of children[id]??[])if(--degrees[child]===0)queue.push(child)}
  if(!missing.size && available.size!==Object.keys(s.operations).length)throw Error('DIRECT_OPERATION_CYCLE')
  s.missingParents=[...missing].sort()
  const candidates:Record<string,Set<string>>={}, removed:Record<string,Set<string>>={}
  for(const id of available) for(const c of s.operations[id].changes) { const key=changeKey(c); (candidates[key]??=new Set()).add(id); for(const p of c.parents) (removed[key]??=new Set()).add(p) }
  s.heads={}; s.conflicts=[]
  for(const key of Object.keys(candidates).sort()) {
    const heads=[...candidates[key]].filter(id=>!removed[key]?.has(id)).sort();s.heads[key]=heads
    if(heads.length>1) { s.conflicts.push({key,heads});continue }
    if(!heads.length)continue
    const c=s.operations[heads[0]].changes.find(c=>changeKey(c)===key)!
    applyChange(n,c)
  }
  return n
}
function applyChange(n: DirectNotebook,c: EntityChange): void {
  const p=clone(c.payload), s=n.byoc
  if(c.kind==='question') {
    const id=localFor(s,'question',c.id,String(p.id??c.id))
    const images=(p.images as WireImage[]).map(image=>{const {blobHash,mime:_,...metadata}=image;return {...metadata,cloudAssetHash:blobHash,dataUrl:s.assetCache[blobHash]??placeholder}})
    const q={...p,id,images} as Mistake
    if(c.deleted) { q.status='trashed';q.deletedAt=q.deletedAt??q.updatedAt }
    const index=n.items.findIndex(q=>q.id===id); if(index<0)n.items.push(q);else n.items[index]=q
  } else if(c.kind==='review') {
    const id=localFor(s,'review',c.id,String(p.id??c.id));n.reviews=n.reviews.filter(r=>r.id!==id)
    if(!c.deleted) { const {questionEntityId,...body}=p;n.reviews.push({...body,id,mistakeId:localFor(s,'question',String(questionEntityId),String(questionEntityId))} as Review) }
  } else if(c.kind==='taxonomy') n.taxonomy=c.deleted?{exams:[]}:p as Notebook['taxonomy']
  else n.reviewSettings=c.deleted?clone(initialNotebook.reviewSettings):p as Notebook['reviewSettings']
}
export function conflictVersions(n: Notebook,key:string): Array<{head:string;change:EntityChange}> {
  const s=(n as DirectNotebook).byoc;return (s.heads[key]??[]).map(head=>({head,change:s.operations[head].changes.find(c=>changeKey(c)===key)!}))
}
export function resolveDirectConflict(notebook: Notebook,key:string,choice:'local'|'remote'|'both'): DirectNotebook {
  const n=clone(notebook) as DirectNotebook, versions=conflictVersions(n,key)
  if(versions.length<2)throw Error('DIRECT_CONFLICT_MISSING')
  if(choice==='both' && versions[0].change.kind!=='question')throw Error('DIRECT_CANNOT_DUPLICATE')
  const local=snapshot(n,n.byoc).find(c=>changeKey(c)===key)
  const localVersion=versions.find(v=>canonical(v.change.payload)===canonical(local?.payload))??versions[0]
  const remoteVersion=versions.find(v=>v.head!==localVersion.head)!
  const selected=choice==='remote'?remoteVersion:localVersion
  return resolveDirectConflictVersion(n,key,selected.head,choice==='both')
}
export function resolveDirectConflictVersion(notebook:Notebook,key:string,head:string,keepAll=false):DirectNotebook {
  const n=clone(notebook) as DirectNotebook,versions=conflictVersions(n,key),selected=versions.find(v=>v.head===head)
  if(versions.length<2||!selected)throw Error('DIRECT_CONFLICT_MISSING')
  if(keepAll&&selected.change.kind!=='question')throw Error('DIRECT_CANNOT_DUPLICATE')
  const changes=[{...clone(selected.change),parents:versions.map(v=>v.head)}]
  if(keepAll) {
    for(const version of versions.filter(v=>v.head!==selected.head)){const copy=clone(version.change);copy.id=crypto.randomUUID();copy.parents=[];copy.payload.id=crypto.randomUUID();changes.push(copy)}
  }
  return addOperation(n,changes)
}
export function validateDirectState(value: unknown): DirectState {
  exact(value,['version','connection','deviceId','sequence','paused','idMap','operations','outbox','heads','conflicts','missingParents','assetCache','blobRefs','lastSuccess','error','retryAt','retryCount'])
  if(!record(value) || value.version!==1 || !record(value.operations) || !Array.isArray(value.outbox) || !record(value.assetCache) || !record(value.blobRefs) || !record(value.idMap) || !Number.isSafeInteger(value.sequence) || typeof value.deviceId!=='string' || typeof value.paused!=='boolean')throw Error('DIRECT_INVALID_STATE')
  if(!record(value.heads)||!Array.isArray(value.conflicts)||!Array.isArray(value.missingParents)||value.missingParents.some(id=>!uuid(id)))throw Error('DIRECT_INVALID_STATE')
  for(const heads of Object.values(value.heads))if(!Array.isArray(heads)||heads.some(id=>!uuid(id)))throw Error('DIRECT_INVALID_STATE')
  for(const c of value.conflicts)if(!record(c)||typeof c.key!=='string'||!Array.isArray(c.heads)||c.heads.some(id=>!uuid(id)))throw Error('DIRECT_INVALID_STATE')
  for(const id of Object.values(value.idMap))if(!uuid(id))throw Error('DIRECT_INVALID_STATE')
  for(const [hash,data] of Object.entries(value.assetCache))if(!/^[a-f0-9]{64}$/.test(hash)||typeof data!=='string'||!/^data:image\/(png|jpeg|jpg|webp|gif|bmp);base64,/.test(data))throw Error('DIRECT_INVALID_STATE')
  for(const [hash,ref] of Object.entries(value.blobRefs))if(!record(ref)||ref.hash!==hash||!/^[a-f0-9]{64}$/.test(hash)||typeof ref.fileToken!=='string'||typeof ref.recordId!=='string'||typeof ref.mime!=='string'||!Number.isSafeInteger(ref.size)||Number(ref.size)>25*1024*1024)throw Error('DIRECT_INVALID_STATE')
  parseConnectionInfo(value.connection)
  for(const [id,op] of Object.entries(value.operations)) if(parseOperation(op).id!==id)throw Error('DIRECT_INVALID_STATE')
  for(const op of value.outbox){const parsed=parseOperation(op);if((value.operations[parsed.id] as DirectOperation|undefined)?.hash!==parsed.hash)throw Error('DIRECT_INVALID_STATE')}
  return rebuild({...clone(initialNotebook),byoc:clone(value) as DirectState}).byoc
}
