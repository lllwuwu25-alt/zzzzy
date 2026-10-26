import { useEffect,useState } from 'react'
import QRCode from 'qrcode'
import { Copy,Download,Smartphone } from 'lucide-react'
import { encodeConnection,type ConnectionInfo } from '../../sync/byoc/protocol'
import { directInvoke } from '../../sync/byoc/client'
export function FeishuConnectionShare({connection}:{connection:ConnectionInfo}){
  const text=encodeConnection(connection),[qr,setQr]=useState(''),[notice,setNotice]=useState('')
  useEffect(()=>{let current=true;setQr('');void QRCode.toDataURL(text,{errorCorrectionLevel:'M',margin:3,width:232,color:{dark:'#102f34',light:'#ffffff'}}).then(value=>{if(current)setQr(value)}).catch(()=>{if(current)setNotice('二维码暂无法生成，请导出连接文件或复制连接信息。')});return()=>{current=false}},[text])
  const copy=async()=>{try{await navigator.clipboard.writeText(text);setNotice('连接信息已复制，不含密钥。')}catch{setNotice('无法访问剪贴板，请展开下方文本手动复制。')}}
  return <details className="direct-share"><summary><Smartphone size={16}/>在另一台设备加入</summary><div className="direct-share-content"><div className="direct-qr">{qr?<img src={qr} width={232} height={232} alt="飞书题库连接二维码，不含密钥"/>:<span>正在准备连接二维码…</span>}</div><div><h3>连接信息不含密钥</h3><p>手机扫描电脑二维码后，仍需填写你自己的 App Secret。两台设备直接连接飞书，电脑关机后手机也可同步。</p><p>请保存一份连接文件。它记录题库位置，不包含原题、访问 Token 或应用密钥；卸载后恢复时仍需要你自己的密钥。</p><div className="button-row"><button className="button ghost" onClick={()=>void copy()}><Copy size={16}/>复制连接信息</button><button className="button ghost" onClick={()=>{void directInvoke<string|null>('export_feishu_connection',{connection}).then(path=>{setNotice(path?'连接文件已导出。':'已取消导出。')}).catch(()=>setNotice('未完成导出；请重试，或手动复制下方连接信息。'))}}><Download size={16}/>导出连接文件</button></div><details><summary>查看可手动复制的文本</summary><textarea aria-label="不含密钥的连接信息" readOnly value={text} onFocus={event=>event.currentTarget.select()} rows={4}/></details>{notice&&<p role="status">{notice}</p>}</div></div></details>
}
