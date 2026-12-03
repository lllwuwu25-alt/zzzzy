import { beforeEach,describe,expect,it,vi } from 'vitest'
const fake=vi.hoisted(()=>({hasSecret:false,initializations:0,joins:0,rejectCheck:false,writes:[] as string[],backups:[] as string[],wait:undefined as undefined|(()=>Promise<unknown>)}))
const info={version:1 as const,region:'feishu-cn' as const,appId:'cli_example123',libraryId:'11111111-1111-4111-8111-111111111111',appToken:'bascnExample123',tables:{operations:'tblOperations123',manifest:'tblManifest123'}}
vi.mock('@tauri-apps/api/core',()=>({isTauri:()=>false,invoke:async()=>{throw Error('unexpected native IO')}}))
vi.mock('../../lib/web-notebook-storage',()=>({readWebNotebook:async()=>null,migrateWebNotebook:async(s:string)=>s,writeWebNotebook:async(s:string)=>{fake.writes.push(s)},writeWebSyncBackup:async(s:string)=>{fake.backups.push(s);return 'backup'}}))
vi.mock('./client',async original=>{
  const actual=await original<typeof import('./client')>()
  return {...actual,
    readDirectConnections:async()=>[],saveDirectCredentials:async()=>{fake.hasSecret=true;return {hasSecret:true}},
    checkDirectCredentials:async()=>{if(fake.wait)await fake.wait();if(fake.rejectCheck)throw new actual.DirectError('CREDENTIALS_REJECTED','请检查应用密钥');return {valid:true}},
    bootstrapDirect:async()=>{fake.initializations++;return info},joinDirect:async(c:unknown)=>{fake.joins++;return c},
    directInvoke:async(command:string)=>command==='feishu_device_id'?'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa':{hasSecret:fake.hasSecret},
    nativeDirectTransport:()=>({scan:async()=>({rows:[],hasMore:false}),upload:async()=>{throw Error('unexpected upload')},append:async()=>{throw Error('unexpected append')},download:async()=>{throw Error('unexpected download')}}),
  }
})
describe('direct connection onboarding state machine',()=>{
  beforeEach(()=>{vi.resetModules();fake.hasSecret=false;fake.initializations=0;fake.joins=0;fake.rejectCheck=false;fake.writes=[];fake.backups=[];fake.wait=undefined;vi.stubGlobal('localStorage',{getItem:()=>null})})
  it('validates credentials without creating a library or leaking secrets into state, then requires preview confirmation',async()=>{
    const c=await import('./controller'),s=await import('../../store')
    await c.checkDirectConnection(info.appId,'private-secret');expect(c.useDirectCloud.getState().credentialReady).toBe(true);expect(fake.initializations).toBe(0)
    expect(JSON.stringify(c.useDirectCloud.getState())).not.toContain('private-secret')
    await c.createDirectLibrary();expect(fake.initializations).toBe(1);expect(c.useDirectCloud.getState().preview).toMatchObject({local:0,remote:0});expect(s.readSyncNotebook().byoc).toBeUndefined();expect(fake.backups).toHaveLength(0)
    await c.confirmDirectSync();expect(fake.backups).toHaveLength(1);expect(s.readSyncNotebook().byoc?.connection).toEqual(info);expect(fake.writes.join()).not.toContain('private-secret')
  })
  it('keeps local notebook untouched when credentials are rejected',async()=>{
    fake.rejectCheck=true;const c=await import('./controller'),s=await import('../../store');const before=JSON.stringify(s.readSyncNotebook())
    await c.checkDirectConnection(info.appId,'wrong-secret');expect(c.useDirectCloud.getState().phase).toBe('error');expect(c.useDirectCloud.getState().credentialReady).toBe(false);expect(fake.initializations).toBe(0);expect(JSON.stringify(s.readSyncNotebook())).toBe(before)
  })
  it('joining a QR locator asks for this installation’s own secret and never creates a new Base',async()=>{
    const c=await import('./controller');await c.joinDirectLibrary(info);expect(fake.joins).toBe(0);expect(c.useDirectCloud.getState().appId).toBe(info.appId)
    await c.checkDirectConnection(info.appId,'private-secret');expect(fake.joins).toBe(1);expect(fake.initializations).toBe(0);expect(c.useDirectCloud.getState().connection).toEqual(info)
  })
  it('offers a restored backup locator without validating or attaching it automatically',async()=>{
    const c=await import('./controller'),s=await import('../../store'),{initialNotebook}=await import('../../data')
    await s.useNotebook.getState().addTypedCaptures([{images:[],questionType:'choice'}])
    await s.useNotebook.getState().replaceNotebook({...initialNotebook,items:s.readSyncNotebook().items,feishuConnection:info})
    await c.refreshDirectCloud()
    expect(c.useDirectCloud.getState().connections).toContainEqual(info)
    expect(fake.joins).toBe(0);expect(fake.initializations).toBe(0);expect(s.readSyncNotebook().byoc).toBeUndefined()
    fake.hasSecret=true
    await c.joinDirectLibrary(info)
    expect(c.useDirectCloud.getState().preview).toMatchObject({switching:true,local:0})
    await c.confirmDirectSync()
    const n=s.readSyncNotebook()
    expect(n.byoc?.connection).toEqual(info);expect(n.byoc?.outbox).toHaveLength(0)
    expect(n.localByocSpaces?.local.items).toHaveLength(1)
  })
  it('rejects malicious QR fields before any native join',async()=>{
    const c=await import('./controller');await c.joinDirectLibrary({...info,secret:'not-allowed'});expect(fake.joins).toBe(0);expect(c.useDirectCloud.getState().phase).toBe('error')
  })
  it('does not resurrect a disconnected flow after an outstanding check completes',async()=>{
    let release!:()=>void;let entered!:()=>void;const started=new Promise<void>(r=>{entered=r});fake.wait=()=>{entered();return new Promise(r=>{release=()=>r(undefined)})}
    const c=await import('./controller');const checking=c.checkDirectConnection(info.appId,'private-secret');await started;await c.disconnectDirect();release();await checking
    expect(c.useDirectCloud.getState().phase).toBe('disconnected');expect(c.useDirectCloud.getState().connection).toBeUndefined()
  })
})
