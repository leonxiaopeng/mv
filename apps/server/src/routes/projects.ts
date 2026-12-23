import {currentCheckpoint} from '../workflow/interaction.ts';
import path from 'node:path';
import {contextPath} from '../workflow/context.ts';
import {readFile} from 'node:fs/promises';
import {planCapabilities} from '../skills/capability-planner.ts';
import {presets} from '../skills/presets.ts';
import {assertPreset} from '../skills/presets.ts';
import {analyzeAsset} from '../assets/analyzer.ts';
import {assetPath} from '../../../../packages/shared/src/assets.ts';
import {hasRecordedNarration} from '../workflow/script.ts';
import {motionLibraryFor} from '../workflow/motion-cards.ts';
import {hasReferenceBreakdown,referenceAlignmentRows} from '../breakdown/reference.ts';
import {phaseStatus} from '../workflow/phase-status.ts';
import {flowFor} from '../workflow/flow.ts';
import {effectiveCreationConfig} from '../workflow/creative-context.ts';
import {previewPlayerUrl} from '../artifacts/preview-server.ts';
import {assetFingerprint} from '../assets/manifest.ts';
import {hashPlanRevision} from '../workflow/revision-hash.ts';

const trimRevision=(revision:any)=>{
 if(!revision||typeof revision!=='object')return revision;
 const {transcript:_transcript,evidence:_evidence,...rest}=revision;
 return rest;
};
// The activity trace can hold hundreds of events; only the newest job and the
// newest job that has a trace keep it (live view + after-the-fact history).
export const trimJobs=(jobs:any[])=>{
 const keep=new Set<any>();
 const newest=jobs.at(-1);if(newest)keep.add(newest);
 for(let i=jobs.length-1;i>=0;i--){if(Array.isArray(jobs[i]?.activity)&&jobs[i].activity.length){keep.add(jobs[i]);break}}
 return jobs.map((job:any)=>{
  const trimmed={...job,log:typeof job?.log==='string'&&job.log.length>5000?'…'+job.log.slice(-5000):job?.log};
  if(!keep.has(job)){delete trimmed.activity;delete trimmed.activityRev}
  return trimmed;
 });
};
const projectSkillWorkflow=async(project:any,skills:Record<string,any>={})=>{
 const skillId=project.config?.production?.skill||project.config?.storyboard?.skill||project.config?.plan?.skill;
 const skill=skills?.[skillId];
 let manifest=project.capabilityReport?.manifest;
 if(!manifest&&typeof skill?.describe==='function'){try{manifest=await skill.describe()}catch{}}
 if(!manifest)return null;
 return {
  id:manifest.id,name:manifest.name,
  phases:(manifest.phases||[]).map((phase:any)=>({...phase,status:phaseStatus(project,phase)})),
  checkpoints:manifest.checkpoints||[],
 };
};
const publicLivePreview=(projectId:string,jobs:any[])=>{
 const job=[...jobs].reverse().find((entry:any)=>entry?.livePreview?.contentHash);
 return job?.livePreview?{jobId:job.id,...job.livePreview}:null;
};
const publicProject=(project:any,{jobs=[],uploadsRoot=null,liveWorkbench=null,skillWorkflow=null,agents=[],previewServer=null}:any={})=>{
 // The provider-only path of a material record is a controller detail; the UI
 // only needs the project-relative path and analysis result. Expose the upload
 // folder itself so users can see where confirmed material is stored.
 const manifest=project.assetManifest?{...project.assetManifest,assets:project.assetManifest.assets.map(({path:_path,...asset}:any)=>asset)}:null;
 const script=project.script||project.revisions?.plan?.plan?.script||null;
 const uploadDir=project.workspace?.external&&project.workspace?.path?String(project.workspace.path):(project.sourceFolder&&uploadsRoot?path.join(String(uploadsRoot),...String(project.sourceFolder).split('/')):null);
 const revisions=Object.fromEntries(Object.entries(project.revisions||{}).map(([stage,revision]:any)=>[stage,trimRevision(revision)]));
 const revisionHistory=(project.revisionHistory||[]).map((entry:any)=>({...entry,revision:trimRevision(entry.revision)}));
 const live=publicLivePreview(project.id,jobs);
 if(live&&previewServer)live.url=previewPlayerUrl(previewServer,project.id,live.jobId,live.contentHash);
 return {...project,flow:flowFor(project),config:project.config,creation:effectiveCreationConfig(project),agents,script,narrationLocked:hasRecordedNarration(project,script),assetManifest:manifest,uploadDir,revisions,revisionHistory,jobs:trimJobs(jobs),liveWorkbench:liveWorkbench||project.liveWorkbench||null,skillWorkflow,livePreview:live,firstPlayableAt:jobs.find((job:any)=>job.firstPlayableAt?.at)?.firstPlayableAt?.at||null};
};

