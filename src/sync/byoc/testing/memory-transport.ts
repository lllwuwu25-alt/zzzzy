// Test-only provider. Never imported by an application entry point.
import type { BlobRef,DirectOperation } from '../model'
import type { DirectRow,DirectTransport } from '../engine'
import { canonical } from '../protocol'
import { imageBytes,sha256 } from '../codec'
import { DirectError } from '../client'
export class MemoryFeishu implements DirectTransport {
  rows:DirectRow[]=[];files=new Map<string,{dataBase64:string;mime:string;hash:string}>();appends=0;uploads=0;scans=0;downloads=0;loseAck=false;loop=false;corruptDownload=false
  async scan(_c?:unknown,pageToken?:string){
    this.scans++;if(this.loop)return {rows:structuredClone(this.rows.slice(0,100)),hasMore:true,pageToken:'same'}
    const offset=Number(pageToken??0);if(!Number.isSafeInteger(offset)||offset<0)throw Error('invalid test page token')
    const rows=structuredClone(this.rows.slice(offset,offset+100)),more=offset+100<this.rows.length
    return {rows,hasMore:more,pageToken:more?String(offset+100):undefined}
  }
  async upload(_c:unknown,hash:string,dataUrl:string){
    this.uploads++;const data=imageBytes(dataUrl),ref:BlobRef={hash,fileToken:`box${hash.slice(0,24)}`,recordId:`rec${hash.slice(0,24)}`,mime:data.mime,size:data.bytes.length}
    this.files.set(ref.fileToken,{dataBase64:data.base64,mime:data.mime,hash});this.rows.push({kind:'blob',id:hash,hash,reference:ref});return ref
  }
  async append(_c:unknown,op:DirectOperation){
    this.appends++;const {hash,...body}=op,bytes=new TextEncoder().encode(JSON.stringify({body:canonical(body),hash})),blobHash=sha256(bytes)
    const ref:BlobRef={hash:blobHash,fileToken:`box${op.id.replaceAll('-','')}`,recordId:`rec${op.id.replaceAll('-','')}`,mime:'application/json',size:bytes.length}
    let binary='';for(let i=0;i<bytes.length;i+=16384)binary+=String.fromCharCode(...bytes.subarray(i,i+16384))
    this.files.set(ref.fileToken,{dataBase64:btoa(binary),mime:ref.mime,hash:blobHash});this.rows.push({kind:'operation',id:op.id,hash,reference:ref})
    if(this.loseAck){this.loseAck=false;throw new DirectError('OUTCOME_UNKNOWN','响应丢失',true)}return {id:op.id}
  }
  async download(_c:unknown,ref:BlobRef){this.downloads++;const file=this.files.get(ref.fileToken);if(!file)throw new DirectError('BLOB_MISSING','缺少附件');return this.corruptDownload?{...file,dataBase64:'YWJj'}:file}
}
