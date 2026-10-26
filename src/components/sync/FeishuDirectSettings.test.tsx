import { describe,expect,it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { FeishuSetup } from './FeishuSetup'
import { FeishuDirectStatus } from './FeishuDirectSettings'
import { FeishuConnectionShare } from './FeishuConnectionShare'
import type { DirectCloudState } from '../../sync/byoc/controller'
const state:DirectCloudState={phase:'disconnected',busy:false,appId:'',credentialReady:false,connections:[]}
const connection={version:1 as const,region:'feishu-cn' as const,appId:'cli_example123',libraryId:'11111111-1111-4111-8111-111111111111',appToken:'bascnExample123',tables:{operations:'tblOperations123',manifest:'tblManifest123'}}
describe('user-owned app onboarding presentation',()=>{
  it('explains the organization/admin prerequisite, separate create/join actions and secure secret input',()=>{
    const html=renderToStaticMarkup(<FeishuSetup state={state} native mobile={false}/>)
    expect(html).toContain('管理员');expect(html).toContain('App ID');expect(html).toContain('type="password"');expect(html).toContain('加入已有题库');expect(html).toContain('系统安全存储')
    expect(html).not.toContain('回调地址');expect(html).not.toContain('等待电脑确认')
  })
  it('does not collect application credentials in a web preview',()=>{
    const html=renderToStaticMarkup(<FeishuSetup state={state} native={false} mobile={false}/>)
    expect(html).toContain('本地程序');expect(html).toContain('disabled=""')
  })
  it('does not call a disconnected or incomplete queue synchronized',()=>{
    const complete=renderToStaticMarkup(<FeishuDirectStatus phase="ready" pending={0} conflicts={0} paused={false} lastSuccess="2026-01-01"/>)
    expect(complete).toContain('已同步')
    for(const phase of ['disconnected','unavailable'] as const)expect(renderToStaticMarkup(<FeishuDirectStatus phase={phase} pending={0} conflicts={0} paused={false} lastSuccess="2026-01-01"/>)).not.toContain('已同步')
    expect(renderToStaticMarkup(<FeishuDirectStatus phase="ready" pending={2} conflicts={0} paused={false}/>)).toContain('待上传')
  })
  it('shares a locator rather than an authorization token and explains phone setup',()=>{
    const html=renderToStaticMarkup(<FeishuConnectionShare connection={connection}/>)
    expect(html).toContain('不含密钥');expect(html).toContain('手机');expect(html).toContain('仍需');expect(html).toContain('导出连接文件')
    expect(html).not.toContain('accessToken');expect(html).not.toContain('client_secret')
  })
})
