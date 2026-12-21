import {useEffect,useState} from 'react';
import {api} from '../api/client';
import {Assets} from './Assets';
import {CreativeAnalysis} from './CreativeAnalysis';
import {AgentConversation} from '../components/AgentConversation';
import {CreativeScript} from '../components/CreativeScript';
import {ProjectProgress} from '../components/ProjectProgress';
import {ReviewWorkbench} from '../components/ReviewWorkbench';
const flowOf=(p:any)=>Array.isArray(p.flow)&&p.flow.length?p.flow:['plan','keyframes','storyboard','production'];

const statusName:Record<string,string>={CREATED:'等待开始',ANALYZING:'正在分析素材',PLANNING:'正在生成创作方案',PLAN_REVIEW:'创作方案待审核',PRODUCTION:'制作中',DELIVERY_REVIEW:'成片待审核',COMPLETED:'已完成',REVISION_REQUIRED:'返修中',WAITING_INPUT:'等待你的回答',FAILED:'任务失败'};
const projectStatusLabel=(p:any)=>{if(p.status==='PRODUCTION'){const pending=Object.values(p.checkpoints||{}).find((checkpoint:any)=>checkpoint?.status==='pending') as any;if(pending?.title)return `${pending.title}待确认`;if(flowOf(p).includes('storyboard')&&p.revisions?.keyframes&&!p.revisions?.storyboard)return '正在制作首镜'};return statusName[p.status]||p.status};

// The first half of the project page is the creative-analysis stage: material,
// capabilities, the plan and its asset gaps. Production review only appears
// once the plan checkpoint is approved.
function hasPlanApproval(project:any){return project.checkpoints?.plan?.status==='approved'}

