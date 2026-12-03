import { beforeEach,describe,expect,it,vi } from 'vitest'
const io=vi.hoisted(()=>({writes:[] as string[],backups:[] as string[],fail:false,contents:null as string|null}))
vi.mock('@tauri-apps/api/core',()=>({isTauri:()=>false,invoke:async()=>{throw Error('native not available')}}))
vi.mock('../../lib/web-notebook-storage',()=>({readWebNotebook:async()=>io.contents,migrateWebNotebook:async(s:string)=>s,writeWebNotebook:async(s:string)=>{if(io.fail)throw Error('disk-full');io.writes.push(s)},writeWebSyncBackup:async(s:string)=>{io.backups.push(s);return 'backup'}}))
const connection={version:1 as const,region:'feishu-cn' as const,appId:'cli_example123',libraryId:'11111111-1111-4111-8111-111111111111',appToken:'bascnExample123',tables:{operations:'tblOperations123',manifest:'tblManifest123'}}
describe('BYOC durable notebook lane',()=>{
  beforeEach(()=>{vi.resetModules();io.writes=[];io.backups=[];io.fail=false;io.contents=null;vi.stubGlobal('localStorage',{getItem:()=>null})})
  it('backs up before attach and saves local question with its immutable operation',async()=>{
    const s=await import('../../store');await s.attachDirectNotebook(connection,'device-a')
    expect(io.backups).toHaveLength(1);expect(JSON.parse(io.backups[0]).byoc).toBeUndefined()
    await s.useNotebook.getState().addTypedCaptures([{images:[],questionType:'choice'}])
    const saved=JSON.parse(io.writes.at(-1)!);expect(saved.items).toHaveLength(1)
    expect(saved.byoc.outbox.at(-1).changes.some((c:{kind:string})=>c.kind==='question')).toBe(true)
  })
  it('does not commit either question or outbox when persistence rejects',async()=>{
    const s=await import('../../store');await s.attachDirectNotebook(connection,'device-a');const before=JSON.stringify(s.readSyncNotebook())
    io.fail=true;await expect(s.useNotebook.getState().addTypedCaptures([{images:[],questionType:'short-answer'}])).rejects.toThrow('disk-full')
    expect(JSON.stringify(s.readSyncNotebook())).toBe(before)
  })
  it('archives and restores separate spaces without sharing pending changes or workspace paths',async()=>{
    const s=await import('../../store');await s.attachDirectNotebook(connection,'device-a');await s.useNotebook.getState().addTypedCaptures([{images:[],questionType:'short-answer'}])
    const original=JSON.stringify(s.readSyncNotebook().byoc)
    const other={...connection,appToken:'bascnAnother',libraryId:'22222222-2222-4222-8222-222222222222'}
    await s.switchDirectSpace(other,'device-a');expect(s.readSyncNotebook().items).toHaveLength(0);expect(s.readSyncNotebook().byoc?.outbox).toHaveLength(0);expect(s.readSyncNotebook().workspacePath).toBeUndefined()
    await s.switchDirectSpace(connection,'device-a');expect(s.readSyncNotebook().items).toHaveLength(1);expect(JSON.stringify(s.readSyncNotebook().byoc)).toBe(original)
  })
  it('restores a different library backup offline without enqueueing changes in the active library',async()=>{
    const s=await import('../../store'),{initialNotebook}=await import('../../data'),{connectionKey}=await import('./protocol')
    await s.attachDirectNotebook(connection,'device-a')
    await s.useNotebook.getState().addTypedCaptures([{images:[],questionType:'short-answer'}])
    const before=s.readSyncNotebook(),other={...connection,appToken:'bascnAnother',libraryId:'22222222-2222-4222-8222-222222222222'}
    await s.useNotebook.getState().replaceNotebook({...initialNotebook,feishuConnection:other,items:[{...before.items[0],id:'backup-question',question:'来自另一份题库'}]})
    const restored=s.readSyncNotebook()
    expect(restored.items[0].id).toBe('backup-question')
    expect(restored.byoc).toBeUndefined();expect(restored.feishuConnection).toEqual(other)
    expect(restored.localByocSpaces?.[connectionKey(connection)]?.byoc).toEqual(before.byoc)
    expect(JSON.parse(io.backups.at(-1)!).byoc.outbox).toEqual(before.byoc?.outbox)
  })
  it('does not replace corrupt direct-sync state with an empty writable notebook',async()=>{
    const {initialNotebook}=await import('../../data');io.contents=JSON.stringify({...initialNotebook,byoc:{version:99}})
    const s=await import('../../store');await expect(s.hydrateNotebook()).rejects.toThrow();expect(io.writes).toHaveLength(0)
  })
  it('requires explicit migration before attaching a legacy gateway space',async()=>{
    const s=await import('../../store');await s.attachCloudNotebook({accountId:'a',libraryId:'l',environment:'staging'},'d')
    await expect(s.attachDirectNotebook(connection,'device-a')).rejects.toThrow('DIRECT_LEGACY_MIGRATION_REQUIRED')
    expect(s.readSyncNotebook().sync?.identity.accountId).toBe('a')
  })
  it('rejects corrupt conflict metadata during load instead of crashing later in settings',async()=>{
    const s=await import('../../store');await s.attachDirectNotebook(connection,'device-a')
    const saved=JSON.parse(io.writes.at(-1)!);saved.byoc.conflicts='corrupt';io.contents=JSON.stringify(saved)
    await expect(s.hydrateNotebook()).rejects.toThrow()
  })
  it('explicitly migrates business data only and archives the complete gateway queue',async()=>{
    const s=await import('../../store');await s.attachCloudNotebook({accountId:'a',libraryId:'l',environment:'staging'},'d')
    await s.useNotebook.getState().addTypedCaptures([{images:[],questionType:'fill-blank'}])
    const old=JSON.stringify(s.readSyncNotebook().sync)
    await s.migrateLegacyDirectNotebook(connection,'device-a')
    expect(s.readSyncNotebook().sync).toBeUndefined();expect(s.readSyncNotebook().items).toHaveLength(1)
    const archived=Object.values(s.readSyncNotebook().localByocSpaces??{}).find(n=>n.sync)
    expect(JSON.stringify(archived?.sync)).toBe(old)
    expect(JSON.stringify(s.readSyncNotebook().byoc)).not.toContain('baseRevision')
  })
})
