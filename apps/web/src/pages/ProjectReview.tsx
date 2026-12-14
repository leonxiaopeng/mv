import React,{useState} from 'react';
import {Assets} from './Assets';
import {Preview} from '../components/Preview';
import {MotionLibrary} from '../components/MotionLibrary';
import {EditorAccess} from '../components/EditorAccess';
import {uploadFolder,folderFiles} from '../api/client';

const time=(seconds:number)=>`${String(Math.floor(seconds/60)).padStart(2,'0')}:${String(Math.floor(seconds%60)).padStart(2,'0')}`;
const statusName:Record<string,string>={PLAN_REVIEW:'大纲待审核',STORYBOARD_REVIEW:'分镜待审核',FINAL_REVIEW:'成片待审核',RENDERING_PREVIEW:'正在渲染预览',COMPLETED:'已完成',FAILED:'任务失败'};

function PlanReview({project:p,plan,action}:{project:any,plan:any,action:(name:string,data?:any)=>Promise<boolean>}){
 const [feedback,setFeedback]=useState(''),review=p.status==='PLAN_REVIEW',data=plan.plan;
 return <div className="review panel">
  <div>
   <h3>镜头规划</h3>
   {data.scenes.map(s=><div className="scene plan-scene" key={s.id}><strong>{s.id}</strong>{s.durationSeconds?` · ${s.durationSeconds}s`:''}<br/><small>{s.purpose}</small></div>)}
  </div>
  <div>
   <h3>素材理解</h3>
   <p>{data.understanding.summary}</p>
   {data.understanding.narrationAsset&&<p><span className="badge">主口播</span> {data.understanding.narrationAsset}</p>}
   {data.understanding.assetNotes?.length?<details><summary>逐件素材说明</summary>{data.understanding.assetNotes.map(n=><p key={n.path}><small>{n.path}</small><br/>{n.note}</p>)}</details>:null}
   <h3>视觉方向</h3>
   <p>{data.style.direction}</p>
   {data.style.references?.length?<p className="muted">参考：{data.style.references.join('、')}</p>:null}
   {data.style.notes?<p className="muted">{data.style.notes}</p>:null}
   <h3>采用的 Skill 依据</h3>
   <p className="muted">{data.skillSources.join('、')}</p>
   {plan.evidence&&<p className="muted">{plan.evidence.existence==='passed'?'文件存在核对通过':'文件存在核对未通过'} · 读取记录：{plan.evidence.readEvidence}</p>}
   <details><summary>运行记录原文</summary><pre>{plan.transcript||'（未保存）'}</pre></details>
   {data.openQuestions?.length?<><h3>需要你决定</h3>{data.openQuestions.map(q=><p key={q}>· {q}</p>)}</>:null}
  </div>
  <div>
   <h3>镜头明细</h3>
   {data.scenes.map(s=><div key={s.id} className="panel plan-card"><strong>{s.id}</strong>{s.durationSeconds?` · ${s.durationSeconds}s`:''}<p>{s.narration||'（无口播）'}</p><p className="muted">{s.visual}</p>{s.assets?.length?<small>{s.assets.join('、')}</small>:null}</div>)}
   <p className="muted">版本 {(plan.hash||'').slice(0,8)}</p>
   <textarea value={feedback} onChange={e=>setFeedback(e.target.value)} placeholder="调整叙事结构、镜头顺序或画面意图"/>
   <button disabled={!review} onClick={()=>action('plan/approve',{hash:plan.hash})}>批准大纲，生成分镜</button>
   <button className="secondary" disabled={!review||!feedback.trim()} onClick={()=>action('revisions',{stage:'plan',feedback})}>提交返修</button>
  </div>
 </div>;
}

function StyleReview({project:p,revision,action,canReview}:{project:any,revision:any,action:(name:string,data?:any)=>Promise<boolean>,canReview:boolean}){
 const [note,setNote]=useState('');const style=p.revisions.plan?.plan.style;
 return <section className="panel style-review"><div className="style-review-header"><div><span className="eyebrow">STYLE PROOF</span><h3>风格样片</h3></div><span className="badge">先确认风格，再逐镜制作</span></div><p>{style?.direction||'以首镜动画草稿为风格依据'}</p>{style?.notes&&<p className="muted">{style.notes}</p>}{revision.styleFrames?.length>0?<div className="style-frames">{revision.styleFrames.map((_:string,i:number)=><figure key={i}><img src={'/style-frame/'+p.id+'/'+revision.jobId+'/'+i} alt={'首镜风格静态帧 '+(i+1)}/><figcaption>首镜静态帧 {i+1}</figcaption></figure>)}</div>:<div className="style-legacy-preview"><video controls src={"/media/"+p.id+"/"+revision.jobId}/><p className="muted">此版本没有单独保存静态帧，可在这里播放已有样片审核风格。</p></div>}<div className="style-review-actions"><textarea value={note} onChange={e=>setNote(e.target.value)} placeholder="若风格需要调整，写下配色、构图、字体、动效或参考方向"/><button className="secondary" disabled={!canReview||!note.trim()} onClick={async()=>{if(await action('revisions',{stage:'storyboard',feedback:'风格返修：'+note}))setNote('')}}>提交风格返修</button></div></section>
}