function ProductionReview({p,action}:{p:any,action:(name:string,data?:any)=>Promise<boolean>}){
 const [viewJobId,setViewJobId]=useState('');
 const [refreshingPreview,setRefreshingPreview]=useState(false);
 const [audioReviewBusy,setAudioReviewBusy]=useState(false);
 const keyframesRevision=p.revisions?.keyframes;
 const storyboardRevision=p.revisions?.storyboard;
 const productionRevision=p.revisions?.production;
 const hasDelivery=Boolean(p.checkpoints?.delivery&&productionRevision);
 const flow=flowOf(p);
 const hasStoryboard=flow.includes('storyboard');
 const legacyFlow=!keyframesRevision;
 const directProduction=!keyframesRevision&&!storyboardRevision&&!p.checkpoints?.storyboard&&Boolean(productionRevision);
 let stage:'keyframes'|'storyboard'|'production'=hasDelivery?'production':storyboardRevision?'storyboard':!hasStoryboard||(legacyFlow&&productionRevision)||directProduction?'production':'keyframes';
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
   <div className="column-title">{p.checkpoints?.keyframes?.title||'分镜与关键帧'} <span>{scenes.length} 个镜头</span></div>
   <p className="muted">分镜关键帧已生成，正在制作首镜动画样片；完成后会进入审片台确认。</p>
   {revision.artifact.reviewWarnings?.length>0&&<div className="review-warnings"><strong>审核提示（{revision.artifact.reviewWarnings.length}）</strong><ul>{revision.artifact.reviewWarnings.map((warning:string,index:number)=><li key={index}>{warning}</li>)}</ul></div>}
   <div className="keyframe-showcase">{scenes.map((scene:any)=>(scene.keyframes||[]).map((item:any,index:number)=><figure key={`${scene.id}-${index}`}><a href={`/design-keyframe/${p.id}/${keyframeJobId}/${encodeURIComponent(scene.id)}/${index}`} target="_blank" rel="noreferrer"><img src={`/design-keyframe/${p.id}/${keyframeJobId}/${encodeURIComponent(scene.id)}/${index}`} alt={`${scene.id} 关键帧 ${index+1}`}/></a><figcaption>{scene.id} · {typeof item==='string'?item.split('/').at(-1):item?.label||`关键帧 ${index+1}`}</figcaption></figure>))}</div>
   {p.checkpoints?.keyframes?.status==='pending'&&<button disabled={!canReview} onClick={()=>action('keyframes/approve',{hash:currentRevision.hash})}>确认{p.checkpoints?.keyframes?.title||'关键帧与分镜'}</button>}
  </div>;
 }
 const approveAction=stage==='storyboard'?'storyboard/approve':'final/approve';
 const approveLabel=stage==='storyboard'?(p.checkpoints?.storyboard?.title?`确认${p.checkpoints.storyboard.title} · 进入整片`:'确认这版 · 开始整片制作'):(p.checkpoints?.delivery?.title?`通过${p.checkpoints.delivery.title} · 高清导出`:'通过这版 · 高清导出');
 const refreshPreview=async()=>{if(refreshingPreview)return;setRefreshingPreview(true);try{await action('preview/refresh',{stage})}finally{setRefreshingPreview(false)}};
 const canAudioReview=stage==='production'&&p.preset==='chaipian-remake'&&!viewingOld&&!locked;
 const runAudioReview=async()=>{if(!canAudioReview||audioReviewBusy)return;setAudioReviewBusy(true);try{await action('audio-review/run',{})}finally{setAudioReviewBusy(false)}};
 const isComp=revision.artifact?.renderEngine==='comp';
 return <div className="review-workbench-shell">
  {isComp&&<p className="history-notice">该成片是一镜到底的整段合成：审片意见会触发整片重新渲染，不支持只重渲单个节拍；请在备注里写清时间点或节拍。</p>}
  {revision.artifact?.renderEngine==='nmt'&&revision.draft?.qa&&<div className={`review-warnings visual-qa-${revision.draft.qa.ok?'ok':'warn'}`}><strong>最终质检：{revision.draft.qa.ok?'通过':'有提示'}</strong><span> · {revision.draft.qa.items.filter((item:any)=>item.status==='passed').length} 通过 / {revision.draft.qa.items.filter((item:any)=>item.status==='not_checked').length} 未检查</span><ul>{revision.draft.qa.items.map((item:any)=><li key={item.id}>{item.status==='passed'?'✔':item.status==='warning'?'⚠':'○'} {item.label||item.id}：{item.detail}{item.evidence?`（${item.evidence}）`:''}</li>)}</ul></div>}
  {revision.artifact.visualQa&&<div className={`review-warnings visual-qa-${revision.artifact.visualQa.ok?'ok':'warn'}`}><strong>独立视觉 QA：{revision.artifact.visualQa.ok?'通过':'有提示'}</strong><span> · 黑帧 {revision.artifact.visualQa.blackFrameCount||0} · 冻结镜头 {revision.artifact.visualQa.frozenSceneCount||0} · 重复镜头 {revision.artifact.visualQa.duplicateSceneCount||0}{revision.artifact.visualQa.hasAudio===false?' · 缺少音轨':''}</span>{revision.artifact.visualQa.warnings?.length>0&&<ul>{revision.artifact.visualQa.warnings.map((warning:string,index:number)=><li key={index}>{warning}</li>)}</ul>}</div>}
  {revision.previewStale&&<div className="review-stale-notice"><span>单镜返修后的整片预览尚未重新合成；当前显示的是返修前整片画面 + 该镜的新版本片段，审核和导出前需要重新合成整片预览。</span><button className="secondary" disabled={locked||viewingOld||refreshingPreview} onClick={()=>void refreshPreview()}>{refreshingPreview?'正在提交…':'重新合成整片预览'}</button></div>}
  {stage==='production'&&p.preset==='chaipian-remake'&&!viewingOld&&<div className="review-stale-notice"><span>音频校准（可选）：让本机 Agent 用 earshot 针对当前成片的实际混音检查并修正声音 cue；完成后会生成新的成片版本，需要重新确认成片。</span><button className="secondary" disabled={!canAudioReview||audioReviewBusy} onClick={()=>void runAudioReview()}>{audioReviewBusy?'正在提交…':'音频校准（earshot）'}</button></div>}
  <ReviewWorkbench project={p} revision={revision} stageLabel={checkpoint?.title} stage={stage==='production'?'production':'storyboard'} action={action} history={history} viewJobId={viewJobId} onSelectRevision={id=>setViewJobId(id)} viewingOld={viewingOld} approveLabel={approveLabel} canApprove={canReview} onApprove={()=>{void action(approveAction,{hash:currentRevision.hash})}} locked={locked} warnings={revision.artifact.reviewWarnings||[]}/>
  {revision.artifact.placeholderScenes?.length>0&&<p className="history-notice">镜头 {revision.artifact.placeholderScenes.join('、')} 目前只有结构占位（按分镜素材排布，没有真实画面设计），请要求返修后再批准。</p>}
  {stage==='storyboard'&&!canReview&&p.checkpoints?.storyboard?.status==='approved'&&<p className="history-notice">{p.checkpoints.storyboard.title||'当前检查点'}已确认，正在进入后续制作；完成后会回到这个审片台复核。</p>}
  {viewingOld&&<p className="history-notice">正在查看历史版本；切回当前版本后可审核。</p>}
 </div>;
}
export function ProjectReview({project:p,action,onDelete,capabilities}:{project:any;action:(name:string,data?:any)=>Promise<boolean>;onDelete:(id:string)=>Promise<boolean>;capabilities:any}){
 const planApproved=hasPlanApproval(p);
 const planPending=p.status==='PLAN_REVIEW';
 const generating=['ANALYZING','PLANNING','PRODUCTION','REVISION_REQUIRED'].includes(p.status);
 const showProduction=planApproved||Boolean(p.revisions?.keyframes||p.revisions?.storyboard&&(p.checkpoints?.storyboard||p.checkpoints?.delivery)||p.revisions?.production);
 const [workbench,setWorkbench]=useState<any>(null),[workbenchBusy,setWorkbenchBusy]=useState(false),[workbenchSyncing,setWorkbenchSyncing]=useState(false),[workbenchError,setWorkbenchError]=useState('');
 const workbenchRevision=p.revisions?.production||p.revisions?.storyboard;
 const workbenchSkill=p.config?.production?.skill||p.config?.storyboard?.skill||p.config?.plan?.skill||'';
 useEffect(()=>{
  let live=true;
  if(!workbenchSkill){setWorkbench(null);return}
  api('/api/projects/'+p.id+'/workbench').then((value:any)=>{if(live)setWorkbench(value)}).catch(()=>{if(live)setWorkbench(null)});
  return()=>{live=false};
 },[p.id,workbenchRevision?.jobId,workbenchSkill]);
 const workbenchLabel=workbench?.label||'原生工作台';
 // The entry is driven by the Skill's manifest/editor adapter instead of a
 // hardcoded Skill id.
 const workbenchAvailable=Boolean(workbench&&(workbench.supported||workbench.manifestHasEditor||workbench.label));
 const workbenchBusyJob=(p.jobs||[]).some((job:any)=>['queued','running'].includes(job.status));
 const workbenchDisabledReason=!workbench?'正在检查原生工作台契约…':!workbench.supported?(workbench.report||'当前项目还没有可检查的原生工程'):!workbench.compatible?(workbench.report||'当前工程不满足原生工作台兼容要求'):workbenchBusyJob?'后台任务正在运行，等待完成后再打开原生工作台':'';
 const openNativeWorkbench=async()=>{
  if(!workbench?.supported||!workbench?.compatible||workbenchBusy||workbenchBusyJob)return;
  const tab=window.open('about:blank','_blank');
  if(!tab){setWorkbenchError('浏览器阻止了新标签页，请允许本站打开弹窗');return}
  setWorkbenchBusy(true);setWorkbenchError('');
  try{const opened=await api('/api/projects/'+p.id+'/editor/open',{});tab.location.href=opened.url}
  catch(e:any){tab.close();setWorkbenchError(e.message||'打开原生工作台失败')}
  finally{setWorkbenchBusy(false)}
 };
 const syncNativeWorkbench=async()=>{
  if(workbenchSyncing||p.status!=='DELIVERY_REVIEW')return;
  setWorkbenchSyncing(true);setWorkbenchError('');
  try{const ok=await action('editor/preview',{});if(!ok)throw Error('提交同步失败')}
  catch(e:any){setWorkbenchError(e.message||'同步工作台修改失败')}
  finally{setWorkbenchSyncing(false)}
 };
 return <>
  <div className="project-heading"><div><span className="eyebrow">PROJECT WORKSPACE</span><h2>{p.title}</h2><p className="muted">{p.brief}</p>
   {p.workspace?.path&&<p className="workspace-path muted">项目工作区：<code>{p.workspace.path}</code></p>}
   {(p.template?.style||p.template?.card||p.template?.theme)&&<p className="muted">风格参考：{p.template?.style?`整片风格《${p.template.style.nameCn||p.template.style.name}》（${p.template.style.libraryTitle||p.template.style.library}）`:p.template?.theme?.name||p.template?.card?.name||'未指定'}{p.template?.theme&&p.template?.card?' + '+p.template.card.name:''}</p>}
  </div>
   <div className="project-heading-side">
    <span className={`badge status-badge status-${String(p.status||'').toLowerCase()}`}>{projectStatusLabel(p)}</span>
    <div className="project-actions">
     {p.status==='FAILED'&&<button onClick={()=>action('retry')}>从当前进度重试</button>}
     {generating&&<button className="secondary" onClick={()=>action('cancel')}>取消任务</button>}
     {(p.liveWorkbench?.url||workbench?.live?.url)&&<a className="secondary project-workbench" href={(p.liveWorkbench?.url||workbench?.live?.url)} target="_blank" rel="noreferrer">实时工作台（多轨）↗</a>}
     {workbenchAvailable&&<button className="secondary project-workbench" disabled={workbenchBusy||Boolean(workbenchDisabledReason)} title={workbenchDisabledReason||'打开原生编辑台做精细调整；修改会自动写入 override，请返回点击“同步工作台修改”重新渲染预览'} onClick={()=>void openNativeWorkbench()}>{workbenchBusy?'正在打开…':workbench?`打开 ${workbenchLabel} ↗`:'检查工作台…'}</button>}
     {workbenchAvailable&&workbench?.supported&&workbench?.compatible&&<button className="secondary project-workbench" disabled={workbenchSyncing||p.status!=='DELIVERY_REVIEW'||generating||workbenchBusyJob} title="原生工作台修改会写入工程 overrides.json；点击后平台重新收集产物、渲染整片预览并失效当前审批" onClick={()=>void syncNativeWorkbench()}>{workbenchSyncing?'正在提交…':'同步工作台修改并重渲'}</button>}
     {p.outputJob&&<a className="project-download" href={`/media/${p.id}/final`} download="final.mp4">下载高清 MP4</a>}
     <button className="danger-ghost" title="删除项目及任务记录，不可恢复" onClick={()=>onDelete(p.id)}>删除项目</button>
    </div>
    {workbenchAvailable&&(workbenchDisabledReason||workbenchError)&&<p className="workbench-note" title={workbenchDisabledReason||workbenchError}>{workbenchDisabledReason||workbenchError}</p>}
   </div>
  </div>
  {p.creationModeNotice&&<p className="history-notice">{p.creationModeNotice}</p>}
  {(p.capabilityWarnings||[]).length>0&&<div className="review-warnings"><strong>能力检测提示</strong><ul>{p.capabilityWarnings.map((warning:string,index:number)=><li key={index}>{warning}</li>)}</ul></div>}
  {p.error&&<div className="error">{p.error}</div>}
  {workbenchError&&<div className="error" role="alert">{workbenchError}</div>}
  <ProjectProgress project={p}/>
  <AgentConversation project={p}/>
  {showProduction&&<ProductionReview p={p} action={action}/>}
  {planApproved&&(p.script||p.revisions?.plan?.plan?.script)&&<CreativeScript projectId={p.id} script={p.script||p.revisions?.plan?.plan?.script||null} title="创作脚本" hint="若 Skill 产出脚本或逐段文档，会显示在这里；有段落时可对单段提出修改，或在创作对话中告诉 Agent。"/>}
  {(!planApproved||planPending||p.status==='PLANNING'||p.status==='ANALYZING'||p.status==='CREATED')&&<CreativeAnalysis project={p} action={action} capabilities={capabilities}/>}
  <details className="panel project-media-collapsed"><summary>项目与素材（{p.assets?.length||0} 个用户素材）</summary><Assets project={p}/></details>
  <details className="panel"><summary>素材清单与分析结果</summary><pre>{JSON.stringify(p.assetManifest||p.analysis,null,2)}</pre></details>
  <details className="panel logs-panel"><summary>实时任务日志</summary>{(p.jobs||[]).map((job:any)=><div key={job.id} className={`job-log ${job.status}`}><h3><span className={`job-pill ${job.status}`}>{job.status}</span> {job.stage}</h3>{job.status==='running'&&<div className="indeterminate-bar" aria-hidden="true"><span/></div>}<pre>{job.log}{job.error}</pre></div>)}</details>
 </>;
}
