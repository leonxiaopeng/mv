import React,{useState} from 'react';
import {assetKind,relativeAssetPath} from '../../../../packages/shared/src/assets';

const mediaExt=/\.(png|jpe?g|webp|gif|svg|mp4|webm)$/i;
const isInputCopy=(file:string,assets:string[])=>assets.some(asset=>file===asset||file.endsWith('/assets/'+asset));
const label=(kind:string)=>({image:'图片',video:'视频',audio:'音频',subtitle:'字幕',code:'代码',document:'文稿',other:'文件'}[kind]||kind);

export function Assets({project:p}:{project:any}){
 const [tab,setTab]=useState<'initial'|'revision'|'task'>('initial');
 const revisions=[...Object.entries(p.revisions||{}).filter(([stage])=>stage==='storyboard'||stage==='production').map(([stage,revision])=>({stage,revision})),...(p.revisionHistory||[])].filter((item:any)=>item.revision?.artifactManifest);
 const addedPaths=new Set((p.feedback||[]).flatMap((entry:any)=>entry.assets||[]));
 const initial=(p.assets||[]).filter((a:any)=>a.origin==='user_initial'||(!a.origin&&!addedPaths.has(relativeAssetPath(a))));
 const added=(p.assets||[]).filter((a:any)=>a.origin==='user_revision'||(!a.origin&&addedPaths.has(relativeAssetPath(a))));
 const allPaths=(p.assets||[]).map(relativeAssetPath);
 const outputs=revisions.flatMap(({stage,revision}:any)=>revision.artifactManifest.artifacts.filter((file:any)=>mediaExt.test(file.path)&&!isInputCopy(file.path,allPaths)).map((file:any)=>({...file,jobId:revision.jobId,stage})));
 const requests=p.revisions.storyboard?.artifact?.scenes.flatMap((scene:any)=>[...(scene.assetRequests||[]).map((r:any)=>({scene:scene.id,label:'请提供'+(r.kind==='video'?'视频':'图片')+'：'+r.description})),...scene.assets.filter((asset:string)=>!allPaths.includes(asset)).map((asset:string)=>({scene:scene.id,label:'分镜引用的素材尚未提供：'+asset}))])||[];
 const listed=tab==='initial'?initial:tab==='revision'?added:outputs;
 return <section className="panel asset-manager">
  <div className="asset-manager-head"><div><span className="eyebrow">PROJECT MEDIA</span><h3>项目与素材</h3></div><small>{initial.length+added.length} 个用户素材 · {outputs.length} 个任务媒体产物</small></div>
  {requests.length>0&&<div className="asset-requests"><strong>待补素材</strong>{requests.map((r:any,i:number)=><p key={i}><span className="badge">{r.scene}</span> {r.label}</p>)}<small>在对应镜头的返修区上传，并说明使用方式。</small></div>}
  <div className="asset-tabs" role="tablist" aria-label="素材来源"><button role="tab" aria-selected={tab==='initial'} className={tab==='initial'?'active':''} onClick={()=>setTab('initial')}>初始上传 <span>{initial.length}</span></button><button role="tab" aria-selected={tab==='revision'} className={tab==='revision'?'active':''} onClick={()=>setTab('revision')}>返修补充 <span>{added.length}</span></button><button role="tab" aria-selected={tab==='task'} className={tab==='task'?'active':''} onClick={()=>setTab('task')}>Skill 任务产物 <span>{outputs.length}</span></button></div>
  {tab==='task'&&<p className="muted asset-note">这里是任务工作目录新增的截图、图片和视频；仅表示产物来源，无法据此断定它由 AI 绘制、网页截图或外部素材生成。</p>}
  {listed.length?<div className="asset-grid">{listed.map((item:any,i:number)=>{const rel=tab==='task'?item.path:relativeAssetPath(item);const kind=assetKind(rel);const previewable=/\.(png|jpe?g|webp|gif|svg|mp4|webm)$/i.test(rel);const src=!previewable?null:tab==='task'?'/artifact-media/'+p.id+'/'+item.jobId+'/'+rel.split('/').map(encodeURIComponent).join('/'): '/project-input/'+p.id+'/'+p.assets.indexOf(item);return <div className="asset-card" key={tab==='task'?item.jobId+rel:rel+i}>{src&&kind==='image'?<img src={src} alt={rel}/>:src&&kind==='video'?<video src={src} controls preload="metadata"/>:<div className="asset-icon">{kind==='audio'?'♫':kind==='video'?'▶':kind==='image'?'▣':'▤'}</div>}<div className="asset-card-body"><strong title={rel}>{rel.split('/').at(-1)}</strong><small>{label(kind)} · {tab==='initial'?'创建项目时上传':tab==='revision'?'返修时补充':item.stage==='storyboard'?'分镜任务':'制作任务'}</small>{item.sceneId&&<small>用于 {item.sceneId}</small>}<code title={rel}>{rel}</code></div></div>})}</div>:<p className="muted">这一类还没有素材。</p>}
 </section>
}
