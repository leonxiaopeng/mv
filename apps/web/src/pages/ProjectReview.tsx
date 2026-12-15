import React,{useState} from 'react';
import {Assets} from './Assets';
import {CreativeAnalysis} from './CreativeAnalysis';
import {Preview} from '../components/Preview';
import {MotionLibrary} from '../components/MotionLibrary';
import {StyleAndEditor} from '../components/StyleAndEditor';
import {AgentConversation} from '../components/AgentConversation';
import {uploadFolder,folderFiles} from '../api/client';

const time=(seconds:number)=>`${String(Math.floor(seconds/60)).padStart(2,'0')}:${String(Math.floor(seconds%60)).padStart(2,'0')}`;
const statusName:Record<string,string>={CREATED:'等待开始',ANALYZING:'正在分析素材',PLANNING:'正在生成创作方案',PLAN_REVIEW:'创作方案待审核',PRODUCTION:'制作中',DELIVERY_REVIEW:'成片待审核',COMPLETED:'已完成',REVISION_REQUIRED:'返修中',WAITING_INPUT:'等待你的回答',FAILED:'任务失败'};

// The first half of the project page is the creative-analysis stage: material,
// capabilities, the plan and its asset gaps. Production review only appears
// once the plan checkpoint is approved.
function hasPlanApproval(project:any){return project.checkpoints?.plan?.status==='approved'}

