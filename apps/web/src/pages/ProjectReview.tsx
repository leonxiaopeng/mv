import {isScriptFirstProject} from '../../../../packages/shared/src/review';
import {useEffect,useState} from 'react';
import {api} from '../api/client';
import {Assets} from './Assets';
import {CreativeAnalysis} from './CreativeAnalysis';
import {AgentConversation} from '../components/AgentConversation';
import {CreativeScript} from '../components/CreativeScript';
import {ProjectProgress} from '../components/ProjectProgress';
import {ReviewWorkbench} from '../components/ReviewWorkbench';
const livePlayerPath=(projectId:string,jobId:string,contentHash?:string)=>`/player/${encodeURIComponent(projectId)}/${encodeURIComponent(jobId)}/index.html${contentHash?'?hash='+encodeURIComponent(contentHash):''}`;
const flowOf=(p:any)=>Array.isArray(p.flow)&&p.flow.length?p.flow:['plan','keyframes','storyboard','production'];

const statusName:Record<string,string>={CREATED:'等待开始',ANALYZING:'正在分析素材',PLANNING:'正在生成创作方案',PLAN_REVIEW:'创作方案待审核',PRODUCTION:'制作中',DELIVERY_REVIEW:'成片待审核',COMPLETED:'已完成',REVISION_REQUIRED:'返修中',WAITING_INPUT:'等待你的回答',FAILED:'任务失败'};
const projectStatusLabel=(p:any)=>{if(p.status==='PRODUCTION'){const pending=Object.values(p.checkpoints||{}).find((checkpoint:any)=>checkpoint?.status==='pending') as any;if(pending?.title)return `${pending.title}待确认`;if(flowOf(p).includes('storyboard')&&p.revisions?.keyframes&&!p.revisions?.storyboard)return '正在制作首镜'};return statusName[p.status]||p.status};

// The first half of the project page is the creative-analysis stage: material,
// capabilities, the plan and its asset gaps. Production review only appears
// once the plan checkpoint is approved.
function hasPlanApproval(project:any){return project.checkpoints?.plan?.status==='approved'}

function LivePreviewPanel({project:p,live,heading='当前实时预览',inline=true}:any){
 const jobId=live?.snapshotJobId||live?.jobId;
 if(!live?.contentHash||!jobId)return null;
 const url=livePlayerPath(p.id,jobId,live.contentHash);
 const active=(p.jobs||[]).find((job:any)=>job.status==='running'||job.status==='queued');
 const previous=Boolean(active&&active.id!==jobId);
 const label=live.stale?'上一有效预览 · 新源码待核验':previous?'上一任务预览 · 当前任务仍在制作':live.verified?(live.verification==='browser-display'?'实际网页显示已核验':'实际播放/寻址抽验已通过'):'候选 · 尚未核验播放';
 return <section className="panel live-preview-panel"><div className="style-review-header"><div><span className="eyebrow">LIVE PREVIEW</span><h3>{heading}</h3></div><span className={'badge '+(live.verified&&!live.stale?'ok':'')}>{label}</span></div>
  <p className="muted">{live.kind||'作品'}{Number.isFinite(live.durationSeconds)&&live.durationSeconds>0?` · ${Number(live.durationSeconds).toFixed(1)}s`:''}{live.audioReady===false?' · 音轨待就绪':''} · {live.publishedAt?new Date(live.publishedAt).toLocaleTimeString():''}。预览本身不代表已批准的成片。</p>
  <a href={url} target="_blank" rel="noreferrer">打开实时播放器 ↗</a>
  {inline&&<iframe key={url} src={url} title={heading} sandbox="allow-scripts allow-same-origin" allow="autoplay; fullscreen" referrerPolicy="no-referrer" style={{border:0,width:'100%',height:420,marginTop:8,background:'#10131a'}}/>}
 </section>;
}

