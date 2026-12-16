import React,{useState} from 'react';
import {Assets} from './Assets';
import {CreativeAnalysis} from './CreativeAnalysis';
import {AgentConversation} from '../components/AgentConversation';
import {CreativeScript} from '../components/CreativeScript';
import {ProjectProgress} from '../components/ProjectProgress';
import {ReviewWorkbench} from '../components/ReviewWorkbench';

const statusName:Record<string,string>={CREATED:'等待开始',ANALYZING:'正在分析素材',PLANNING:'正在生成创作方案',PLAN_REVIEW:'创作方案待审核',PRODUCTION:'制作中',DELIVERY_REVIEW:'成片待审核',COMPLETED:'已完成',REVISION_REQUIRED:'返修中',WAITING_INPUT:'等待你的回答',FAILED:'任务失败'};
const projectStatusLabel=(p:any)=>{if(p.status==='PRODUCTION'){if(p.checkpoints?.storyboard?.status==='pending')return '分镜与首镜待确认';if(p.checkpoints?.keyframes?.status==='pending')return '关键帧待确认';if(p.revisions?.keyframes&&!p.revisions?.storyboard)return '正在制作首镜样片'}return statusName[p.status]||p.status};

// The first half of the project page is the creative-analysis stage: material,
// capabilities, the plan and its asset gaps. Production review only appears
// once the plan checkpoint is approved.
function hasPlanApproval(project:any){return project.checkpoints?.plan?.status==='approved'}

