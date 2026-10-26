import { expect,it } from 'vitest'
import { memoryUsage } from 'node:process'
import { initialNotebook } from '../../data'
import type { Mistake,Notebook } from '../../types'
import { attachDirect } from './model'
import { DirectRunner } from './engine'
import { MemoryFeishu } from './testing/memory-transport'

it('retains 1000 distinct synthetic originals across paged transport without duplicates',async()=>{
  const c={version:1 as const,region:'feishu-cn' as const,appId:'cli_scale123',libraryId:'11111111-1111-4111-8111-111111111111',appToken:'bascnScale123',tables:{operations:'tblOperations123',manifest:'tblManifest123'}},started=performance.now()
  const png=atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+kzxkAAAAASUVORK5CYII=')
  const items:Mistake[]=Array.from({length:1000},(_,i)=>({id:`scale-${i}`,status:'ready',exam:'合成基准',subject:'数学',chapter:'分页',question:`合成题 ${i}`,questionType:'short-answer',answer:'',cause:'',note:'',tags:[],createdAt:'2026-01-01',updatedAt:'2026-01-01',schedule:{due:'2026-01-01',stability:1,difficulty:5,reps:0,lapses:0},images:[{id:`image-${i}`,name:`synthetic-${i}.png`,dataUrl:`data:image/png;base64,${btoa(png+String.fromCharCode(i>>>8,i&255))}`,rotation:0,annotations:[],editorVersion:2}]}))
  const storage=(start:Notebook)=>{let n=start;return {read:()=>n,commit:async(build:(n:Notebook)=>Notebook)=>{n=build(n)}}}
  const server=new MemoryFeishu(),a=storage(attachDirect({...structuredClone(initialNotebook),items},c,'scale-a'))
  await new DirectRunner(server,a).run()
  const b=storage(attachDirect(structuredClone(initialNotebook),c,'scale-b')),runner=new DirectRunner(server,b);await runner.run();await runner.downloadAll()
  expect(b.read().items).toHaveLength(1000);expect(new Set(b.read().items.map(q=>q.images[0].dataUrl)).size).toBe(1000);expect(server.uploads).toBe(1000);expect(server.appends).toBe(1);expect(server.scans).toBeGreaterThan(20)
  expect(b.read().items.every(q=>q.images[0].dataUrl===items[Number(q.id.slice(6))].images[0].dataUrl)).toBe(true)
  console.info('BYOC_SCALE',JSON.stringify({images:1000,elapsedMs:Math.round(performance.now()-started),rssMiB:Math.round(memoryUsage().rss/1024/1024),nativeTransportCalls:{scan:server.scans,upload:server.uploads,append:server.appends,download:server.downloads},providerHttpCalls:'not measured',diskIo:'memory storage double, not measured',liveFeishu:false}))
},120000)
