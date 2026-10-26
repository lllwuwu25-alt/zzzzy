import { invoke,isTauri } from '@tauri-apps/api/core'
import { imageBytes } from './codec'
import { canonical,parseConnectionInfo,record,type ConnectionInfo } from './protocol'
import type { BlobRef,DirectOperation } from './model'
import type { DirectPage,DirectTransport } from './engine'

export class DirectError extends Error {
  constructor(public code:string,message:string,public retryable=false,public retryAfter?:number){super(message);this.name='DirectError'}
}
export function directError(error:unknown):DirectError {
  if(error instanceof DirectError)return error
  if(record(error)&&typeof error.code==='string'&&typeof error.message==='string')return new DirectError(error.code.slice(0,80),error.message.slice(0,600),error.retryable===true,typeof error.retryAfter==='number'?error.retryAfter:undefined)
  return new DirectError('LOCAL_OR_DATA_ERROR','操作未完成，原有题目和待同步队列仍保留。请检查本机空间、连接信息或导出备份后重试。')
}
export async function directInvoke<T>(command:string,args?:Record<string,unknown>):Promise<T>{
  if(!isTauri())throw new DirectError('NATIVE_REQUIRED','飞书直连仅在电脑程序和安卓 APK 中启用；网页预览不会保存应用密钥或上传题目。')
  try{return await invoke<T>(command,args)}catch(error){throw directError(error)}
}
export function nativeDirectTransport():DirectTransport {
  return {
    scan:(connection,pageToken)=>directInvoke<DirectPage>('feishu_scan_operations',{connection:parseConnectionInfo(connection),pageToken}),
    upload:(connection,hash,dataUrl)=>{const data=imageBytes(dataUrl);return directInvoke<BlobRef>('feishu_upload_blob',{connection:parseConnectionInfo(connection),mime:data.mime,dataBase64:data.base64,sha256:hash})},
    append:(connection,operation)=>{const {hash,...body}=operation;return directInvoke<{id:string}>('feishu_append_operation',{connection:parseConnectionInfo(connection),body:canonical(body),hash})},
    download:(connection,reference)=>directInvoke('feishu_download_blob',{connection:parseConnectionInfo(connection),reference}),
  }
}
export const readDirectConnections=()=>directInvoke<ConnectionInfo[]>('feishu_connections')
export const saveDirectCredentials=(appId:string,secret:string)=>directInvoke<{hasSecret:boolean;maskedAppId:string}>('feishu_save_credentials',{appId,secret})
export const checkDirectCredentials=(appId:string)=>directInvoke<{valid:boolean}>('feishu_check_connection',{appId})
export const joinDirect=(connection:ConnectionInfo)=>directInvoke<ConnectionInfo>('feishu_join',{connection:parseConnectionInfo(connection)})
export const bootstrapDirect=(appId:string,requestId:string)=>directInvoke<ConnectionInfo>('feishu_bootstrap',{appId,requestId})
export type { DirectOperation }
