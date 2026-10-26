import type { ImageAsset,Notebook } from '../../types'
import { conflictVersions,type DirectConflict } from '../../sync/byoc/model'
import { chooseDirectVersion } from '../../sync/byoc/controller'
import { AnnotatedImage } from '../AnnotatedImage'
import { QuestionContent } from '../QuestionContent'
export function FeishuConflicts({notebook,conflict,busy}:{notebook:Notebook;conflict:DirectConflict;busy:boolean}){
  const versions=conflictVersions(notebook,conflict.key),labels:Record<string,string>={answer:'参考答案',cause:'错因',note:'个人笔记',choice:'选项与答案',fillBlank:'填空答案',shortAnswer:'答题要点',tags:'标签',schedule:'复习安排',name:'名称',exams:'考试目录',intervals:'复习周期'}
  return <details className="cloud-conflict" open><summary>{versions[0]?.change.kind==='question'?'同一道题有不同修改':'同步设置存在不同修改'} · {versions.length} 个版本</summary><p>逐项对照后选择要采用的版本。不会按设备时间自动覆盖；复习事实仍会保留。</p><div className="cloud-compare direct-versions">{versions.map((version,index)=>{
    const p=version.change.payload,images=Array.isArray(p.images)?p.images as Array<Record<string,unknown>>:[]
    return <div key={version.head}><h3>版本 {index+1}{version.change.deleted?' · 已删除':''}</h3>{typeof p.question==='string'&&<QuestionContent text={p.question}/>}<dl>{Object.entries(labels).filter(([key])=>p[key]!==undefined&&p[key]!=='').map(([key,label])=><div key={key}><dt>{label}</dt><dd>{typeof p[key]==='string'?String(p[key]):JSON.stringify(p[key],null,2)}</dd></div>)}</dl>{images.map((i,n)=>{
      const hash=String(i.blobHash),image={...i,id:String(i.id),name:String(i.name),dataUrl:notebook.byoc?.assetCache[hash]??'data:image/png;base64,',cloudAssetHash:hash,rotation:Number(i.rotation),annotations:i.annotations} as ImageAsset
      return <figure key={`${hash}:${n}`}><AnnotatedImage image={image} alt={`版本 ${index+1} 原图与可编辑批注`}/><figcaption>批注 {image.annotations.length} 项 · 旋转 {image.rotation}°{image.crop?' · 有裁剪':''}</figcaption></figure>
    })}<button className="button ghost" disabled={busy} onClick={()=>void chooseDirectVersion(conflict.key,version.head)}>采用版本 {index+1}</button></div>
  })}</div>{versions[0]?.change.kind==='question'&&<button className="button ghost" disabled={busy} onClick={()=>void chooseDirectVersion(conflict.key,versions[0].head,true)}>保留全部题目版本</button>}</details>
}