export function ProjectReview({project:p,action,openEditor}:{project:any,action:(name:string,data?:any)=>Promise<boolean>,openEditor:(id:string)=>Promise<boolean>}){
 const [selected,setSelected]=useState(0),[feedback,setFeedback]=useState(''),[visualNotes,setVisualNotes]=useState(''),[files,setFiles]=useState<File[]>([]),[busy,setBusy]=useState(false),[submitError,setSubmitError]=useState(''),[viewJobId,setViewJobId]=useState('');
 const stage=p.status==='PLAN_REVIEW'||(!p.revisions.storyboard&&!p.revisions.production)?'plan':(p.status==='STORYBOARD_REVIEW'||['PRODUCING','RENDERING_PREVIEW'].includes(p.status)||(p.status==='FAILED'&&p.revisions.production?.quality===null)||!p.revisions.production?'storyboard':'production');
 const currentRevision=stage==='plan'?p.revisions.plan:p.revisions[stage];
 const history=(p.revisionHistory||[]).filter((h:any)=>h.stage===stage);
 const revision=history.find((h:any)=>h.revision.jobId===viewJobId)?.revision||currentRevision;
 const viewingOld=Boolean(revision&&currentRevision&&revision.jobId!==currentRevision.jobId);
 const scene=revision?.artifact?.scenes[selected]||revision?.artifact?.scenes?.[0];
 const sceneFeedback=(p.feedback||[]).filter((f:any)=>f.stage===stage&&f.sceneId===scene?.id);
 const submitRevision=async()=>{setBusy(true);setSubmitError('');try{const assets=await uploadFolder(files);const targetStage=stage==='production'&&(visualNotes.trim()||assets.length)?'storyboard':stage;const ok=await action('revisions',{stage:targetStage,sceneId:scene.id,feedback,visualNotes,assets});if(ok){setFiles([]);setFeedback('');setVisualNotes('');setViewJobId('')}}catch(e:any){setSubmitError(e.message)}finally{setBusy(false)}};
 const review=['PLAN_REVIEW','STORYBOARD_REVIEW','FINAL_REVIEW'].includes(p.status);
 const generating=['ANALYZING','PLANNING','STORYBOARDING','PRODUCING','RENDERING_PREVIEW','EXPORTING'].includes(p.status);
 return <><div className="project-heading"><div><span className="eyebrow">PROJECT WORKSPACE</span><h2>{p.title}</h2><p className="muted">{p.brief}</p></div><span className="badge status-badge">{statusName[p.status]||p.status}</span></div>{p.error&&<div className="error">{p.error}</div>}
  {stage==='plan'&&revision?<PlanReview project={p} plan={revision} action={action}/>:revision?<div className="studio-review">
   <div className="studio-toolbar"><div><span className="eyebrow">{stage==='storyboard'?'STORYBOARD REVIEW':'FINAL REVIEW'}</span><h3>{stage==='storyboard'?'分镜与首镜预览':'成片预览'}</h3></div><div className="studio-meta"><span>{revision.artifact.scenes.length} 个镜头</span><span>{time(revision.artifact.scenes.reduce((n,s)=>n+s.durationFrames,0)/revision.artifact.fps)} 总时长</span><select aria-label="查看返修版本" value={viewingOld?viewJobId:''} onChange={e=>{setViewJobId(e.target.value);setSelected(0)}}><option value="">当前版本 · {currentRevision.hash.slice(0,8)}</option>{history.map((h:any,i:number)=><option key={h.revision.jobId} value={h.revision.jobId}>历史版本 {i+1} · {h.revision.hash.slice(0,8)}</option>)}</select></div></div>
   <div className="studio-timeline" aria-label="镜头时间轴"><div className="timeline-ruler"><span>00:00</span><span>{time(revision.artifact.scenes.reduce((n,s)=>n+s.durationFrames,0)/revision.artifact.fps)}</span></div><div className="timeline-track">{revision.artifact.scenes.map((s,i)=><button key={s.id} className={`timeline-shot ${selected===i?'active':''}`} style={{flexGrow:s.durationFrames}} onClick={()=>setSelected(i)} title={`${s.id} · ${time(s.startFrame/revision.artifact.fps)}`}><span>{s.id}</span></button>)}</div></div>
   <div className="studio-columns"><section className="studio-list"><div className="column-title">镜头列表 <span>{revision.artifact.scenes.length}</span></div><div className="shot-scroll">{revision.artifact.scenes.map((s,i)=><button className={`shot-row ${selected===i?'active':''}`} key={s.id} onClick={()=>setSelected(i)}><span className="shot-number">{String(i+1).padStart(2,'0')}</span><span className="shot-copy"><strong>{s.id}</strong><small>{s.narration||'无口播'}</small></span><span className="shot-time">{time(s.startFrame/revision.artifact.fps)}<small>{(s.durationFrames/revision.artifact.fps).toFixed(1)}s</small></span></button>)}</div></section>
   <section className="studio-player"><div className="column-title">画面预览 <span>{stage==='storyboard'?'动画草稿':'完整动画'}</span></div><div className="player-wrap">{stage==='storyboard'&&revision.pilot&&selected>0?<div className="pilot-placeholder"><strong>{scene.id} 待制作</strong><p>首镜样片用于确认风格；批准后才逐镜制作。</p></div>:<Preview project={p} revision={revision} frame={scene.startFrame}/>}</div><div className="player-caption"><strong>{scene.id}</strong><span>{time(scene.startFrame/revision.artifact.fps)} – {time((scene.startFrame+scene.durationFrames)/revision.artifact.fps)}</span></div></section>
   <section className="studio-inspector"><div className="column-title">镜头检查器</div><div className="inspector-body"><span className="eyebrow">SELECTED SHOT / {scene.id}</span>{viewingOld&&<p className="history-notice">正在查看历史版本；切回当前版本后可审核。</p>}<h3>画面设计</h3><p>{scene.design}</p><h3>口播内容</h3><p>{scene.narration||'无口播'}</p><h3>使用素材</h3><div className="asset-chips">{scene.assets.length?scene.assets.map((asset:string)=><span key={asset}>{asset}</span>):<span>纯动效</span>}</div><div className="scene-feedback"><h3>本镜返修记录</h3>{sceneFeedback.length?sceneFeedback.map((f:any,i:number)=><div className="feedback-entry" key={i}><small>{new Date(f.at).toLocaleString()}</small>{f.text&&<p>{f.text}</p>}{f.visualNotes&&<p>额外展示：{f.visualNotes}</p>}{f.assets?.length>0&&<p>新增素材：{f.assets.join('、')}</p>}</div>):<p className="muted">暂无返修记录</p>}</div><div className="review-decision"><h3>审核决定</h3><textarea value={feedback} onChange={e=>setFeedback(e.target.value)} placeholder={`对 ${scene.id} 的修改意见`}/><label className="field-label">口播未提及但画面需要展示的内容<textarea value={visualNotes} onChange={e=>setVisualNotes(e.target.value)} placeholder="写清楚要展示的事实、文字、场景或动效"/></label><label className="field-label">为本镜新增素材<input type="file" multiple onChange={e=>setFiles(Array.from(e.target.files||[]))}/></label>{files.length>0&&<p className="muted">待添加 {folderFiles(files).length} 个文件：{files.map(f=>f.name).join('、')}</p>}{stage==='production'&&(visualNotes.trim()||files.length>0)&&<p className="history-notice">画面内容或素材变更会重新生成分镜，并再次等待分镜审核。</p>}{submitError&&<p className="error" role="alert">{submitError}</p>}<button disabled={!review||viewingOld||busy} onClick={()=>action(stage==='storyboard'?'storyboard/approve':'final/approve',{hash:currentRevision.hash})}>{stage==='storyboard'?'批准风格与分镜，逐镜制作':'批准成片，高清导出'}</button><button className="secondary" disabled={!review||viewingOld||busy||(!feedback.trim()&&!visualNotes.trim()&&!folderFiles(files).length)} onClick={submitRevision}>{busy?'正在上传素材…':`提交 ${scene.id} 返修`}</button></div></div></section></div>
  </div>:<div className="panel">{generating?'后台正在处理，可在下方查看实时日志。':'等待开始。'}</div>}
  {stage==='storyboard'&&revision&&<StyleReview project={p} revision={revision} action={action} canReview={p.status==='STORYBOARD_REVIEW'&&!viewingOld}/>}
  {stage!=='plan'&&revision&&p.config?.storyboard?.skill==='video-talkcraft'&&<EditorAccess project={p} action={action} openEditor={openEditor}/>}
  {stage!=='plan'&&revision&&!viewingOld&&p.config?.storyboard?.skill!=='video-talkcraft'&&<MotionLibrary project={p} scene={scene} action={action}/>}
  {p.revisions.plan&&stage!=='plan'&&<details className="panel"><summary>已批准大纲 · {p.revisions.plan.hash.slice(0,8)}</summary><p>{p.revisions.plan.plan.understanding.summary}</p><p className="muted">{p.revisions.plan.plan.style.direction}</p>{p.revisions.plan.plan.scenes.map(s=><p key={s.id}><strong>{s.id}</strong> · {s.purpose}</p>)}</details>}
  <div className="actions">{p.status==='FAILED'&&<button onClick={()=>action('retry')}>重试任务</button>}{generating&&<button onClick={()=>action('cancel')}>取消任务</button>}{p.outputJob&&<a href={`/media/${p.id}/final`} download="final.mp4">下载高清 MP4</a>}</div>
  <Assets project={p}/>
  <details className="panel"><summary>素材与分析结果</summary><pre>{JSON.stringify(p.analysis,null,2)}</pre></details>
  <details className="panel" open><summary>实时任务日志</summary>{p.jobs?.map(j=><div key={j.id}><h3>{j.stage} · {j.status}</h3><pre>{j.log}{j.error}</pre></div>)}</details></>;
}