function SourceReview({p,revision,stage,action,history,viewJobId,onSelectRevision,live,canReview,canApprove,approvalLabel,onApprove,locked,viewingOld}:any){
 const [feedback,setFeedback]=useState(''),[sceneId,setSceneId]=useState(''),[seconds,setSeconds]=useState(''),[busy,setBusy]=useState(false);
 const send=async()=>{if(busy||!feedback.trim())return;setBusy(true);try{const time=seconds.trim()? `时间点 ${seconds.trim()} 秒：`:'';if(await action('revise',{stage,feedback:time+feedback.trim(),sceneId:sceneId||null})){setFeedback('');setSeconds('')}}finally{setBusy(false)}};
 return <section className="panel"><div className="style-review-header"><div><span className="eyebrow">SOURCE REVIEW</span><h3>实时作品审核</h3></div>{history?.length>0&&<select aria-label="查看历史版本" value={viewingOld?viewJobId:''} onChange={e=>onSelectRevision(e.target.value)}><option value="">当前版本</option>{history.map((entry:any,index:number)=><option key={entry.revision.jobId+':'+entry.revision.hash} value={entry.revision.jobId}>历史版本 {index+1}</option>)}</select>}</div>
  {live?.contentHash?<LivePreviewPanel project={p} live={live} heading="审核该版真实作品"/>:<p className="muted">该版本没有可恢复的实时播放器或审核视频。</p>}
  <div className="draft-feedback-row"><select aria-label="修改范围" value={sceneId} onChange={e=>setSceneId(e.target.value)}><option value="">整体意见</option>{(revision.artifact?.scenes||[]).map((scene:any)=><option key={scene.id} value={scene.id}>{scene.id}</option>)}</select>
   <input aria-label="时间点（秒）" type="number" min="0" step=".1" placeholder="时间点（可选）" value={seconds} onChange={e=>setSeconds(e.target.value)}/><textarea aria-label="修改意见" placeholder="例如：2.5 秒标题过大、第二镜节奏放慢" value={feedback} onChange={e=>setFeedback(e.target.value)}/>
   <button disabled={busy||locked||viewingOld||!feedback.trim()} onClick={()=>void send()}>提交修改意见</button></div>
  <p className="muted">可先播放、定位并提交意见。需要逐帧圈注时，再按需生成审核视频，而不是等待整片预先编码。</p>
  {revision.exportable!==false&&<button className="secondary" disabled={locked||viewingOld||busy} onClick={()=>void action('preview/refresh',{stage})}>按需生成审核视频（逐帧圈注）</button>}
  <button disabled={!canReview||!canApprove||busy||viewingOld||locked} onClick={onApprove}>{approvalLabel}</button>
 </section>;
}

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
 let stage:'keyframes'|'storyboard'|'production'=isScriptFirstProject(p)&&keyframesRevision&&!productionRevision?'keyframes':hasDelivery?'production':storyboardRevision?'storyboard':!hasStoryboard||(legacyFlow&&productionRevision)||directProduction?'production':'keyframes';
 const currentRevision=stage==='keyframes'?keyframesRevision:stage==='storyboard'?storyboardRevision:productionRevision;
 const history=(p.revisionHistory||[]).filter((entry:any)=>entry.stage===stage);
 const revision=history.find((entry:any)=>entry.revision.jobId===viewJobId)?.revision||currentRevision;
 const viewingOld=Boolean(revision&&currentRevision&&revision.jobId!==currentRevision.jobId);
 const scenes=revision?.artifact?.scenes||[];
 const checkpoint=stage==='keyframes'?p.checkpoints?.keyframes:stage==='storyboard'?p.checkpoints?.storyboard:p.checkpoints?.delivery;
 const locked=['REVISION_REQUIRED','PLANNING','ANALYZING'].includes(p.status)||(p.jobs||[]).some((job:any)=>['queued','running'].includes(job.status));
 const canReview=Boolean(revision)&&!viewingOld&&checkpoint?.status==='pending'&&!locked;
 const generating=['ANALYZING','PLANNING','PRODUCTION','REVISION_REQUIRED'].includes(p.status)&&!canReview;
 if(!revision)return <div className="panel">{p.status==='FAILED'?<div className="error">{p.error}</div>:<p className="muted">{generating?'后台正在处理，可在上方查看 AI 执行过程。':'等待制作结果。'}</p>}</div>;
 if(stage==='keyframes'){
  const keyframeJobId=revision.jobId;
  return <div className="panel keyframes-stage">
   <div className="column-title">{p.checkpoints?.keyframes?.title||'分镜与关键帧'} <span>{scenes.length} 个镜头</span></div>
   <p className="muted">{isScriptFirstProject(p)?'检查这些画面并在对话中讨论，确认后才开始完整视频制作。':'分镜关键帧已生成，正在制作首镜动画样片；完成后会进入审片台确认。'}</p>
   {revision.artifact.reviewWarnings?.length>0&&<div className="review-warnings"><strong>审核提示（{revision.artifact.reviewWarnings.length}）</strong><ul>{revision.artifact.reviewWarnings.map((warning:string,index:number)=><li key={index}>{warning}</li>)}</ul></div>}
   {history.length>0&&<label>关键帧版本<select aria-label="关键帧版本" value={viewJobId||currentRevision.jobId} onChange={e=>setViewJobId(e.target.value===currentRevision.jobId?null:e.target.value)}><option value={currentRevision.jobId}>当前版本</option>{history.map((entry:any,index:number)=><option key={entry.revision.jobId} value={entry.revision.jobId}>历史版本 {index+1}</option>)}</select></label>}
   <div className="keyframe-showcase">{scenes.map((scene:any)=>(scene.keyframes||[]).map((item:any,index:number)=><figure key={`${scene.id}-${index}`}><a href={`/design-keyframe/${p.id}/${keyframeJobId}/${encodeURIComponent(scene.id)}/${index}`} target="_blank" rel="noreferrer"><img src={`/design-keyframe/${p.id}/${keyframeJobId}/${encodeURIComponent(scene.id)}/${index}`} alt={`${scene.id} 关键帧 ${index+1}`}/></a><figcaption>{scene.id} · {typeof item==='string'?item.split('/').at(-1):item?.label||`关键帧 ${index+1}`}</figcaption></figure>))}</div>
   {p.checkpoints?.keyframes?.status==='pending'&&<button disabled={!canReview} onClick={()=>action('keyframes/approve',{hash:currentRevision.hash})}>{isScriptFirstProject(p)?'确认画面，开始制作':'确认'+(p.checkpoints?.keyframes?.title||'关键帧与分镜')}</button>}
  </div>;
 }
 const previewOnlyDelivery=stage==='production'&&(revision.exportable===false||revision.artifactManifest?.htmlOnly===true);
 const live=revision.livePreview||revision.draft?.livePreview;
 const matchingPreview=Boolean(live&&live.snapshotJobId===revision.jobId);
 const currentLive=(p.jobs||[]).find((job:any)=>job.id===revision.jobId)?.livePreview;
 const stalePreview=live?.stale===true||currentLive?.stale===true;
 const verifiedPreview=matchingPreview&&live.verified===true&&!stalePreview;
 const hasCurrentReviewVideo=revision.quality?.currentReviewVideo?.verified===true&&revision.quality.currentReviewVideo.jobId===revision.jobId;
 const canApproveRevision=canReview&&(previewOnlyDelivery?verifiedPreview:!stalePreview||hasCurrentReviewVideo);
 const approveAction=stage==='storyboard'?'storyboard/approve':'final/approve';
 const approveLabel=previewOnlyDelivery?'确认仅交付网页演示（不导出 MP4）':stage==='storyboard'?(p.checkpoints?.storyboard?.title?`确认${p.checkpoints.storyboard.title} · 进入整片`:'确认这版 · 开始整片制作'):(p.checkpoints?.delivery?.title?`通过${p.checkpoints.delivery.title} · 高清导出`:'通过这版 · 高清导出');
 const refreshPreview=async()=>{if(refreshingPreview)return;setRefreshingPreview(true);try{await action('preview/refresh',{stage})}finally{setRefreshingPreview(false)}};
 const canAudioReview=stage==='production'&&!previewOnlyDelivery&&p.preset==='chaipian-remake'&&!viewingOld&&!locked;
 const runAudioReview=async()=>{if(!canAudioReview||audioReviewBusy)return;setAudioReviewBusy(true);try{await action('audio-review/run',{})}finally{setAudioReviewBusy(false)}};
 const isComp=revision.artifact?.renderEngine==='comp';
 return <div className="review-workbench-shell">
  {matchingPreview&&<p className="history-notice"><a href={livePlayerPath(p.id,revision.jobId,live?.contentHash)} target="_blank" rel="noreferrer">打开实时预览 ↗</a>{stalePreview?' · 当前展示上一有效预览，新源码尚未通过核验':!verifiedPreview?' · 候选尚未通过实际播放核验':''}</p>}
  {previewOnlyDelivery&&<p className="history-notice">{p.status==='COMPLETED'&&p.deliveryMode==='preview'?'已交付网页演示，不包含高清 MP4。':verifiedPreview?'当前只有已核验的网页演示，没有可验证的高清导出工程；可明确确认仅交付演示，或先要求补足可渲染工程。':'当前没有可验证的导出工程，网页演示也尚未核验成功；请先修正作品。'}</p>}
  {isComp&&<p className="history-notice">该成片是一镜到底的整段合成：审片意见会触发整片重新渲染，不支持只重渲单个节拍；请在备注里写清时间点或节拍。</p>}
  {revision.artifact?.renderEngine==='nmt'&&revision.draft?.qa&&<div className={`review-warnings visual-qa-${revision.draft.qa.ok?'ok':'warn'}`}><strong>最终质检：{revision.draft.qa.ok?'通过':'有提示'}</strong><span> · {revision.draft.qa.items.filter((item:any)=>item.status==='passed').length} 通过 / {revision.draft.qa.items.filter((item:any)=>item.status==='not_checked').length} 未检查</span><ul>{revision.draft.qa.items.map((item:any)=><li key={item.id}>{item.status==='passed'?'✔':item.status==='warning'?'⚠':'○'} {item.label||item.id}：{item.detail}{item.evidence?`（${item.evidence}）`:''}</li>)}</ul></div>}
  {revision.artifact.visualQa&&<div className={`review-warnings visual-qa-${revision.artifact.visualQa.ok?'ok':'warn'}`}><strong>独立视觉 QA：{revision.artifact.visualQa.ok?'通过':'有提示'}</strong><span> · 黑帧 {revision.artifact.visualQa.blackFrameCount||0} · 冻结镜头 {revision.artifact.visualQa.frozenSceneCount||0} · 重复镜头 {revision.artifact.visualQa.duplicateSceneCount||0}{revision.artifact.visualQa.hasAudio===false?' · 缺少音轨':''}</span>{revision.artifact.visualQa.warnings?.length>0&&<ul>{revision.artifact.visualQa.warnings.map((warning:string,index:number)=><li key={index}>{warning}</li>)}</ul>}</div>}
  {revision.previewStale&&<div className="review-stale-notice"><span>单镜返修后的整片预览尚未重新合成；当前显示的是返修前整片画面 + 该镜的新版本片段，审核和导出前需要重新合成整片预览。</span><button className="secondary" disabled={locked||viewingOld||refreshingPreview} onClick={()=>void refreshPreview()}>{refreshingPreview?'正在提交…':'重新合成整片预览'}</button></div>}
  {stage==='production'&&!previewOnlyDelivery&&p.preset==='chaipian-remake'&&!viewingOld&&<div className="review-stale-notice"><span>音频校准（可选）：让本机 Agent 用 earshot 针对当前成片的实际混音检查并修正声音 cue；完成后会生成新的成片版本，需要重新确认成片。</span><button className="secondary" disabled={!canAudioReview||audioReviewBusy} onClick={()=>void runAudioReview()}>{audioReviewBusy?'正在提交…':'音频校准（earshot）'}</button></div>}
  {(!scenes.length||matchingPreview&&!revision.renderPreview&&!revision.draft?.preview&&!hasCurrentReviewVideo&&!revision.previewRefreshedAt)?<SourceReview p={p} revision={revision} stage={stage} action={action} history={history} viewJobId={viewJobId} onSelectRevision={setViewJobId} live={live} canReview={canReview} canApprove={canApproveRevision} approvalLabel={approveLabel} locked={locked} viewingOld={viewingOld} onApprove={()=>{if(canApproveRevision)void action(approveAction,{hash:currentRevision.hash,...(previewOnlyDelivery?{confirmPreviewOnly:true}:{})})}}/>:<ReviewWorkbench project={p} revision={revision} stageLabel={checkpoint?.title} stage={stage==='production'?'production':'storyboard'} action={action} history={history} viewJobId={viewJobId} onSelectRevision={id=>setViewJobId(id)} viewingOld={viewingOld} approveLabel={approveLabel} canApprove={canApproveRevision} onApprove={()=>{if(canApproveRevision)void action(approveAction,{hash:currentRevision.hash,...(previewOnlyDelivery?{confirmPreviewOnly:true}:{})})}} locked={locked} warnings={revision.artifact.reviewWarnings||[]}/>}
  {revision.artifact.placeholderScenes?.length>0&&<p className="history-notice">镜头 {revision.artifact.placeholderScenes.join('、')} 目前只有结构占位（按分镜素材排布，没有真实画面设计），请要求返修后再批准。</p>}
  {stage==='storyboard'&&!canReview&&p.checkpoints?.storyboard?.status==='approved'&&<p className="history-notice">{p.checkpoints.storyboard.title||'当前检查点'}已确认，正在进入后续制作；完成后会回到这个审片台复核。</p>}
  {viewingOld&&<p className="history-notice">正在查看历史版本；切回当前版本后可审核。</p>}
 </div>;
}
export function ProjectReview({project:p,action,onDelete,capabilities}:{project:any;action:(name:string,data?:any)=>Promise<boolean>;onDelete:(id:string)=>Promise<boolean>;capabilities:any}){
 const scriptFirst=isScriptFirstProject(p);
 const [workOpen,setWorkOpen]=useState(false);
 const planApproved=hasPlanApproval(p);
 const planPending=p.status==='PLAN_REVIEW';
 const generating=['ANALYZING','PLANNING','PRODUCTION','REVISION_REQUIRED'].includes(p.status);
 const cancellable=(p.jobs||[]).some((job:any)=>['queued','running','waiting'].includes(job.status));
 const showProduction=planApproved||Boolean(p.revisions?.keyframes||p.revisions?.storyboard&&(p.checkpoints?.storyboard||p.checkpoints?.delivery)||p.revisions?.production);
 const [workbench,setWorkbench]=useState<any>(null),[workbenchBusy,setWorkbenchBusy]=useState(false),[workbenchSyncing,setWorkbenchSyncing]=useState(false),[workbenchError,setWorkbenchError]=useState('');
 const [effortDraft,setEffortDraft]=useState(p.creation?.effort||'');
 const effortBusy=(p.jobs||[]).some((job:any)=>['queued','running'].includes(job.status));
 useEffect(()=>{setEffortDraft(p.creation?.effort||'')},[p.creation?.effort]);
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
  <div className="project-heading"><div><span className="eyebrow">PROJECT WORKSPACE</span><h2>{p.title}</h2>{!scriptFirst&&<p className="muted">{p.brief}</p>}
   {!scriptFirst&&p.workspace?.path&&<p className="workspace-path muted">项目工作区：<code>{p.workspace.path}</code></p>}
   {(p.template?.style||p.template?.card||p.template?.theme)&&<p className="muted">风格参考：{p.template?.style?`整片风格《${p.template.style.nameCn||p.template.style.name}》（${p.template.style.libraryTitle||p.template.style.library}）`:p.template?.theme?.name||p.template?.card?.name||'未指定'}{p.template?.theme&&p.template?.card?' + '+p.template.card.name:''}</p>}
  </div>
   <div className="project-heading-side">
    <span className={`badge status-badge status-${String(p.status||'').toLowerCase()}`}>{projectStatusLabel(p)}</span>
    <div className="project-actions">
     {p.status==='FAILED'&&<button onClick={()=>action('retry')}>从当前进度重试</button>}
     {!scriptFirst&&cancellable&&<button className="secondary" onClick={()=>action('cancel')}>取消任务</button>}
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
  <details className="panel project-agent-settings"><summary>执行设置（执行器 {p.creation?.agent||'—'} · 模型 {p.creation?.model||'CLI 默认'} · 思考程度 {p.creation?.effort||'CLI 默认'}）</summary>
   <label>思考程度 <select aria-label="思考程度" value={effortDraft} disabled={effortBusy} onChange={e=>setEffortDraft(e.target.value)}><option value="">跟随 CLI 默认</option>{['low','medium','high','xhigh','max'].map(value=><option key={value} value={value}>{value}</option>)}</select></label>
   <button className="secondary" disabled={effortBusy||effortDraft===(p.creation?.effort||'')} onClick={()=>void action('creation/settings',{effort:effortDraft||null})}>保存执行设置</button>
   <p className="muted">修改只影响后续新任务；正在运行或排队的任务需等待结束后再改。low 更快，high 更适合复杂创作。</p>
  </details>
  {scriptFirst?<details className="project-task-details"><summary>任务状态与用量</summary><ProjectProgress project={p}/></details>:<ProjectProgress project={p}/>}
  {!scriptFirst&&p.livePreview?.contentHash&&(generating||p.status==='FAILED'||!p.revisions?.production&&p.status!=='COMPLETED')&&<LivePreviewPanel project={p} live={p.livePreview} inline={true}/>}
  {scriptFirst&&<div className="conversation-toolbar"><nav className="creation-nodes" aria-label="创作节点">{[['脚本讨论',p.checkpoints?.plan],['画面确认',p.checkpoints?.keyframes],['制作与审片',p.checkpoints?.delivery]].map(([label,checkpoint]:any)=><span key={label} className={checkpoint?.status==='approved'?'approved':''}>{label}{checkpoint?.status==='approved'?' ✓':''}</span>)}</nav><button type="button" className="secondary" aria-expanded={workOpen} aria-controls="current-work" onClick={()=>setWorkOpen(open=>!open)}>{workOpen?'收起作品':'查看脚本与作品'}</button></div>}
  <div className={scriptFirst?'creation-workspace':'project-workspace'} data-work-open={workOpen}>
  <div className="creation-conversation"><AgentConversation project={p} onCancel={()=>action('cancel')}/></div>
  {(!scriptFirst||workOpen)&&<aside className="creation-work" id="current-work">
  {scriptFirst&&<div className="work-panel-heading"><h3>当前作品</h3><button type="button" className="secondary" onClick={()=>setWorkOpen(false)}>返回对话</button></div>}
  {scriptFirst&&p.livePreview?.contentHash&&!p.revisions?.production&&<LivePreviewPanel project={p} live={p.livePreview} inline={true}/>}
  {showProduction&&<ProductionReview p={p} action={action}/>}
  {planApproved&&(p.script||p.revisions?.plan?.plan?.script)&&<CreativeScript projectId={p.id} script={p.script||p.revisions?.plan?.plan?.script||null} title={scriptFirst?"导演脚本":"创作脚本"} hint="若 Skill 产出脚本或逐段文档，会显示在这里；有段落时可对单段提出修改，或在创作对话中告诉 Agent。"/>}
  {(!planApproved||planPending||p.status==='PLANNING'||p.status==='ANALYZING'||p.status==='CREATED')&&<CreativeAnalysis project={p} action={action} capabilities={capabilities}/>}
  {scriptFirst&&p.scriptHistory?.length>0&&<details className="panel"><summary>脚本历史版本（{p.scriptHistory.length}）</summary>{p.scriptHistory.map((entry:any,index:number)=><details key={index}><summary>版本 {index+1} · {entry.updatedAt||'初始稿'}</summary><CreativeScript script={entry.script} title={'导演脚本 · 版本 '+(index+1)}/></details>)}</details>}
  </aside>}</div>
  <details className="panel project-media-collapsed"><summary>项目与素材（{p.assets?.length||0} 个用户素材）</summary><Assets project={p}/></details>
  <details className="panel"><summary>素材清单与分析结果</summary><pre>{JSON.stringify(p.assetManifest||p.analysis,null,2)}</pre></details>
 </>;
}
