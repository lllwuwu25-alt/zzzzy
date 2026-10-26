import { useEffect,useState } from 'react'
import { isTauri } from '@tauri-apps/api/core'
import { Check,Cloud,CloudOff,Download,Pause,Play,RefreshCw,ShieldCheck } from 'lucide-react'
import { useNotebook } from '../../store'
import { nativeAndroidBuild } from '../../lib/platform'
import { connectionKey } from '../../sync/byoc/protocol'
import { directInvoke } from '../../sync/byoc/client'
import { confirmDirectSync,directDiagnostics,disconnectDirect,downloadDirectImages,pauseDirectSync,refreshDirectCloud,syncDirectNow,useDirectCloud,type DirectPhase } from '../../sync/byoc/controller'
import { FeishuSetup } from './FeishuSetup'
import { FeishuConnectionShare } from './FeishuConnectionShare'
import { FeishuConflicts } from './FeishuConflicts'

export function FeishuDirectStatus({phase,pending,conflicts,paused,lastSuccess}:{phase:DirectPhase;pending:number;conflicts:number;paused:boolean;lastSuccess?:string}){
  const label=phase==='unavailable'?'请在本地程序中连接':phase==='disconnected'?'尚未连接自己的飞书':phase==='checking'?'正在检查连接':phase==='initializing'?'正在创建或恢复题库':phase==='preview'?'等待确认首次同步':phase==='syncing'?'正在校对题目与图片':paused||phase==='paused'?'同步已暂停':phase==='error'?'连接需要处理':phase==='offline'?'离线保存，等待重试':conflicts?`${conflicts} 个冲突待选择`:pending?`${pending} 项待上传`:phase==='ready'&&lastSuccess?'已同步':'连接已就绪'
  return <div className="cloud-status direct-status" role="status"><span className={`cloud-status-mark ${phase}`} aria-hidden="true">{label==='已同步'?<Check size={20}/>:phase==='unavailable'||phase==='offline'?<CloudOff size={20}/>:<Cloud size={20}/>}</span><div><strong>{label}</strong><p>{label==='已同步'&&lastSuccess?`最近完成 ${new Date(lastSuccess).toLocaleString()}`:'本地保存照常；只有确认连接与首次同步后，题目才会上传。'}</p></div></div>
}
export function FeishuDirectSettings(){
  const state=useDirectCloud(),notebook=useNotebook(),native=isTauri(),mobile=nativeAndroidBuild(),[notice,setNotice]=useState(''),[disconnect,setDisconnect]=useState(false)
  const current=notebook.byoc,attached=Boolean(current&&state.connection&&connectionKey(current.connection)===connectionKey(state.connection))
  useEffect(()=>{void refreshDirectCloud()},[])
  return <section id="cloud-sync" className="settings-section cloud-section direct-section"><div><h2>飞书同步</h2><p>电脑与手机，直接连接自己的飞书题库。不需要卖家的服务器，离线时也能继续学习。</p><p className="cloud-privacy"><ShieldCheck size={15}/>只同步题目、原图、批注与复习记录；AI 密钥、软件授权和外观偏好留在本机。</p></div><div className="cloud-controls">
    <FeishuDirectStatus phase={state.phase} pending={current?.outbox.length??0} conflicts={current?.conflicts.length??0} paused={current?.paused??false} lastSuccess={current?.lastSuccess}/>
    {(state.error||current?.error)&&<div className="cloud-error" role="alert"><p>{state.error?.message??current?.error}</p><small>原有资料和队列均保留；请先修复连接或导出备份，不要卸载应用清理数据。</small></div>}
    <details className="direct-config" open={!attached||!state.credentialReady||Boolean(state.pendingConnection)}><summary>连接配置与首次使用帮助</summary><FeishuSetup state={state} native={native} mobile={mobile}/></details>
    {state.preview&&<div className="cloud-first-sync"><h3>{state.preview.switching?'切换到另一份独立题库':state.preview.migration?'迁移现有本机资料到飞书直连':'确认首次同步'}</h3><dl><div><dt>本机题目</dt><dd>{state.preview.local} 道</dd></div><div><dt>飞书题目</dt><dd>{state.preview.remote} 道</dd></div><div><dt>本机原图</dt><dd>{state.preview.images} 张</dd></div></dl><p>{state.preview.switching?'原题库连同未上传队列会完整归档，不发送到这份题库；将使用目标题库独立的本机空间。':state.preview.migration?'先完整备份并归档旧网关队列，再迁移题目、原图与复习记录；不复制旧会话或版本号。':'先自动备份本机资料，再保留并校对两边题目。不按题干相同自动删除重复题。'} 图片可在同步后按需下载。</p><button className="button primary" disabled={state.busy||!native} onClick={()=>void confirmDirectSync()}>{state.busy?'正在备份与同步…':'备份并确认首次同步'}</button></div>}
    {attached&&!state.preview&&<div className="direct-active"><p className="cloud-identity"><code>{state.connection!.appId}</code> · 题库 {state.connection!.libraryId.slice(0,8)}</p><div className="button-row"><button className="button primary" disabled={state.busy||current?.paused||!state.credentialReady} onClick={()=>void syncDirectNow(true)}><RefreshCw size={16}/>{state.busy?'正在处理…':'立即同步'}</button><button className="button ghost" disabled={state.busy} onClick={()=>void pauseDirectSync(!current?.paused)}>{current?.paused?<Play size={16}/>:<Pause size={16}/>} {current?.paused?'检查并恢复同步':'暂停同步'}</button><button className="button ghost" disabled={state.busy} onClick={()=>void downloadDirectImages()}><Download size={16}/>下载全部原图</button></div></div>}
    {current?.missingParents.length?<p className="cloud-notice">有 {current.missingParents.length} 个前序版本尚未取齐，暂不标记同步完成；联网后继续核对。</p>:null}
    {current?.conflicts.map(c=><FeishuConflicts key={c.key} notebook={notebook} conflict={c} busy={state.busy}/>)}
    {state.connection&&<FeishuConnectionShare connection={state.connection}/>}
    <details className="direct-advanced"><summary>备份、诊断与断开</summary><p>每次首次连接或切换前都会自动备份。断开只停止本机自动同步，不删除资料，也不能强制撤销其他设备。</p><div className="button-row"><button className="button ghost" disabled={!native||state.busy} onClick={()=>{void directInvoke(mobile?'export_sync_backup':'open_sync_backup_folder').then(()=>setNotice(mobile?'备份导出操作已结束。':'已打开连接前备份目录。')).catch(()=>setNotice('未找到或未能打开备份。也可使用下方“备份与恢复”导出完整题库。'))}}>查看 / 导出连接前备份</button><button className="button ghost" disabled={!native||state.busy} onClick={()=>void refreshDirectCloud(true)}>重新检查连接</button><button className="button ghost" disabled={state.busy} onClick={()=>setDisconnect(!disconnect)}>断开此设备</button></div>{disconnect&&<div className="cloud-notice"><p>本机还有 {current?.outbox.length??0} 项待处理。断开后保留本地题目、原图和队列，应用密钥仍保存在系统安全存储中。</p><button className="button ghost" onClick={()=>{void disconnectDirect().then(()=>{setDisconnect(false);setNotice('已停止本机同步，资料保留。')})}}>确认断开并保留资料</button></div>}<p>设备丢失或密钥泄漏时，请在飞书后台重置 App Secret，再更新保留的设备；不要依赖本机断开来撤销远程访问。</p><details className="cloud-diagnostics"><summary>查看脱敏诊断</summary><pre>{JSON.stringify(directDiagnostics(),null,2)}</pre><p>不含题干、密钥、二维码、应用标识或题库标识。</p></details></details>
    {notice&&<p role="status" className="workspace-notice">{notice}</p>}
  </div></section>
}
