import { useEffect,useRef,useState } from 'react'
import { ScanLine,X } from 'lucide-react'
import { joinDirectLibrary,useDirectCloud } from '../../sync/byoc/controller'
import { nativeAndroidBuild } from '../../lib/platform'

export function MobilePairing(){
  const [scanning,setScanning]=useState(false),[notice,setNotice]=useState(''),active=useRef(false),state=useDirectCloud()
  useEffect(()=>()=>{if(active.current)void import('@tauri-apps/plugin-barcode-scanner').then(scanner=>scanner.cancel()).catch(()=>undefined)},[])
  if(!nativeAndroidBuild())return null
  const scan=async()=>{
    setNotice('');setScanning(true);active.current=true
    try{
      const scanner=await import('@tauri-apps/plugin-barcode-scanner')
      if(await scanner.checkPermissions()!=='granted'&&await scanner.requestPermissions()!=='granted')throw Error('相机权限未开启；可改为导入连接文件或粘贴电脑复制的连接信息。')
      const result=await scanner.scan({formats:[scanner.Format.QRCode],windowed:false})
      await joinDirectLibrary(result.content)
    }catch(error){setNotice(error instanceof Error?error.message:'扫码未完成，请重试或粘贴连接信息。')}
    finally{active.current=false;setScanning(false)}
  }
  return <div className="mobile-pairing"><button className="button ghost" disabled={scanning||state.busy} onClick={()=>void scan()}><ScanLine size={16}/>{scanning?'正在扫码…':'扫描电脑题库二维码'}</button>{scanning&&<button className="button ghost" onClick={()=>{void import('@tauri-apps/plugin-barcode-scanner').then(scanner=>scanner.cancel()).catch(()=>setScanning(false))}}><X size={16}/>取消扫码</button>}{notice&&<p role="status">{notice}</p>}<p>扫码只读取位置，本机仍需自己的 App Secret，不再经过卖家的服务器。</p></div>
}