function ProductionReview({p,action}:{p:any,action:(name:string,data?:any)=>Promise<boolean>}){
 const [viewJobId,setViewJobId]=useState('');
 const keyframesRevision=p.revisions?.keyframes;
 const storyboardRevision=p.revisions?.storyboard;
 const productionRevision=p.revisions?.production;
 const hasDelivery=Boolean(p.checkpoints?.delivery&&productionRevision);
 const legacyFlow=!keyframesRevision;
 let stage:'keyframes'|'storyboard'|'production'=hasDelivery?'production':storyboardRevision?'storyboard':legacyFlow&&productionRevision?'production':'keyframes';
 const currentRevision=stage==='keyframes'?keyframesRevision:stage==='storyboard'?storyboardRevision:productionRevision;
 const history=(p.revisionHistory||[]).filter((entry:any)=>entry.stage===stage);
 const revision=history.find((entry:any)=>entry.revision.jobId===viewJobId)?.revision||currentRevision;
 const viewingOld=Boolean(revision&&currentRevision&&revision.jobId!==currentRevision.jobId);
 const scenes=revision?.artifact?.scenes||[];
 const checkpoint=stage==='keyframes'?p.checkpoints?.keyframes:stage==='storyboard'?p.checkpoints?.storyboard:p.checkpoints?.delivery;
 const locked=['REVISION_REQUIRED','PLANNING','ANALYZING'].includes(p.status)||(p.jobs||[]).some((job:any)=>['queued','running'].includes(job.status));
 const canReview=Boolean(revision)&&!viewingOld&&checkpoint?.status==='pending'&&!locked;
 const generating=['ANALYZING','PLANNING','PRODUCTION','REVISION_REQUIRED'].includes(p.status)&&!canReview;
 if(!revision)return <div className="panel">{p.status==='FAILED'?<div className="error">{p.error}</div>:<p className="muted">{generating?'后台正在处理，可在下方查看实时日志。':'等待制作结果。'}</p>}</div>;
 if(stage==='keyframes'){
  const keyframeJobId=revision.jobId;
  return <div className="panel keyframes-stage">
   <div className="column-title">分镜与关键帧 <span>{scenes.length} 个镜头</span></div>
   <p className="muted">分镜关键帧已生成，正在制作首镜动画样片；完成后会进入审片台确认。</p>
   {revision.artifact.reviewWarnings?.length>0&&<div className="review-warnings"><strong>审核提示（{revision.artifact.reviewWarnings.length}）</strong><ul>{revision.artifact.reviewWarnings.map((warning:string,index:number)=><li key={index}>{warning}</li>)}</ul></div>}
   <div className="keyframe-showcase">{scenes.map((scene:any)=>(scene.keyframes||[]).map((item:any,index:number)=><figure key={`${scene.id}-${index}`}><a href={`/design-keyframe/${p.id}/${keyframeJobId}/${encodeURIComponent(scene.id)}/${index}`} target="_blank" rel="noreferrer"><img src={`/design-keyframe/${p.id}/${keyframeJobId}/${encodeURIComponent(scene.id)}/${index}`} alt={`${scene.id} 关键帧 ${index+1}`}/></a><figcaption>{scene.id} · {typeof item==='string'?item.split('/').at(-1):item?.label||`关键帧 ${index+1}`}</figcaption></figure>))}</div>
   {p.checkpoints?.keyframes?.status==='pending'&&<button disabled={!canReview} onClick={()=>action('keyframes/approve',{hash:currentRevision.hash})}>确认关键帧与分镜</button>}
  </div>;
 }
 const approveAction=stage==='storyboard'?'storyboard/approve':'final/approve';
 const approveLabel=stage==='storyboard'?'确认这版 · 开始整片制作':'通过这版 · 高清导出';
 return <div className="review-workbench-shell">
  <ReviewWorkbench project={p} revision={revision} stage={stage==='production'?'production':'storyboard'} action={action} history={history} viewJobId={viewJobId} onSelectRevision={id=>setViewJobId(id)} viewingOld={viewingOld} approveLabel={approveLabel} canApprove={canReview} onApprove={()=>{void action(approveAction,{hash:currentRevision.hash})}} locked={locked} warnings={revision.artifact.reviewWarnings||[]}/>
  {revision.artifact.placeholderScenes?.length>0&&<p className="history-notice">镜头 {revision.artifact.placeholderScenes.join('、')} 目前只有结构占位（按分镜素材排布，没有真实画面设计），请要求返修后再批准。</p>}
  {stage==='storyboard'&&!canReview&&p.checkpoints?.storyboard?.status==='approved'&&<p className="history-notice">分镜与首镜已确认，正在整片制作；完成后会回到这个审片台复核。</p>}
  {viewingOld&&<p className="history-notice">正在查看历史版本；切回当前版本后可审核。</p>}
 </div>;
}
export function ProjectReview({project:p,action,onDelete,capabilities}:{project:any;action:(name:string,data?:any)=>Promise<boolean>;onDelete:(id:string)=>Promise<boolean>;capabilities:any}){
 const planApproved=hasPlanApproval(p);
 const planPending=p.status==='PLAN_REVIEW';
 const generating=['ANALYZING','PLANNING','PRODUCTION','REVISION_REQUIRED'].includes(p.status);
 const revision=p.revisions.production||p.revisions.storyboard||p.revisions.keyframes;
 const showProduction=planApproved||Boolean(p.revisions?.keyframes||p.revisions?.storyboard&&(p.checkpoints?.storyboard||p.checkpoints?.delivery));
 return <>
  <div className="project-heading"><div><span className="eyebrow">PROJECT WORKSPACE</span><h2>{p.title}</h2><p className="muted">{p.brief}</p>
   {p.workspace?.path&&<p className="workspace-path muted">项目工作区：<code>{p.workspace.path}</code></p>}
   {(p.template?.card||p.template?.theme||p.styleReferences?.length>0)&&<p className="muted">Skill 风格参考：{p.template?.theme?.name||p.template?.card?.name||'未指定'}{p.template?.theme&&p.template?.card?' + '+p.template.card.name:''}{p.styleReferences?.length?` · 参考图片 ${p.styleReferences.length} 张`:''}</p>}
  </div>
   <div className="project-heading-side">
    <span className={`badge status-badge status-${String(p.status||'').toLowerCase()}`}>{projectStatusLabel(p)}</span>
    <div className="project-actions">
     {p.status==='FAILED'&&<button onClick={()=>action('retry')}>从当前进度重试</button>}
     {generating&&<button className="secondary" onClick={()=>action('cancel')}>取消任务</button>}
     {p.outputJob&&<a className="project-download" href={`/media/${p.id}/final`} download="final.mp4">下载高清 MP4</a>}
     <button className="danger-ghost" title="删除项目及任务记录，不可恢复" onClick={()=>onDelete(p.id)}>删除项目</button>
    </div>
   </div>
  </div>
  {p.error&&<div className="error">{p.error}</div>}
  <ProjectProgress project={p}/>
  {showProduction&&<ProductionReview p={p} action={action}/>}
  <AgentConversation project={p}/>
  {planApproved&&<CreativeScript script={p.script||p.revisions?.plan?.plan?.script||null} title="创作脚本" hint="口播、时间与素材安排；需要调整可在创作对话中告诉 Agent。"/>}
  {(!planApproved||planPending||p.status==='PLANNING'||p.status==='ANALYZING'||p.status==='CREATED')&&<CreativeAnalysis project={p} action={action} capabilities={capabilities}/>}
  <Assets project={p}/>
  <details className="panel"><summary>素材清单与分析结果</summary><pre>{JSON.stringify(p.assetManifest||p.analysis,null,2)}</pre></details>
  <details className="panel logs-panel"><summary>实时任务日志</summary>{(p.jobs||[]).map((job:any)=><div key={job.id} className={`job-log ${job.status}`}><h3><span className={`job-pill ${job.status}`}>{job.status}</span> {job.stage}</h3>{job.status==='running'&&<div className="indeterminate-bar" aria-hidden="true"><span/></div>}<pre>{job.log}{job.error}</pre></div>)}</details>
 </>;
}