function ProductionReview({p,action,openEditor}:{p:any,action:(name:string,data?:any)=>Promise<boolean>,openEditor:(id:string)=>Promise<boolean>}){
 const [selected,setSelected]=useState(0),[feedback,setFeedback]=useState(''),[visualNotes,setVisualNotes]=useState(''),[files,setFiles]=useState<File[]>([]),[busy,setBusy]=useState(false),[submitError,setSubmitError]=useState(''),[viewJobId,setViewJobId]=useState('');
 const storyboardCheckpoint=p.checkpoints?.storyboard;
 // Once a delivery checkpoint exists (production preview rendered or editor
 // preview saved) the page shows the finished-film review; until then it shows
 // the storyboard/first-shot review for the approved plan.
 const stage=p.checkpoints?.delivery&&p.revisions.production?'production':'storyboard';
 const currentRevision=stage==='storyboard'?p.revisions.storyboard:p.revisions.production;
 const history=(p.revisionHistory||[]).filter((entry:any)=>entry.stage===stage);
 const revision=history.find((entry:any)=>entry.revision.jobId===viewJobId)?.revision||currentRevision;
 const viewingOld=Boolean(revision&&currentRevision&&revision.jobId!==currentRevision.jobId);
 const scene=revision?.artifact?.scenes[selected]||revision?.artifact?.scenes?.[0];
 const sceneFeedback=(p.feedback||[]).filter((entry:any)=>entry.stage===stage&&entry.sceneId===scene?.id);
 const submitRevision=async()=>{setBusy(true);setSubmitError('');try{const assets=await uploadFolder(files);const targetStage=stage==='production'&&(visualNotes.trim()||assets.length)?'storyboard':stage;const ok=await action('revisions',{stage:targetStage,sceneId:scene.id,feedback,visualNotes,assets});if(ok){setFiles([]);setFeedback('');setVisualNotes('');setViewJobId('')}}catch(e:any){setSubmitError(e.message)}finally{setBusy(false)}};
 const canReview=Boolean(revision)&&!viewingOld&&(stage==='storyboard'?storyboardCheckpoint?.status==='pending':p.checkpoints?.delivery?.status==='pending');
 const review=canReview;
 const generating=['ANALYZING','PLANNING','PRODUCTION','REVISION_REQUIRED'].includes(p.status)&&!canReview;
 if(!revision)return <div className="panel">{p.status==='FAILED'?<div className="error">{p.error}</div>:<p className="muted">{generating?'后台正在处理，可在下方查看实时日志。':'等待制作结果。'}</p>}</div>;
 return <div className="studio-review">
  <div className="studio-toolbar"><div><span className="eyebrow">{stage==='storyboard'?'STORYBOARD · FIRST SHOT':'DELIVERY REVIEW'}</span><h3>{stage==='storyboard'?'分镜与首镜预览':'成片预览'}</h3></div><div className="studio-meta"><span>{revision.artifact.scenes.length} 个镜头</span><span>{time(revision.artifact.scenes.reduce((n:number,s:any)=>n+s.durationFrames,0)/revision.artifact.fps)} 总时长</span><span title="渲染引擎">{revision.artifact.renderEngine==='timeline'?'共享时间轴引擎':'Skill 原生 Remotion 工程'}</span><select aria-label="查看返修版本" value={viewingOld?viewJobId:''} onChange={e=>{setViewJobId(e.target.value);setSelected(0)}}><option value="">当前版本 · {currentRevision.hash.slice(0,8)}</option>{history.map((entry:any,i:number)=><option key={entry.revision.jobId} value={entry.revision.jobId}>历史版本 {i+1} · {entry.revision.hash.slice(0,8)}</option>)}</select></div></div>
  {revision.artifact.reviewWarnings?.length>0&&<div className="panel review-warnings" role="status"><strong>审核提示（{revision.artifact.reviewWarnings.length}）</strong><p className="muted">这些是产物里的真实缺口，不阻止你审核；可在返修意见里要求补齐。</p><ul>{revision.artifact.reviewWarnings.map((warning:string,index:number)=><li key={index}>{warning}</li>)}</ul></div>}
  {revision.artifact.placeholderScenes?.length>0&&<p className="history-notice">镜头 {revision.artifact.placeholderScenes.join('、')} 目前只有结构占位（按分镜素材排布，没有真实画面设计），请要求返修后再批准。</p>}
  <div className="studio-timeline" aria-label="镜头时间轴"><div className="timeline-ruler"><span>00:00</span><span>{time(revision.artifact.scenes.reduce((n:number,s:any)=>n+s.durationFrames,0)/revision.artifact.fps)}</span></div><div className="timeline-track">{revision.artifact.scenes.map((s:any,i:number)=><button key={s.id} className={`timeline-shot ${selected===i?'active':''}`} style={{flexGrow:s.durationFrames}} onClick={()=>setSelected(i)} title={`${s.id} · ${time(s.startFrame/revision.artifact.fps)}`}><span>{s.id}</span></button>)}</div></div>
  <div className="studio-columns"><section className="studio-list"><div className="column-title">镜头列表 <span>{revision.artifact.scenes.length}</span></div><div className="shot-scroll">{revision.artifact.scenes.map((s:any,i:number)=><button className={`shot-row ${selected===i?'active':''}`} key={s.id} onClick={()=>setSelected(i)}><span className="shot-number">{String(i+1).padStart(2,'0')}</span><span className="shot-copy"><strong>{s.id}</strong><small>{s.narration||'无口播'}</small></span><span className="shot-time">{time(s.startFrame/revision.artifact.fps)}<small>{(s.durationFrames/revision.artifact.fps).toFixed(1)}s</small></span></button>)}</div></section>
   <section className="studio-player"><div className="column-title">画面预览 <span>{stage==='storyboard'?'动画草稿':'完整动画'}</span></div><div className="player-wrap">{stage==='storyboard'&&revision.pilot&&selected>0?<div className="pilot-placeholder"><strong>{scene.id} 待制作</strong><p>首镜样片用于确认风格；批准后才逐镜制作。</p></div>:<Preview project={p} revision={revision} frame={scene.startFrame}/>}</div><div className="player-caption"><strong>{scene.id}</strong><span>{time(scene.startFrame/revision.artifact.fps)} – {time((scene.startFrame+scene.durationFrames)/revision.artifact.fps)}</span></div></section>
   <section className="studio-inspector"><div className="column-title">镜头检查器</div><div className="inspector-body"><span className="eyebrow">SELECTED SHOT / {scene.id}</span>{viewingOld&&<p className="history-notice">正在查看历史版本；切回当前版本后可审核。</p>}<h3>画面设计</h3><p>{scene.design}</p><h3>口播内容</h3><p>{scene.narration||'无口播'}</p><h3>使用素材</h3><div className="asset-chips">{scene.assets.length?scene.assets.map((asset:string)=><span key={asset}>{asset}</span>):<span>纯动效</span>}</div>{scene.motionRefs?.length?<><h3>动效来源</h3><div className="asset-chips">{scene.motionRefs.map((ref:any)=><span key={typeof ref==='string'?ref:ref.id}>{typeof ref==='string'?ref:ref.id}</span>)}</div></>:null}<div className="scene-feedback"><h3>本镜返修记录</h3>{sceneFeedback.length?sceneFeedback.map((entry:any,i:number)=><div className="feedback-entry" key={i}><small>{new Date(entry.at).toLocaleString()}</small>{entry.text&&<p>{entry.text}</p>}{entry.visualNotes&&<p>额外展示：{entry.visualNotes}</p>}{entry.assets?.length>0&&<p>新增素材：{entry.assets.join('、')}</p>}</div>):<p className="muted">暂无返修记录</p>}</div><div className="review-decision"><h3>审核决定</h3><p className="muted">{stage==='storyboard'?(storyboardCheckpoint?.title||'分镜与首镜确认'):(p.checkpoints?.delivery?.title||'成片交付审核')}</p><textarea value={feedback} onChange={e=>setFeedback(e.target.value)} placeholder={`对 ${scene.id} 的修改意见`}/><label className="field-label">口播未提及但画面需要展示的内容<textarea value={visualNotes} onChange={e=>setVisualNotes(e.target.value)} placeholder="写清楚要展示的事实、文字、场景或动效"/></label><label className="field-label">为本镜新增素材<input type="file" multiple onChange={e=>setFiles(Array.from(e.target.files||[]))}/></label>{files.length>0&&<p className="muted">待添加 {folderFiles(files).length} 个文件：{files.map((file:File)=>file.name).join('、')}</p>}{stage==='production'&&(visualNotes.trim()||files.length>0)&&<p className="history-notice">画面内容或素材变更会重新生成分镜，并再次等待分镜审核。</p>}{submitError&&<p className="error" role="alert">{submitError}</p>}<button disabled={!review||busy} onClick={()=>action(stage==='storyboard'?'storyboard/approve':'final/approve',{hash:currentRevision.hash})}>{stage==='storyboard'?'批准分镜与首镜，逐镜制作':'批准成片，高清导出'}</button><button className="secondary" disabled={!review||busy||(!feedback.trim()&&!visualNotes.trim()&&!folderFiles(files).length)} onClick={submitRevision}>{busy?'正在上传素材…':`提交 ${scene.id} 返修`}</button>{viewingOld&&<button className="secondary" onClick={()=>setViewJobId('')}>返回当前版本</button>}</div></div></section></div>
  {stage==='storyboard'&&!canReview&&p.checkpoints?.storyboard?.status==='approved'&&<p className="history-notice">分镜已批准，正在逐镜制作；完成整片预览后在这里审核成片。</p>}
 </div>;
}

