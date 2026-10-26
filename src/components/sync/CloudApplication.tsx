import { useEffect,type ReactNode } from 'react'
import { isTauri } from '@tauri-apps/api/core'
import { useNotebook } from '../../store'
import { refreshDirectCloud,syncDirectNow } from '../../sync/byoc/controller'
import { LicenseBoundary } from '../license/LicenseBoundary'
import { nativeAndroidBuild } from '../../lib/platform'

export const mobileCloudBuild=()=>!isTauri()&&import.meta.env.VITE_CLOUD_MOBILE==='true'
function SyncRuntime(){
  useEffect(()=>{
    let mounted=true,timer:number|undefined,lastCheck=0
    const focus=async()=>{
      if(!mounted||document.visibilityState==='hidden')return
      if(Date.now()-lastCheck>60000){lastCheck=Date.now();await refreshDirectCloud()}
      if(mounted)await syncDirectNow()
    }
    void focus()
    const interval=window.setInterval(()=>{void focus()},60000)
    let pending=''
    const unsubscribe=useNotebook.subscribe(n=>{
      const next=n.byoc?.outbox.map(op=>op.id).join(',')??''
      if(next===pending)return
      pending=next;window.clearTimeout(timer)
      timer=window.setTimeout(()=>{if(mounted&&document.visibilityState!=='hidden')void syncDirectNow()},2000)
    })
    window.addEventListener('online',focus);window.addEventListener('focus',focus);document.addEventListener('visibilitychange',focus)
    return()=>{mounted=false;unsubscribe();window.clearInterval(interval);window.clearTimeout(timer);window.removeEventListener('online',focus);window.removeEventListener('focus',focus);document.removeEventListener('visibilitychange',focus)}
  },[])
  return null
}
export function CloudApplication({children}:{children:ReactNode}){
  const content=<><SyncRuntime/>{children}</>
  // Android access remains restricted by the existing native debug-sandbox guard.
  // Browsers gain neither a cloud-only license bypass nor storage for App Secret.
  return nativeAndroidBuild()?content:<LicenseBoundary>{content}</LicenseBoundary>
}