// Project-scoped API. Everything user-visible about plans, assets and
// checkpoints goes through here so the frontend never reads raw project bodies
// for decisions.
export async function projectRoutes({req,res,parts,store,workflow,json,body,base,skills,editors,previewServer=null}:any){
 if(parts[0]!=='api'||parts[1]!=='projects'||!parts[2])return false;
 const id=parts[2],operation=parts.slice(3).join('/');
 const projectDir=(project:any)=>typeof workflow.projectDirFor==='function'?workflow.projectDirFor(project):path.join(base,'projects',project.id);
 if(req.method==='DELETE'&&!operation){await workflow.remove(id);json(res,200,{ok:true});return true}
 if(req.method==='GET'&&operation==='events'){
  // Validate before starting the stream so a missing project gets a normal JSON
  // error instead of a half-open SSE response that throws on first emit.
  store.get(id);
  res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache','Connection':'keep-alive'});
  let last='';
  const signature=()=>{
   const project=store.get(id),jobs=store.jobs(id),messages=store.messages(id),interactions=store.interactions(id);
   const review=project.review?{notes:(project.review.notes||[]).map((note:any)=>[note.id,note.status,note.progressStage,note.updatedAt,note.versions?.length||0]),versions:Object.fromEntries(Object.entries(project.review.versions||{}).map(([sceneId,list]:any)=>[sceneId,(list||[]).map((version:any)=>[version.id,version.status])])),currentVersions:project.review.currentVersions,shotStatus:project.review.shotStatus}:null;
   const value=JSON.stringify({
    status:project.status,checkpoints:project.checkpoints,scriptUpdatedAt:project.scriptUpdatedAt,
    revisions:Object.fromEntries(Object.entries(project.revisions||{}).map(([stage,revision]:any)=>[stage,`${revision?.jobId||''}:${revision?.hash||''}:${revision?.previewStale?'stale':''}`])),
    jobs:jobs.map((job:any)=>[job.id,job.status,(job.log||'').length,job.activityRev||0,job.livePreview?.contentHash||'',job.livePreview?.publishedAt||null,job.livePreview?.stale===true,job.livePreview?.attemptedContentHash||null]),messages:messages.length,interactions:interactions.map((item:any)=>[item.interactionId,item.status]),outputJob:project.outputJob||null,review,livePreview:publicLivePreview(project?.id,jobs)?.contentHash||null
   });
   return {value,project};
  };
  let timer:any=null;
  const stop=()=>{if(timer){clearInterval(timer);timer=null}if(!res.writableEnded&&!res.destroyed)res.end()};
  const emit=()=>{
   // The project can be deleted while a client is still subscribed; end the
   // stream quietly instead of throwing from the interval callback.
   let next;try{next=signature()}catch{stop();return}
   const {value,project}=next;
   if(value!==last){last=value;res.write('data: '+JSON.stringify({changed:true,status:project.status,checkpoints:project.checkpoints})+'\n\n')}else res.write(': heartbeat\n\n');
  };
  emit();if(timer===null&&!res.writableEnded&&!res.destroyed){timer=setInterval(emit,1000)}req.on('close',()=>{if(timer){clearInterval(timer);timer=null}});return true;
 }
 if(req.method==='GET'){
  const project=store.get(id);
  if(operation==='editor/changes'){const editor=workflow.editorFor(project),revision=project.revisions.production||project.revisions.storyboard;json(res,200,editor&&revision?await editor.collectChanges(revision.cwd):[]);return true}
  if(operation==='workbench'){
   const editor=workflow.editorFor(project),revision=project.revisions.production||project.revisions.storyboard;
   // Table-VideoSOP projects have no native editor; ask the Skill manifest so
   // the UI isn't told "waiting for contract" for a Skill that never had one.
   let manifestHasEditor:boolean|null=null;
   const skill=skills?.[project.config?.production?.skill];
   if(typeof skill?.describe==='function')manifestHasEditor=Boolean((await skill.describe()).capabilities?.native_editor?.available);
   const live=workflow.liveWorkbenchFor?.(id)||null;
   if(editor&&revision){
    const compatibility=await editor.checkCompatibility(path.resolve(revision.cwd,revision.artifact?.source?.root||'.'));
    json(res,200,{supported:true,...compatibility,editorId:editor.id,label:editor.label||editor.id,live});
   }else if(editor&&live){
    json(res,200,{supported:true,compatible:true,editorId:editor.id,label:editor.label||editor.id,live,report:'Skill 原生实时多轨工作台已接入'});
   }else json(res,200,{supported:false,compatible:false,manifestHasEditor,editorId:editor?.id||null,label:editor?.label||null,live,report:manifestHasEditor===false?'当前 Skill 没有原生编辑器；使用通用 Remotion 预览与审核':editor?'当前项目还没有可检查的工程':'当前项目没有可检查的原生工程'});
   return true;
  }
  if(operation==='creative-plan'){const scriptState=workflow.scriptState?workflow.scriptState(project):{script:project.script||project.revisions.plan?.plan?.script||null,narrationLocked:false,updatedAt:project.scriptUpdatedAt||null};const plan=project.revisions.plan?.plan||null;json(res,200,plan?{plan,summary:plan.summary||plan.understanding?.summary||null,revision:{hash:project.revisions.plan.hash,jobId:project.revisions.plan.jobId,evidence:project.revisions.plan.evidence,styleFrames:project.revisions.plan.styleFrames||[],styleApplied:project.revisions.plan.styleApplied||null,createdAt:project.revisions.plan.createdAt,livePreview:project.revisions.plan.livePreview||null},script:scriptState.script,narrationLocked:scriptState.narrationLocked,scriptUpdatedAt:scriptState.updatedAt,manifest:publicProject(project,{uploadsRoot:workflow.uploadsRoot,previewServer}).assetManifest,needs:project.assetNeeds||[],checkpoint:currentCheckpoint(store,project,'plan')||null,reference:hasReferenceBreakdown(project.referenceBreakdown)?{meta:project.referenceBreakdown.meta,alignment:referenceAlignmentRows(plan,project.referenceBreakdown)}:null}:{plan:null,script:scriptState.script,narrationLocked:scriptState.narrationLocked,scriptUpdatedAt:scriptState.updatedAt,manifest:publicProject(project,{uploadsRoot:workflow.uploadsRoot,previewServer}).assetManifest,});return true}
  if(operation==='script'){json(res,200,workflow.scriptState?workflow.scriptState(project):{script:project.script||project.revisions.plan?.plan?.script||null,narrationLocked:false,updatedAt:project.scriptUpdatedAt||null});return true}
  if(operation==='motion-library'){json(res,200,await motionLibraryFor(project,skills||{}));return true}
  if(operation==='review/pipeline'){json(res,200,workflow.reviewPipeline(project));return true}
  if(operation==='conversation'){json(res,200,{messages:store.messages(id),interactions:store.interactions(id)});return true}
  if(operation==='assets'){json(res,200,publicProject(project,{uploadsRoot:workflow.uploadsRoot,previewServer}).assetManifest);return true}
  if(operation==='capabilities'){const presetId=project.preset&&project.preset!=='custom'?project.preset:null;if(!presetId)json(res,200,project.capabilityReport||null);else json(res,200,await planCapabilities({presetId,skills,editors}));return true}
  if(operation.startsWith('asset-frame/')){const filename=operation.slice('asset-frame/'.length);const manifest=project.assetManifest;const allowed=(manifest?.assets||[]).flatMap((asset:any)=>asset.keyframes||[]).some((file:string)=>path.basename(file)===filename);if(!allowed)throw new Error('关键帧不属于当前项目');const file=contextPath(projectDir(project),path.join('keyframes',filename));res.writeHead(200,{'Content-Type':'image/jpeg','Cache-Control':'private, max-age=600'});res.end(await readFile(file));return true}
  if(!operation){
  const skillWorkflow=await projectSkillWorkflow(project,skills||{});
  const payload=publicProject(project,{jobs:store.jobs(id),uploadsRoot:workflow.uploadsRoot,liveWorkbench:workflow.liveWorkbenchFor?.(id)||null,skillWorkflow,agents:Object.keys(workflow.agents||{}),previewServer});
  if(payload.review)payload.review={...payload.review,pipeline:workflow.reviewPipeline(project)};
  json(res,200,payload);
  return true;
 }
 const generic=operation==='artifacts'?Object.values(project.revisions).map((revision:any)=>revision.artifactManifest):operation==='storyboard'?project.revisions.storyboard:operation==='keyframes'?project.revisions.keyframes:operation==='plan'?project.revisions.plan:operation==='jobs'?trimJobs(store.jobs(id)):publicProject(project,{jobs:store.jobs(id),uploadsRoot:workflow.uploadsRoot,liveWorkbench:workflow.liveWorkbenchFor?.(id)||null,previewServer});
 if(generic?.review)generic.review={...generic.review,pipeline:workflow.reviewPipeline(project)};
 json(res,200,generic);
  return true;
 }
 const limit=operation==='editor/save'?20*1024*1024:operation==='assets/add'?1024*1024:1024*1024;
 const input=JSON.parse((await body(req,limit)).toString()||'{}');
 let result:any;
 if(operation.startsWith('review/notes/')){
  const segments=operation.split('/');
  const noteId=segments[2],noteAction=segments[3];
  if(noteAction==='dispatch')result=workflow.dispatchReviewNote(id,noteId,String(input.agent||input.assignee||''));
  else if(noteAction==='respond'){
   result=workflow.respondReviewNote(id,noteId,String(input.action||''),String(input.text||''));
   if(String(input.action||'')==='reopen'&&input.autoDispatch&&String(result?.assignee||'')!=='manual'&&workflow.agents?.[result?.assignee])result=workflow.dispatchReviewNote(id,noteId,result.assignee);
  }
  else throw new Error('未知审片操作');
  json(res,200,result);return true;
 }
 if(operation.startsWith('review/shots/')){
  const segments=operation.split('/');
  const sceneId=segments[2],shotAction=segments[3];
  if(shotAction==='status'){
   result=workflow.setReviewShotStatus(id,sceneId,input);
   if(String(input.status||'')==='再改'&&input.autoDispatch){
    const candidates=(result.notes||[]).filter((note:any)=>note.sceneId===sceneId&&['再改','待处理','失败'].includes(note.status));
    const target=[...candidates].reverse().find((note:any)=>note.assignee&&note.assignee!=='manual'&&workflow.agents?.[note.assignee]);
    if(target)result={...result,note:workflow.dispatchReviewNote(id,target.id,target.assignee)};
   }
  }
  else throw new Error('未知镜头审片操作');
  json(res,200,result);return true;
 }
 if(operation.startsWith('review/versions/')){
  const segments=operation.split('/');
  const sceneId=segments[2],versionId=segments[3],versionAction=segments[4];
  if(versionAction==='current')result=await workflow.setReviewVersion(id,sceneId,versionId);
  else if(versionAction==='rollback')result=workflow.rollbackReviewVersion(id,sceneId,versionId);
  else throw new Error('未知镜头版本操作');
  json(res,200,result);return true;
 }
 const approvalStage:Record<string,string>={'plan/approve':'plan','keyframes/approve':'keyframes','storyboard/approve':'storyboard','final/approve':'production'};
 const requestedApproval=operation==='approve'?String(input.stage||''):approvalStage[operation];
 if(requestedApproval){
  const project=store.get(id),revision=project.revisions?.[requestedApproval];
  if(!revision||revision.hash!==input.hash)throw new Error('产物版本已变化，请刷新后重新审核');
  if(store.jobs(id).some((job:any)=>['queued','running'].includes(job.status)))throw new Error('已有任务正在执行，不能批准未完成版本');
  if(requestedApproval==='plan'&&revision.hashInput?.plan){
   for(const asset of project.assetManifest?.assets||[]){
    if(!asset.path||!asset._fingerprint?.startsWith('sha256:'))continue;
    const current=await assetFingerprint(asset.path,asset);
    if(current.fingerprint!==asset._fingerprint)throw new Error('素材已变化，请重新规划并审核方案');
   }
   if(hashPlanRevision(project,revision.plan,revision.script??project.script).hash!==revision.hash)throw new Error('方案输入已变化，请刷新或重新规划');
  }else if(['storyboard','production'].includes(requestedApproval)&&revision.hashVersion===2&&revision.reviewVerified!==undefined){
   await workflow.verifyRevision(revision);
  }
 }
 switch(operation){
  case 'preview/refresh':result=workflow.refreshPreview(id,input);break;
  case 'audio-review/run':result=workflow.startAudioReview(id);break;
  case 'review/notes':{const note=await workflow.createReviewNote(id,input);result=input.dispatch?workflow.dispatchReviewNote(id,note.id,String(input.assignee||input.agent||'')):note;break}
  case 'editor/open':{
   const project=store.get(id),editor=workflow.editorFor(project),revision=project.revisions.production||project.revisions.storyboard;
   if(!editor||!revision)throw new Error('当前项目没有可用编辑器工程');
   const native=revision.artifact?.source?.root||'.';
   result=await editor.open(id,path.resolve(revision.cwd,native));
   editor.session.sourceHash=revision.hash;break;
  }
  case 'editor/preview':result=workflow.syncWorkbench(id);break;
  case 'editor/save':{const project=store.get(id),editor=workflow.editorFor(project);if(!editor)throw new Error('当前项目没有可用编辑器');result=workflow.saveEditor(id,editor,input.token,input.project);break}
  case 'editor/close':{const project=store.get(id),editor=workflow.editorFor(project);if(editor)await editor.close(id);result={ok:true};break}
  case 'analyze':case 'start':result=workflow.start(id);break;
  case 'plan/approve':{
   const planProject=store.get(id);
   if(planProject.revisions?.plan?.styleFrames?.length&&input.styleConfirmed!==true)throw new Error('请先查看并确认风格帧与视觉方向，再批准创作方案');
   result=workflow.approve(id,'plan',input.hash,{confirmOpenNeeds:input.confirmOpenNeeds===true,confirmRenderIssues:input.confirmRenderIssues===true});break;
  }
  case 'keyframes/approve':result=workflow.approve(id,'keyframes',input.hash);break;
  case 'storyboard/approve':result=workflow.approve(id,'storyboard',input.hash);break;
  case 'final/approve':result=workflow.approve(id,'production',input.hash,{confirmPreviewOnly:input.confirmPreviewOnly===true});break;
  case 'approve':result=workflow.approve(id,input.stage,input.hash,{confirmOpenNeeds:input.confirmOpenNeeds===true,confirmRenderIssues:input.confirmRenderIssues===true,confirmPreviewOnly:input.confirmPreviewOnly===true});break;
  case 'revisions':case 'revise':result=workflow.revise(id,input.stage,input.feedback,{sceneId:input.sceneId,visualNotes:input.visualNotes,assets:input.assets});break;
  case 'script':case 'script/save':case 'script/edit':result=await workflow.editScript(id,input.script??input);break;
  case 'script/paragraph':result=workflow.postScriptParagraph(id,input);break;
  case 'draft/feedback':result=workflow.submitDraftFeedback(id,input);break;
  case 'plan/replan':case 'replan':result=workflow.replan(id,input.feedback);break;
  case 'creation/settings':result=workflow.updateCreationSettings(id,input);break;
  case 'retry':result=workflow.retry(id);break;
  case 'conversation/message':result=workflow.postMessage(id,input.text);break;
  case 'conversation/answer':result=workflow.answerInteraction(id,input.interactionId,input.version,input.answer);break;
  case 'cancel':workflow.cancel(id);result={ok:true};break;
  case 'delete':result=await workflow.remove(id);break;
  // Add material found by a provider or supplied by the user. The analyzer
  // runs before the material is linked into the project, so an unreadable file
  // never becomes "analyzed".
  case 'assets/add':{
   const project=store.get(id);
   if(store.jobs(id).some((job:any)=>['queued','running'].includes(job.status)))throw new Error('已有任务正在执行，请等待完成后再修改素材');
   const relativePath=assetPath(input.relativePath||input.name||'asset.png');
   const record=await analyzeAsset({name:path.basename(relativePath),relativePath,path:input.path,needId:input.needId,source:input.source||{kind:'manual',provider:input.provider},license:input.license});
   if(!project.assetManifest)throw new Error('素材清单尚未生成，请先执行分析');
   if(project.assetManifest.assets.some((asset:any)=>asset.relativePath===relativePath))throw new Error('素材路径重复：'+relativePath);
   project.assetManifest={...project.assetManifest,assets:[...project.assetManifest.assets,record]};
   project.assets.push({name:record.relativePath.split('/').at(-1),relativePath,path:input.path,origin:'provider',needId:input.needId,addedAt:new Date().toISOString()});
   if(input.needId&&project.assetNeeds)project.assetNeeds=project.assetNeeds.map((need:any)=>need.id===input.needId?{...need,status:'existing',matchedAssetId:record.id,acquiredAssetId:record.id}:need);
   project.assetsDirty=false;
   project.assets=project.assets;
   project.assetsDirty=false;
   await workflow.refreshAssetManifestFile(project,projectDir(project));
   store.save(project);
   if(project.revisions.plan)workflow.replan(id,`新增素材 ${record.relativePath}，请重新核对制作方案`);
   result=record;break;
  }
  case 'assets/note':{
   const project=store.get(id);
   if(store.jobs(id).some((job:any)=>['queued','running'].includes(job.status)))throw new Error('已有任务正在执行，请等待完成后再修改素材');
   if(!project.assetManifest)throw new Error('素材清单尚未生成');
   const record=project.assetManifest.assets.find((asset:any)=>asset.id===input.assetId);
   if(!record)throw new Error('素材不存在');
   const text=String(input.description||'').trim();
   record.description=text;
   record.inference=text?{text,by:'user',evidence:'用户在工作台填写',verified:true,at:new Date().toISOString()}:null;
   if(text&&record.analysisStatus==='probed')record.analysisStatus='described';
   if(!text&&record.analysisStatus==='described')record.analysisStatus='probed';
   if(input.licenseStatus){record.license={...record.license,status:input.licenseStatus,note:input.licenseNote||record.license?.note}}
   await workflow.refreshAssetManifestFile(project,projectDir(project));
   store.save(project);
   if(project.revisions.plan)workflow.replan(id,`素材 ${record.relativePath} 的说明或授权已修改，请重新核对制作方案`);
   result=record;break;
  }
  case 'assets/needs':{
   const project=store.get(id);
   if(store.jobs(id).some((job:any)=>['queued','running'].includes(job.status)))throw new Error('已有任务正在执行，请等待完成后再修改素材需求');
   if(!input.needs||!Array.isArray(input.needs))throw new Error('素材需求格式错误');
   project.assetNeeds=project.assetNeeds?.map((need:any)=>{const update=input.needs.find((item:any)=>item.id===need.id);return update?{...need,...update}:need})||input.needs;
   store.save(project);
   if(project.revisions.plan)workflow.replan(id,'素材需求清单已修改，请重新规划并核对每个镜头的素材引用');
   result=project.assetNeeds;break;
  }
  case 'needs/supply':result=workflow.supplyNeed(id,input);break;
  case 'preset':{
   const project=store.get(id);
   if(project.status!=='CREATED')throw new Error('项目已开始，不能更换制作预设；请新建项目');
   const preset=assertPreset(input.preset);
   project.preset=preset.id;project.config.preset=preset.id;
   for(const stage of ['plan','keyframes','storyboard','production'])project.config[stage]=preset.builtin?(()=>{const next={...project.config[stage]};delete next.skill;return next})():{...project.config[stage],skill:preset.skillId};
   store.save(project);result=project.config;break;
  }
  default:throw new Error('未知项目操作');
 }
 json(res,200,result);return true;
}
export const __test={presets};
