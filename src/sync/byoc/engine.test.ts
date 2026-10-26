import { describe,expect,it } from 'vitest'
import { initialNotebook } from '../../data'
import type { Notebook } from '../../types'
import { attachDirect, type BlobRef, type DirectOperation } from './model'
import { canonical } from './protocol'
import { sha256,imageBytes } from './codec'
import { DirectRunner, type DirectTransport, type DirectRow } from './engine'
import { DirectError } from './client'
const c={version:1 as const,region:'feishu-cn' as const,appId:'cli_example123',libraryId:'11111111-1111-4111-8111-111111111111',appToken:'bascnExample123',tables:{operations:'tblOperations123',manifest:'tblManifest123'}}
const png='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+kzxkAAAAASUVORK5CYII='
function source(){return attachDirect({...structuredClone(initialNotebook),items:[{id:'question',status:'ready',exam:'',subject:'',chapter:'',question:'识别后的题干',questionType:'short-answer',answer:'答案',cause:'',note:'长'.repeat(20000),tags:[],images:[{id:'image',name:'原图',dataUrl:png,rotation:90,annotations:[{id:'mask',tool:'mask',color:'#000',width:2,points:[1,2,3,4]}],crop:{x:0,y:0,width:1,height:1},editorVersion:2}],createdAt:'2026-01-01',updatedAt:'2026-01-01',schedule:{due:'2026-01-01',stability:1,difficulty:5,reps:0,lapses:0}}]},c,'device-a')}
class MemoryFeishu implements DirectTransport {
  rows:DirectRow[]=[];files=new Map<string,{dataBase64:string;mime:string;hash:string}>();appends=0;uploads=0;loseAck=false;loop=false;corruptDownload=false
  async scan(){return {rows:structuredClone(this.rows),hasMore:this.loop,pageToken:this.loop?'same':undefined}}
  async upload(_c:unknown,hash:string,dataUrl:string){this.uploads++;const data=imageBytes(dataUrl);const ref={hash,fileToken:`box${hash}`,recordId:`rec${hash}`,mime:data.mime,size:data.bytes.length};this.files.set(ref.fileToken,{dataBase64:data.base64,mime:data.mime,hash});this.rows.push({kind:'blob',id:hash,hash,reference:ref});return ref}
  async append(_c:unknown,op:DirectOperation){
    this.appends++;const {hash,...body}=op;const bytes=new TextEncoder().encode(JSON.stringify({body:canonical(body),hash})),blobHash=sha256(bytes)
    const ref:BlobRef={hash:blobHash,fileToken:`box${op.id.replaceAll('-','')}`,recordId:`rec${op.id.replaceAll('-','')}`,mime:'application/json',size:bytes.length}
    this.files.set(ref.fileToken,{dataBase64:btoa(String.fromCharCode(...bytes)),mime:ref.mime,hash:blobHash});this.rows.push({kind:'operation',id:op.id,hash,reference:ref})
    if(this.loseAck){this.loseAck=false;throw new DirectError('OUTCOME_UNKNOWN','响应丢失',true)}
    return {id:op.id}
  }
  async download(_c:unknown,ref:BlobRef){const file=this.files.get(ref.fileToken);if(!file)throw new DirectError('BLOB_MISSING','缺少附件');return this.corruptDownload?{...file,dataBase64:'YWJj'}:file}
}
const storage=(value:Notebook)=>{let notebook=structuredClone(value);return {read:()=>notebook,commit:async(build:(n:Notebook)=>Notebook)=>{notebook=build(notebook)}}}
describe('native-direct sync loop',()=>{
  it('publishes original before operation, preserves large editable data and downloads on another device',async()=>{
    const server=new MemoryFeishu(),a=storage(source()),runner=new DirectRunner(server,a)
    await runner.run();expect(a.read().byoc?.outbox).toHaveLength(0);expect(a.read().byoc?.lastSuccess).toBeDefined();expect(server.uploads).toBe(1)
    const b=storage(attachDirect(structuredClone(initialNotebook),c,'device-b')),second=new DirectRunner(server,b)
    await second.run();expect(b.read().items[0].note.length).toBe(20000)
    await second.downloadAll();expect(b.read().items[0].images[0].dataUrl).toBe(png);expect(b.read().items[0].images[0].rotation).toBe(90);expect(b.read().items[0].images[0].annotations[0].tool).toBe('mask')
    await runner.run();expect(server.appends).toBe(1)
  })
  it('reconciles a successful write with lost acknowledgement without duplicate publication',async()=>{
    const server=new MemoryFeishu();server.loseAck=true;const state=storage(source()),runner=new DirectRunner(server,state)
    await expect(runner.run()).rejects.toMatchObject({code:'OUTCOME_UNKNOWN'});expect(state.read().byoc?.outbox).toHaveLength(1)
    await state.commit(n=>({...n,byoc:{...n.byoc!,retryAt:undefined}}));await runner.run()
    expect(server.appends).toBe(1);expect(state.read().byoc?.outbox).toHaveLength(0)
  })
  it('rejects repeated pagination and does not show synchronization success',async()=>{
    const server=new MemoryFeishu();server.loop=true;const state=storage(source())
    await expect(new DirectRunner(server,state).run()).rejects.toMatchObject({code:'PAGINATION_INVALID'});expect(state.read().byoc?.lastSuccess).toBeUndefined()
  })
  it('stops late responses from crossing connection scopes',async()=>{
    const server=new MemoryFeishu(),state=storage(source());const scan=server.scan.bind(server);let switched=false
    server.scan=async()=>{if(!switched){switched=true;await state.commit(n=>({...n,byoc:{...n.byoc!,connection:{...c,appToken:'bascnOther'}}}))}return scan()}
    await expect(new DirectRunner(server,state).run()).rejects.toMatchObject({code:'SCOPE_CHANGED'});expect(server.appends).toBe(0);expect(state.read().byoc?.connection.appToken).toBe('bascnOther')
  })
  it('does not replace images with corrupt downloaded bytes',async()=>{
    const server=new MemoryFeishu(),a=storage(source());await new DirectRunner(server,a).run()
    const b=storage(attachDirect(structuredClone(initialNotebook),c,'device-b')),runner=new DirectRunner(server,b);await runner.run();server.corruptDownload=true
    await expect(runner.downloadAll()).rejects.toMatchObject({code:'BLOB_HASH_MISMATCH'});expect(b.read().items[0].images[0].dataUrl).toBe('data:image/png;base64,')
  })
  it('can fetch a specific original without downloading unrelated images',async()=>{
    const server=new MemoryFeishu(),a=storage(source());await new DirectRunner(server,a).run()
    const b=storage(attachDirect(structuredClone(initialNotebook),c,'device-b')),runner=new DirectRunner(server,b);await runner.run()
    const hash=(Object.values(b.read().byoc!.operations).flatMap(op=>op.changes).find(c=>c.kind==='question')!.payload.images as Array<{blobHash:string}>)[0].blobHash
    await runner.downloadOne(hash);expect(b.read().items[0].images[0].dataUrl).toBe(png)
  })
  it('does not report success when an operation references an absent image registry row',async()=>{
    const server=new MemoryFeishu(),a=storage(source());await new DirectRunner(server,a).run();server.rows=server.rows.filter(r=>r.kind==='operation')
    const b=storage(attachDirect(structuredClone(initialNotebook),c,'device-b'))
    await expect(new DirectRunner(server,b).run()).rejects.toMatchObject({code:'BLOB_MISSING'});expect(b.read().byoc?.lastSuccess).toBeUndefined()
  })
  it('recovers after local acknowledgement persistence fails without republishing the operation',async()=>{
    const server=new MemoryFeishu();let notebook:Notebook=source(),fail=true
    const state={read:()=>notebook,commit:async(build:(n:Notebook)=>Notebook)=>{const next=build(notebook);if(fail&&notebook.byoc!.outbox.length&&!next.byoc!.outbox.length){fail=false;throw Error('disk-full')}notebook=next}}
    const runner=new DirectRunner(server,state);await expect(runner.run()).rejects.toBeDefined();expect(state.read().byoc?.outbox).toHaveLength(1)
    await state.commit(n=>({...n,byoc:{...n.byoc!,paused:false,retryAt:undefined}}));await runner.run();expect(server.appends).toBe(1);expect(state.read().byoc?.outbox).toHaveLength(0)
  })
  it('uploads and restores an original larger than the retired 20 MiB gateway limit',async()=>{
    const data=new Uint8Array(21*1024*1024);data.set(imageBytes(png).bytes)
    let binary='';for(let i=0;i<data.length;i+=16384)binary+=String.fromCharCode(...data.subarray(i,i+16384))
    const large=`data:image/png;base64,${btoa(binary)}`,{byoc:_,...plain}=source();plain.items[0].images[0].dataUrl=large
    const server=new MemoryFeishu(),a=storage(attachDirect(plain,c,'device-a'));await new DirectRunner(server,a).run()
    const b=storage(attachDirect(structuredClone(initialNotebook),c,'device-b')),runner=new DirectRunner(server,b);await runner.run();await runner.downloadAll()
    expect(b.read().items[0].images[0].dataUrl).toBe(large)
  },60000)
})
