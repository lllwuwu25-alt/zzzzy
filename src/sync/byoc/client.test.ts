import { expect,it } from 'vitest'
import { nativeDirectTransport, DirectError } from './client'
const connection={version:1 as const,region:'feishu-cn' as const,appId:'cli_example123',libraryId:'11111111-1111-4111-8111-111111111111',appToken:'bascnExample123',tables:{operations:'tblOperations123',manifest:'tblManifest123'}}
it('does not pretend a browser can store secrets or directly synchronize',async()=>{
  await expect(nativeDirectTransport().scan(connection)).rejects.toMatchObject({code:'NATIVE_REQUIRED'})
  expect(new DirectError('NETWORK','本机数据保留',true).retryable).toBe(true)
})
