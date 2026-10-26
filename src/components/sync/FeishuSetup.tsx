import { useEffect,useRef,useState } from 'react'
import { Check,Copy,FolderPlus,KeyRound,Upload } from 'lucide-react'
import { checkDirectConnection,createDirectLibrary,joinDirectLibrary,type DirectCloudState } from '../../sync/byoc/controller'
import { MobilePairing } from './MobilePairing'

export function FeishuSetup({state,native,mobile}:{state:DirectCloudState;native:boolean;mobile:boolean}){
  const [appId,setAppId]=useState(state.appId),[secret,setSecret]=useState(''),[locator,setLocator]=useState(''),[notice,setNotice]=useState('')
  const file=useRef<HTMLInputElement>(null)
  useEffect(()=>{setAppId(state.appId);setSecret('')},[state.appId])
  const copyBackend=async()=>{try{await navigator.clipboard.writeText('https://open.feishu.cn/app');setNotice('飞书后台网址已复制。')}catch{setNotice('请手动复制上方网址，在浏览器打开。')}}
  const importFile=async(value?:File)=>{
    if(!value)return
    try{if(value.size>8192)throw Error('连接文件应小于 8 KB；请选择错题本导出的连接文件，不是完整备份。');await joinDirectLibrary(await value.text())}catch(error){setNotice(error instanceof Error?error.message:'连接文件无法读取，请重试。')}
    finally{if(file.current)file.current.value=''}
  }
  return <div className="direct-setup">
    {!native&&<p className="cloud-notice">请在本地程序中连接飞书。网页仅展示界面，不保存 App Secret，也不会上传题目。</p>}
    <details className="direct-help"><summary>首次连接需要准备什么？</summary><ol><li>在飞书开放平台创建自己的企业自建应用，需要组织管理员权限或管理员配合；不需要加入卖家的企业。</li><li>在“权限管理”开通应用身份权限 <code>bitable:app</code>，再到“版本管理与发布”创建版本，由管理员审核并启用。</li><li>复制自己的 App ID 和 App Secret，在下方检查连接。首次建库在电脑完成；手机扫码后仍需填写自己的应用密钥。</li></ol><p>只用普通个人账号、无法创建或发布应用时，暂不能连接。题库由你的应用管理，不保证自动出现在个人云盘。</p><div className="direct-backend-link"><code>https://open.feishu.cn/app</code><button type="button" className="button ghost" onClick={()=>void copyBackend()}><Copy size={15}/>复制后台网址</button></div></details>
    <form onSubmit={event=>{event.preventDefault();const value=secret;setSecret('');void checkDirectConnection(appId.trim(),value)}}>
      <fieldset disabled={state.busy||!native} className="direct-credentials"><legend><KeyRound size={16}/>检查自己的飞书应用</legend><label>App ID<input value={appId} onChange={event=>{setAppId(event.target.value);setSecret('')}} maxLength={128} autoComplete="off" autoCapitalize="none" spellCheck={false} placeholder="cli_…" required/></label><label>App Secret<input type="password" value={secret} onChange={event=>setSecret(event.target.value)} maxLength={1024} autoComplete="off" autoCapitalize="none" spellCheck={false} placeholder="首次填写；已保存时可留空重新检查"/></label><p className="direct-caption">仅保存到本机系统安全存储，不进入题库、备份或二维码。每台设备首次分别配置；不要填写卖家共用的密钥。</p><button className="button primary" type="submit">{state.busy&&state.phase==='checking'?'正在检查…':'检查并安全保存'}</button></fieldset>
    </form>
    {state.credentialReady&&<div className="direct-verified"><Check size={16}/><span>应用凭据已验证 · <code>{state.appId}</code></span><small>数据权限将在建库或加入题库时继续检查。</small></div>}
    {state.pendingConnection&&<p className="cloud-notice">已读取题库位置。请先在本机填写这份应用的 App Secret；二维码本身不授予访问权限。</p>}
    <div className="direct-library-actions">
      {!mobile&&<div><h3>还没有飞书题库</h3><p>在自己的应用空间自动创建专用数据表，随后预览并确认上传。已有题库请选择“加入已有题库”。</p><button type="button" className="button ghost" disabled={!native||!state.credentialReady||state.busy} onClick={()=>void createDirectLibrary()}><FolderPlus size={16}/>{state.phase==='initializing'?'正在创建或恢复…':'新建题库'}</button></div>}
      <div><h3>加入已有题库</h3><p>导入电脑保存的连接文件，或粘贴连接信息。不会因为这台设备为空就另建一份题库。</p><button type="button" className="button ghost" disabled={!native||state.busy} onClick={()=>file.current?.click()}><Upload size={16}/>导入连接文件</button><input ref={file} hidden type="file" accept="application/json,.json" onChange={event=>void importFile(event.target.files?.[0])}/><MobilePairing/></div>
    </div>
    <details className="direct-paste"><summary>粘贴连接信息</summary><form onSubmit={event=>{event.preventDefault();const value=locator;setLocator('');void joinDirectLibrary(value)}}><label>不含密钥的题库定位信息<textarea value={locator} onChange={event=>setLocator(event.target.value)} rows={3} maxLength={8192} spellCheck={false} disabled={!native||state.busy}/></label><button type="submit" className="button ghost" disabled={!native||state.busy||!locator.trim()}>加入这份题库</button></form></details>
    {state.connections.length>0&&<details className="direct-saved"><summary>本机已保存的连接信息</summary><ul>{state.connections.map(c=><li key={`${c.appId}:${c.libraryId}`}><span><code>{c.appId}</code><small>题库 {c.libraryId.slice(0,8)}</small></span><button className="button ghost" disabled={state.busy||!native} onClick={()=>void joinDirectLibrary(c)}>加入已保存题库</button></li>)}</ul></details>}
    {notice&&<p role="status" className="workspace-notice">{notice}</p>}
  </div>
}