export function ProjectReview({project:p,action,openEditor,capabilities}:{project:any;action:(name:string,data?:any)=>Promise<boolean>;openEditor:(id:string)=>Promise<boolean>;capabilities:any}){
 const planApproved=hasPlanApproval(p);
 const planPending=p.status==='PLAN_REVIEW';
 const generating=['ANALYZING','PLANNING','PRODUCTION','REVISION_REQUIRED'].includes(p.status);
 const talkcraft=p.preset==='talkcraft-complete'||p.config?.production?.skill==='video-talkcraft';
 const revision=p.revisions.production||p.revisions.storyboard;
 const scene=revision?.artifact?.scenes?.[0];
 return <>
  <div className="project-heading"><div><span className="eyebrow">PROJECT WORKSPACE</span><h2>{p.title}</h2><p className="muted">{p.brief}</p></div><span className="badge status-badge">{statusName[p.status]||p.status}</span></div>
  {p.error&&<div className="error">{p.error}</div>}
  <AgentConversation project={p}/>
  {(!planApproved||planPending||p.status==='PLANNING'||p.status==='ANALYZING'||p.status==='CREATED')&&<CreativeAnalysis project={p} action={action} capabilities={capabilities}/>}
  {planApproved&&<>
   {p.revisions.plan&&<details className="panel"><summary>已批准创作方案 · {p.revisions.plan.hash.slice(0,8)}</summary><p>{p.revisions.plan.plan.understanding.summary}</p><p className="muted">{p.revisions.plan.plan.style.direction}</p>{p.revisions.plan.plan.scenes.map((s:any)=><p key={s.id}><strong>{s.id}</strong> · {s.purpose}</p>)}<button className="secondary" onClick={()=>action('replan',{feedback:'重新规划：保持已上传素材，调整方案与镜头设计，并在素材需求清单中说明变化'})}>让 AI 重新规划</button></details>}
   <ProductionReview p={p} action={action} openEditor={openEditor}/>
   {revision&&<StyleAndEditor project={p} revision={revision} action={action} openEditor={openEditor} canReview={p.checkpoints?.storyboard?.status==='pending'||p.checkpoints?.delivery?.status==='pending'}/>}
   {!talkcraft&&revision&&scene?<MotionLibrary project={p} scene={scene} action={action}/>:null}
  </>}
  <div className="actions">{p.status==='FAILED'&&<button onClick={()=>action('retry')}>从当前进度重试</button>}{generating&&<button onClick={()=>action('cancel')}>取消任务</button>}{p.outputJob&&<a href={`/media/${p.id}/final`} download="final.mp4">下载高清 MP4</a>}</div>
  <Assets project={p}/>
  <details className="panel"><summary>素材清单与分析结果</summary><pre>{JSON.stringify(p.assetManifest||p.analysis,null,2)}</pre></details>
  <details className="panel" open><summary>实时任务日志</summary>{(p.jobs||[]).map((job:any)=><div key={job.id}><h3>{job.stage} · {job.status}</h3><pre>{job.log}{job.error}</pre></div>)}</details>
 </>;
}
