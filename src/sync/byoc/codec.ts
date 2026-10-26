import type { ImageAsset } from '../../types'
import { canonical, clone, record } from './protocol'

// Synchronous SHA-256 keeps business data and its immutable outbox in one durable commit.
const K = [0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2]
const rotr = (v: number, n: number) => (v >>> n) | (v << (32-n))
export function sha256(bytes: Uint8Array): string {
  const data = new Uint8Array(Math.ceil((bytes.length+9)/64)*64); data.set(bytes); data[bytes.length] = 128
  const view = new DataView(data.buffer), bits = bytes.length*8
  view.setUint32(data.length-8, Math.floor(bits/4294967296)); view.setUint32(data.length-4, bits>>>0)
  const h = [0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19], w = new Uint32Array(64)
  for (let offset=0; offset<data.length; offset+=64) {
    for (let i=0;i<16;i++) w[i] = view.getUint32(offset+i*4)
    for (let i=16;i<64;i++) { const a=w[i-15],b=w[i-2]; w[i] = (rotr(a,7)^rotr(a,18)^(a>>>3)) + w[i-16] + (rotr(b,17)^rotr(b,19)^(b>>>10)) + w[i-7] }
    let [a,b,c,d,e,f,g,x] = h
    for (let i=0;i<64;i++) { const t1=(x+(rotr(e,6)^rotr(e,11)^rotr(e,25))+((e&f)^(~e&g))+K[i]+w[i])|0, t2=((rotr(a,2)^rotr(a,13)^rotr(a,22))+((a&b)^(a&c)^(b&c)))|0; x=g;g=f;f=e;e=(d+t1)|0;d=c;c=b;b=a;a=(t1+t2)|0 }
    for (const [i,v] of [a,b,c,d,e,f,g,x].entries()) h[i]=(h[i]+v)|0
  }
  return h.map(v => (v>>>0).toString(16).padStart(8,'0')).join('')
}
export const hashJson = (v: unknown) => sha256(new TextEncoder().encode(canonical(v)))
export type WireImage = Omit<ImageAsset,'dataUrl'|'cloudAssetHash'> & { blobHash: string; mime: string }
const imageDigests = new Map<string,{mime:string;hash:string}>()
let digestCacheChars=0
export function imageBytes(dataUrl: string): { bytes: Uint8Array; mime: string; base64: string } {
  const m = /^data:(image\/(?:png|jpe?g|webp|gif|bmp));base64,([A-Za-z0-9+/]+={0,2})$/i.exec(dataUrl)
  if (!m) throw Error('DIRECT_IMAGE_MISSING')
  const binary=atob(m[2]),bytes=new Uint8Array(binary.length)
  for(let i=0;i<binary.length;i++)bytes[i]=binary.charCodeAt(i)
  if (bytes.length > 25*1024*1024) throw Error('DIRECT_IMAGE_TOO_LARGE')
  return { bytes, mime: m[1].replace('image/jpg','image/jpeg'), base64: m[2] }
}
export function packImage(image: ImageAsset): WireImage {
  const {dataUrl,cloudAssetHash:_,...metadata}=image
  let digest=imageDigests.get(dataUrl)
  if(!digest){
    const {bytes,mime}=imageBytes(dataUrl);digest={mime,hash:sha256(bytes)}
    while(digestCacheChars+dataUrl.length>64*1024*1024&&imageDigests.size){const key=imageDigests.keys().next().value!;imageDigests.delete(key);digestCacheChars-=key.length}
    if(dataUrl.length<=64*1024*1024){imageDigests.set(dataUrl,digest);digestCacheChars+=dataUrl.length}
  }
  return {...clone(metadata),mime:digest.mime,blobHash:digest.hash}
}
export function safePayload(value: unknown): void {
  if (Array.isArray(value)) { value.forEach(safePayload); return }
  if (!record(value)) { if (typeof value === 'number' && !Number.isFinite(value)) throw Error('DIRECT_INVALID_DATA'); return }
  for (const [key,v] of Object.entries(value)) {
    if (/^(secret|appSecret|apiKey|accessToken|refreshToken|authorization|password|license|workspacePath|dataUrl|localSyncSpaces|byoc|__proto__|constructor|prototype)$/i.test(key)) throw Error('DIRECT_PRIVATE_FIELD')
    safePayload(v)
  }
}
