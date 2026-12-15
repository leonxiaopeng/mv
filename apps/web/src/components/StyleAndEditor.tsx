import React,{useEffect,useState} from 'react';
import {EditorAccess} from './EditorAccess';

// Styling and native-editor access belong to the storyboard review. The card is
// driven by what the Skill manifest really declares: Talkcraft gets the native
// Workbench pointer, Table-VideoSOP gets a generic-preview notice and never a
// Workbench launch button.
export function StyleAndEditor({project:p,revision,action,openEditor,canReview}:{project:any,revision:any,action:(name:string,data?:any)=>Promise<boolean>,openEditor:(id:string)=>Promise<boolean>,canReview:boolean}){
 const [note,setNote]=useState(''),[style,setStyle]=useState<any>(p.revisions.plan?.plan.style);
 useEffect(()=>{if(p.revisions.plan?.plan?.style)setStyle(p.revisions.plan.plan.style)},[p.revisions.plan?.jobId]);
 const nativeEditor=Boolean(p.capabilityReport?.manifest?.capabilities?.native_editor?.available??p.capabilityReport?.checks?.some((c:any)=>c.id==='native-editor'&&c.ok));
 return <>
  <section className="panel style-review"><div className="style-review-header"><div><span className="eyebrow">STYLE PROOF</span><h3>风格样片</h3></div><span className="badge">先确认风格，再一次制作整片</span></div><p>{style?.direction||'以首镜动画草稿为风格依据'}</p>{style?.notes&&<p className="muted">{style.notes}</p>}{revision.styleFrames?.length>0?<div className="style-frames">{revision.styleFrames.map((_:string,i:number)=><figure key={i}><img src={'/style-frame/'+p.id+'/'+revision.jobId+'/'+i} alt={'首镜风格静态帧 '+(i+1)}/><figcaption>首镜静态帧 {i+1}</figcaption></figure>)}</div>:<div className="style-legacy-preview"><video controls src={"/media/"+p.id+"/"+revision.jobId}/><p className="muted">此版本没有单独保存静态帧，可在这里播放已有样片审核风格。</p></div>}<div className="style-review-actions"><textarea value={note} onChange={e=>setNote(e.target.value)} placeholder="若风格需要调整，写下配色、构图、字体、动效或参考方向"/><button className="secondary" disabled={!canReview||!note.trim()} onClick={async()=>{if(await action('revisions',{stage:'storyboard',feedback:'风格返修：'+note}))setNote('')}}>提交风格返修</button></div></section>
  {nativeEditor?<EditorAccess project={p} action={action} openEditor={openEditor}/>:<section className="panel editor-access"><div className="asset-manager-head"><div><span className="eyebrow">NATIVE EDITOR</span><h3>原生编辑器</h3></div><span className="badge">通用预览</span></div><p className="muted">当前制作预设（{p.preset||'自定义'}）没有接入原生编辑器；画面在下方通用 Remotion 预览中审核，不启动 Talkcraft Workbench。</p></section>}
 </>;
}
