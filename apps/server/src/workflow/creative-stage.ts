import {isScriptFirstProject} from '../../../../packages/shared/src/review.ts';
import {collectKeyframes,snapshotKeyframes} from '../artifacts/keyframes.ts';
import {hasCompletePlanPreview} from '../../../../packages/shared/src/review.ts';
import {createActivitySink} from '../agents/activity-store.ts';
import {randomUUID} from 'node:crypto';
import {mkdir,writeFile,readFile,cp} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import path from 'node:path';
import {manifestDigest} from '../artifacts/comp-resume.ts';
import {assert,hash,validateCreativePlan,aspectWarning,planDecision,scriptNarrationChanged} from '../../../../packages/shared/src/contracts.ts';
import {checkSubtitleConsistency,validateMediaPlan} from '../media/quality.ts';
import {buildTimelineProject} from '../artifacts/timeline.ts';
import {ensureNativePublicAssets} from './native-public.ts';
import {safeFile,fileHash} from '../artifacts/collector.ts';
import {flowFor} from './flow.ts';
import {recipeApplies,planBaselineDigest} from './recipe.ts';
import {assertProductionGate} from './production.ts';
import {prepareCreativeContext,writeTaskContext,buildCreativePrompt,resolveAgent,effectiveCreationConfig} from './creative-context.ts';
import {initRecipeRun,startRecipeProgress,syncRecipeProgress,markRecipeNode,enforceRecipePlanGate,explicitPlanApproval,needsRecipeSelfCheck,enforceRecipeSelfCheck,recipeCorrectionPrompt,recipeCheckRequiredForAudio} from './recipe-runtime.ts';
import {finishRecipeJob} from './recipe.ts';
import {studioSourceDigest} from '../../../../packages/shared/src/studio-check.ts';
import {publishFinalPreview,watchCreativePreview,previewMatchesManifest} from '../artifacts/live-preview.ts';
import {sourceDigestOf,previewDigestOf,revisionHashV2,revisionHashInput,CURRENT_HASH_VERSION,hashPlanRevision,approvalPlanDecision} from './revision-hash.ts';
import {setState} from './transitions.ts';
import {sceneContentHashes,changedMaterialScenes} from '../artifacts/nmt-cache.ts';

// The single creative execution entry. Every creative intent — new project
// plan, formal production, revision, conversation and optional audio review —
// goes through runCreativeStage: one context, one Agent session, one result
// handler. Skills, references, scripts, storyboards and helper files are
// optional inputs; completion is based on an actually playable work.

function isTransientAgentFailure(error:any){
 const detail=`${error?.message||''} ${error?.code||''} ${error?.status||''}`;
 return /overloaded|too many requests|rate.?limit|\b429\b|\b529\b|\b503\b|temporarily unavailable|server busy|服务繁忙|过载/i.test(detail);
}
function waitForRetry(signal:AbortSignal,ms:number){
 return new Promise<void>(resolve=>{
  if(signal.aborted)return resolve();
  const timer=setTimeout(done,Math.max(0,ms));
  function done(){signal.removeEventListener('abort',done);clearTimeout(timer);resolve()}
  signal.addEventListener('abort',done,{once:true});
 });
}

export async function executeCreativeAgent({ctx,project,job,cwd,prompt,fallbackPrompt,readDirs,onLog,phaseLabel='AI 执行'}:{
 ctx:any;project:any;job:any;cwd:string;prompt:string;fallbackPrompt:()=>Promise<string>;readDirs?:string[];onLog:(text:string)=>void;phaseLabel?:string;
}){
 const {agent,config}=resolveAgent(ctx,project,job.reviewStage||job.stage,job.reviewAgent);

 const activity=createActivitySink(job,()=>ctx.store.job(job));
 const onSession=(sessionId:string)=>{
  if(job.sessionId===sessionId)return;
  job.sessionId=sessionId;ctx.store.job(job);
  saveAgentSession(project,config,agent.id,sessionId,job);
  ctx.store.save(project);
 };
 const started=Date.now();
 const stopProgress=job?.recipe?.steps?.length?startRecipeProgress(ctx,job,cwd):()=>{};
 let result:any;
 let usage:any=null,callError:any=null;
 const actualResume=Boolean(job.sessionId);
 const call=()=>agent.execute({...job._task,sessionId:job.sessionId,model:config.model,effort:config.effort||null},{
  cwd,prompt,onLog,signal:ctx.abort.signal,readDirs:readDirs&&readDirs.length?readDirs:undefined,
  onSession,fallbackPrompt,onEvent:activity.onEvent,
 });
 const remember=(error:any)=>{if(error?.sessionId){job.sessionId=error.sessionId;saveAgentSession(project,config,agent.id,error.sessionId,job);ctx.store.job(job);ctx.store.save(project)}};
 try{
  result=await call();
 }catch(first:any){
  remember(first);
  if(!ctx.abort.signal.aborted&&isTransientAgentFailure(first)){
   // 参考 OpenTake：模型繁忙/暂时不可用只自动重试一次，保留会话与工程，不让用户看到一次瞬时失败。
   onLog(`\n[自动重试] ${phaseLabel}遇到临时失败（${String(first.message||'').slice(0,120)}），稍后重试一次。\n`);
   await waitForRetry(ctx.abort.signal,Number(process.env.MV_AGENT_BUSY_RETRY_MS||3000));
   if(!ctx.abort.signal.aborted){
    try{result=await call()}catch(second:any){remember(second);callError=second;second.message=`${phaseLabel}失败：${second.message}`;throw second}
   }
  }
  if(!result){callError=first;first.message=`${phaseLabel}失败：${first.message}`;throw first}
 }finally{
  stopProgress();
  if(job?.recipe?.steps?.length){await syncRecipeProgress(job,cwd);ctx.store.job(job)}
  activity.finish();
  const durationMs=Date.now()-started;
  usage=result?.usage||callError?.usage||null;
  if(usage){
   job.usage=mergeUsage(job.usage,usage);
  }
  job.agentDurationMs=(job.agentDurationMs||0)+durationMs;
  job.agentCalls=[...(job.agentCalls||[]),{at:new Date().toISOString(),durationMs,resume:actualResume,model:config.model||null,agent:agent.id,usage,status:ctx.abort?.signal?.aborted?'cancelled':callError?'failed':'completed',...(callError?{error:callError.message}:{})}];
  ctx.store.job(job);
 }
 if(result?.sessionId){job.sessionId=result.sessionId;saveAgentSession(project,config,agent.id,result.sessionId,job);ctx.store.job(job);ctx.store.save(project)}
 return result||{};
}

function saveAgentSession(project:any,config:any,agentId:string,sessionId:string,job:any){
 const previous=project.agentSession;
 const skillKey=(config.skillIds||[])[0]||null;
 if(previous&&previous.sessionId===sessionId&&previous.stage===job.stage&&previous.jobId===job.id)return;
 project.agentSession={
  agent:agentId,
  model:config.model||null,
  effort:config.effort||null,
  skill:skillKey,
  skillIds:[...(config.skillIds||[])],
  skillFingerprints:job.methodFingerprints||[],
  artifact:config.artifact||null,
  sessionId,stage:job.stage,jobId:job.id,at:new Date().toISOString(),
 };
}

function mergeUsage(previous:any,next:any){
 if(!next||typeof next!=='object')return previous||next;
 if(!previous||typeof previous!=='object')return next;
 const out:any={...previous};
 const sum=(key:string)=>{
  const a=Number(previous[key]),b=Number(next[key]);
  if(!Number.isFinite(a)&&!Number.isFinite(b))return;
  out[key]=(Number.isFinite(a)?a:0)+(Number.isFinite(b)?b:0);
 };
 for(const key of ['cached_input_tokens','request_count','input_tokens','output_tokens','cache_read_input_tokens','cache_creation_input_tokens','total_tokens','inputTokens','outputTokens','cacheReadInputTokens','cacheCreationInputTokens','reasoning_output_tokens'])sum(key);
 if(next.last_request_input_tokens!=null)out.last_request_input_tokens=next.last_request_input_tokens;
 if(next.requests)out.requests=[...(previous.requests||[]),...next.requests];
 if(next.scope)out.scope=next.scope;
 return out;
}

function resumeCandidate(project:any,config:any,agentId:string,job:any){
 const session=project.agentSession;
 if(!session?.sessionId)return null;
 // Resume an interrupted task or a question in its original conversation.
 // Independent work reads the saved project state instead of replaying tool history.
 if(!job.sessionId&&!job.interactionAnswer&&!job.retryOfFailed&&!job.resumeFromJobId)return null;
 const skills=[...(session.skillIds||(session.skill?[session.skill]:[]))];
 const sameSkills=JSON.stringify(skills)===JSON.stringify([...(config.skillIds||[])]);
 if(session.agent!==agentId)return null;
 if((session.model||null)!==(config.model||null))return null;
 if((session.effort||null)!==(config.effort||null))return null;
 if(!sameSkills)return null;
 if(session.skillFingerprints&&JSON.stringify(session.skillFingerprints)!==JSON.stringify(job.methodFingerprints||[]))return null;
 if(job.sessionId&&job.sessionId!==session.sessionId)return null;
 return session.sessionId;
}

function planObjectFromContext({project,agentResult,artifact}:{project:any;agentResult:any;artifact:any}){
 const previous=project.revisions?.plan?.plan;
 const summary=String(agentResult?.summary||'').trim();
 if(previous&&typeof previous==='object'&&previous.schemaVersion===2&&!summary)return previous;
 if(artifact?.scenes?.length){
  return validateCreativePlan({
   schemaVersion:2,
   understanding:{summary:summary||project.brief},
   style:{direction:'由 AI 按素材与需求确定'},
   assets:{existing:(project.assets||[]).map((asset:any)=>asset.relativePath),needs:[]},
   scenes:artifact.scenes.map((scene:any)=>({id:scene.id,purpose:scene.design||'',narration:scene.narration||'',visual:scene.design||'',durationSeconds:Number(((scene.durationFrames||30)/(artifact.fps||30)).toFixed(2)),assets:scene.assets||[]})),
   skillSources:[],...(summary?{summary}:{}),
  });
 }
 const script=project.script;
 if(script?.paragraphs?.length||script?.text){
  return validateCreativePlan({
   schemaVersion:2,understanding:{summary:summary||script.title||'导演脚本'},style:{direction:''},
   assets:{existing:(project.assets||[]).map((asset:any)=>asset.relativePath),needs:[]},
   scenes:[],script,skillSources:[],
  });
 }
 assert(summary,'Agent 没有返回实际方案、创作决定或可审核作品');
 return validateCreativePlan({schemaVersion:2,understanding:{summary},style:{direction:''},assets:{existing:(project.assets||[]).map((asset:any)=>asset.relativePath),needs:[]},scenes:[],skillSources:[]});
}

async function readOptionalPlan(cwd:string){
 for(const name of ['creative-plan.json','plan.json','skills_producer/context/creative-plan.json']){
  try{
   const raw=JSON.parse(await readFile(path.join(cwd,...name.split('/')),'utf8'));
   if(raw&&typeof raw==='object'&&!Array.isArray(raw))return raw;
  }catch{}
 }
 return null;
}

async function ingestOptionalScript(ctx:any,project:any,cwd:string,projectDir:string,onLog:any,options:any={}){
 try{
  if(!existsSync(path.join(cwd,'creative-script.json')))return false;
  return await ctx.ingestStageScript(project,cwd,projectDir,onLog,options);
 }catch(error:any){onLog(`\n[创作脚本] 读取失败（不阻塞交付）：${error.message}\n`);return false}
}

export async function collectArtifact({ctx,project,cwd,job,config,prepared}:any){
 const stage=job.reviewStage||(['conversation','editor-apply','review-repair','audio-review','workbench-preview'].includes(job.stage)?'production':job.stage);
 config||=effectiveCreationConfig(project,stage);
 prepared||={config,skillIds:config.skillIds||[],primarySkill:ctx.skills?.[config.skillIds?.[0]]};
 if(stage==='keyframes'&&isScriptFirstProject(project)){
  const manifest=await collectKeyframes(cwd,ctx.abort?.signal);
  manifest.adapterId=config.artifact;
  return {manifest,artifact:manifest.storyboard,quality:{},prepared,exportability:{exportable:false}};
 }
 const collector=ctx.artifacts[config.artifact];
 let manifest:any=null,verifiedVideo:any=null,exportability:any=null;
 try{
  await ensureNativePublicAssets(cwd);
  manifest=await collector.collect(cwd,stage,{preview:job.livePreview});
 }catch(error:any){
  // A failed collector is not evidence of a valid exportable project. Only a
  // genuinely unindexed, uniquely identified real video can use a fallback;
  // broken indexes, missing dependencies and unsafe paths must remain failures.
  const live=job.livePreview;
  const noIndex=String(error.message).startsWith('未找到产物索引 studio-artifacts.json')&&
   !['studio-artifacts.json','artifact.json'].some(name=>existsSync(path.join(cwd,name)));
  if(!noIndex||live?.kind!=='video'||live.verified!==true||live.stale===true||live.sourceSelection!=='unique-unindexed'||!live.source){
   throw new Error(`Agent 没有产出可交付的作品或可渲染工程（已有实时预览保留）：${error.message}`);
  }
  const media=verifiedVideo=await probeDeliveryVideo(cwd,live.source,ctx.abort?.signal);
  if(media.sha256!==live.contentHash)throw new Error('现成视频已变化，需重新核验预览');
  const {durationSeconds,fps,width,height}=media;
  const storyboard={schemaVersion:1,fps,width,height,scenes:[{id:'full',startFrame:0,durationFrames:Math.max(1,Math.round(durationSeconds*fps)),narration:'',design:'已核验视频整体',assets:[]}],previewPath:live.source};
  manifest={schemaVersion:1,artifacts:[{path:live.source,type:'video',sha256:media.sha256}],storyboard,engine:'preview',source:null,preview:live.source,timeline:null,comp:null,audio:null,shotbook:null,motionSources:{},warnings:[],nmt:null,htmlEntry:null,previewOnly:true,workDir:cwd,stage:job.stage};
 }
 manifest.adapterId=config.artifact;
 const artifact=manifest.storyboard;
 if(!artifact.narrationAsset&&project.revisions?.plan?.plan?.understanding?.narrationAsset)artifact.narrationAsset=project.revisions.plan.plan.understanding.narrationAsset;
 const warnings:string[]=[...(manifest.warnings||[])];
 const aspectNote=aspectWarning(project.aspect,artifact);if(aspectNote)warnings.push(aspectNote);
 if(manifest.engine==='timeline'){
  const timelineProject=await buildTimelineProject({cwd,storyboard:artifact,assetManifest:project.assetManifest,timelineFile:manifest.timeline||'timeline.json'}).catch((error:any)=>{throw new Error(`时间轴编译失败：${error.message}`)});
  artifact.timeline=timelineProject.timeline;artifact.renderEngine='timeline';artifact.timelineWarnings=timelineProject.warnings;artifact.placeholderScenes=timelineProject.placeholderScenes;
  warnings.push(...timelineProject.warnings);
 }else if(manifest.engine==='nmt'){
  artifact.renderEngine='nmt';artifact.nmt=manifest.nmt;const {autoNarrationTrack}=await import('./material-ops.ts');autoNarrationTrack(cwd,artifact);
 }else if(manifest.engine==='comp'){
  artifact.renderEngine='comp';artifact.compPath=manifest.comp;artifact.compAudio=manifest.audio;
  const skill=prepared.primarySkill;
  artifact.compRenderer=typeof skill?.compRenderer==='function'?await skill.compRenderer():null;
 }else if(manifest.engine==='html'){
  artifact.renderEngine='html';artifact.htmlEntry=manifest.htmlEntry||'index.html';
  // Plain HTML has no deterministic render protocol: preview only unless an
  // indexed video or a declared export method exists.
  const canExport=await htmlExportCapability(cwd,artifact,manifest);
  manifest.htmlExportable=canExport.exportable;
  exportability={exportable:canExport.exportable,reason:canExport.reason,protocol:canExport.protocol,previewOnly:!canExport.exportable};
  if(canExport.reason)warnings.push(canExport.reason);
 }else if(manifest.engine==='preview'||manifest.previewOnly){
  artifact.renderEngine='preview';artifact.previewPath=manifest.preview;
 }else{
  artifact.renderEngine='native';
 }
 artifact.source=manifest.source;artifact.previewPath=manifest.preview;artifact.requireAudio=Boolean(artifact.narrationAsset);
 if(artifact.renderEngine==='preview'){
  verifiedVideo||=await probeDeliveryVideo(cwd,artifact.previewPath,ctx.abort?.signal);
  const indexed=manifest.artifacts?.find((item:any)=>item.path===artifact.previewPath);
  assert(indexed?.sha256===verifiedVideo.sha256,'现成视频文件核验与产物索引不一致，需重新核验预览');
 }
 // Legacy keyframes stage: retain existing keyframe fields if the agent only
 // rendered a full storyboard, and generate simple fallback SVG frames when a
 // test/skill omits them. New projects do not run this stage automatically.
 if(job.stage==='keyframes'){
  try{
   const {ensureStoryboardKeyframes}=await import('../artifacts/style-frames.ts');
   const prior=project.revisions?.keyframes?.artifact;
   if(prior&&Array.isArray(prior.scenes))for(const scene of artifact.scenes||[]){const old=prior.scenes.find((item:any)=>item.id===scene.id);if(old&&(!scene.keyframes||!scene.keyframes.length)&&old.keyframes?.length)scene.keyframes=old.keyframes}
   const result=await ensureStoryboardKeyframes({cwd,artifact,project,assetManifest:project.assetManifest});
   if(result.warnings?.length)warnings.push(...result.warnings);
   if(result.changed){const boardFile=path.join(cwd,'storyboard.json');if(existsSync(boardFile))await writeFile(boardFile,JSON.stringify(artifact,null,2));try{const fresh=await ctx.artifacts[prepared.config.artifact].collect(cwd,job.stage);manifest.artifacts=fresh.artifacts;manifest.storyboard=artifact}catch{}}
  }catch(error:any){warnings.push(`关键帧补齐提示：${error.message}`)}
 }
 const nativeWorkflow=manifest.engine==='nmt'?null:(prepared.primarySkill?.nativeWorkflow||null);
 if(nativeWorkflow?.requiresShotbook&&!manifest.shotbook)warnings.push('缺少 Skill 要求的 SHOTBOOK：studio-artifacts.json 未索引 SHOTBOOK 文件（继续交付，请在审核时确认）');
 if(nativeWorkflow?.engine==='native'&&(manifest.engine!=='native'||!manifest.source))warnings.push('该 Skill 通常要求原生 Remotion 工程，本次产物未提供原生工程索引（按现有产物继续）');
 if(nativeWorkflow?.enforceMotionSources){
  const missing:string[]=[];
  for(const scene of artifact.scenes||[])for(const ref of scene.motionRefs||[]){const id=typeof ref==='string'?ref:ref?.id;if(id&&!manifest.motionSources?.[id])missing.push(`${scene.id}: ${id}`)}
  if(missing.length)warnings.push('以下动效卡已声明复用，但 studio-artifacts.json.motionSources 未登记工程内卡片源码：'+missing.join('、'));
 }
 if(artifact.scenes?.some((scene:any)=>scene.motionRefs?.length)){
  const families=[...(prepared.skillIds||[])].filter(Boolean);const known=new Set<string>();
  for(const family of families){const adapter=ctx.skills?.[family];if(adapter&&typeof adapter.motionLibrary==='function'){try{for(const recipe of await adapter.motionLibrary())known.add(recipe.id)}catch{}}}
  try{const {motionCoverage}=await import('./guards.ts');warnings.push(...motionCoverage(artifact,known,families.join('+')||'未选择 Skill'))}catch{}
 }
 try{
  const {assetCoverageWarnings,planCoverageWarnings}=await import('./guards.ts');
  const plan=project.revisions?.plan?.plan;
  if(plan){warnings.push(...planCoverageWarnings(artifact,plan));warnings.push(...assetCoverageWarnings(artifact,plan,(project.assetManifest?.assets||[]).map((asset:any)=>asset.relativePath)))}
  else{
   const declared=new Set((project.assetManifest?.assets||[]).map((asset:any)=>asset.relativePath));
   const unknown:string[]=[];for(const scene of artifact.scenes||[])for(const rel of scene.assets||[])if(!declared.has(rel)&&!declared.has(String(rel).replace(/^public\/assets\//,'')))unknown.push(`${scene.id}: ${rel}`);
   if(unknown.length)warnings.push(`产物引用了未登记的素材（可能是新文件或编造路径）：${unknown.join('、')}`);
  }
 }catch{}
 if(Array.isArray(artifact.scenes)){
  const unfinished=artifact.scenes.filter((scene:any)=>/待制作|占位|placeholder/i.test(scene.design||'')||/placeholder/i.test(scene.implementation?.componentId||'')).map((scene:any)=>scene.id);
  if(unfinished.length)warnings.push(`以下镜头仍留有待制作或占位标记：${unfinished.join('、')}`);
 }
 if(job.stage==='storyboard'){
  const missing=(artifact.scenes||[]).filter((scene:any)=>!Array.isArray(scene.keyframes)||!scene.keyframes.length).map((scene:any)=>scene.id);
  if(missing.length)warnings.push(`以下镜头缺少多节点关键帧设计（对应问题场景/片段不只开头）：${missing.join('、')}。可在返修意见中要求补齐每镜入场/中段/落定关键帧`);
 }
 // Objective media facts only; no visual AI/Q&A loops or forced report files.
 const quality:any={};
 quality.subtitleConsistency=await checkSubtitleConsistency(cwd,artifact,project.script||project.revisions?.plan?.plan?.script);
 try{
  const planWarnings=await validateMediaPlan(cwd,artifact,project.assetManifest,manifest);
  quality.media={assetReferences:planWarnings.assetReferences,narrationDuration:planWarnings.narrationDuration,narrationAsset:planWarnings.narrationAsset,missingAssets:planWarnings.missingAssets,warnings:planWarnings.warnings,checkedAt:planWarnings.checkedAt};
  warnings.push(...planWarnings.warnings);
 }catch{}
 if(artifact.htmlEntry){
  const protocol=await htmlProtocolInfo(cwd,artifact.htmlEntry);
  quality.html=protocol;
  if(!protocol.renderAt)warnings.push('网页作品未声明可寻址的 renderAt/__seek 协议：可直接浏览器预览，正式视频导出需要可渲染工程或现成视频');
  if((protocol.error))warnings.push(`网页入口读取失败：${protocol.error}`);
 }else if(verifiedVideo){
  quality.mediaProbe={durationSeconds:verifiedVideo.durationSeconds,width:verifiedVideo.width,height:verifiedVideo.height,hasAudio:verifiedVideo.hasAudio};
 }else if(artifact.previewPath){
  try{
   const {run}=await import('../agents/process.ts');
   const info=JSON.parse(await run('ffprobe',['-v','error','-show_entries','format=duration:stream=codec_type,width,height,r_frame_rate','-of','json',await safeFile(cwd,artifact.previewPath)],{timeout:15000}));
   const video=info.streams?.find((stream:any)=>stream.codec_type==='video');
   quality.mediaProbe={durationSeconds:Number(info.format?.duration)||null,width:Number(video?.width)||null,height:Number(video?.height)||null,hasAudio:info.streams?.some((stream:any)=>stream.codec_type==='audio')||false};
  }catch(error:any){quality.mediaProbe={error:error.message};warnings.push(`现成视频核验失败：${error.message}`)}
 }
 artifact.reviewWarnings=[...new Set(warnings)];
 return {manifest,artifact,quality,prepared,exportability:exportability||await workExportable({cwd,artifact,manifest})};
}

async function htmlProtocolInfo(cwd:string,entry:string){
 try{
  const source=await readFile(await safeFile(cwd,entry),'utf8');
  return {renderAt:/renderAt\s*=/.test(source)||/function\s+renderAt\b/.test(source)||/__seek\s*=/.test(source)||/function\s+__seek\b/.test(source),ready:/(window\.)?ready\s*=/.test(source)||/__ready\s*=/.test(source)||/Object\.defineProperty\s*\(\s*window\s*,\s*['"]ready['"]/.test(source),error:null};
 }catch(error:any){return {renderAt:false,ready:false,error:error.message}}
}

async function probeDeliveryVideo(cwd:string,relative:string,signal?:AbortSignal){
 const file=await safeFile(cwd,relative);
 const {run}=await import('../agents/process.ts');
 const info=JSON.parse(await run('ffprobe',['-v','error','-show_entries','format=duration:stream=codec_type,width,height,r_frame_rate','-of','json',file],{signal,timeout:15000}));
 const video=info.streams?.find((stream:any)=>stream.codec_type==='video');
 const durationSeconds=Number(info.format?.duration),width=Number(video?.width),height=Number(video?.height);
 const [num,den=1]=String(video?.r_frame_rate||'0/1').split('/').map(Number),fps=num/den;
 assert(video&&Number.isFinite(durationSeconds)&&durationSeconds>0&&Number.isFinite(fps)&&fps>0&&Number.isInteger(width)&&width>0&&Number.isInteger(height)&&height>0,'现成视频缺少有效视频流、时长、帧率或画幅');
 await run('ffmpeg',['-v','error','-xerror','-i',file,'-t','0.3','-f','null','-'],{signal,timeout:15000});
 return {durationSeconds,fps,width,height,hasAudio:Boolean(info.streams?.some((stream:any)=>stream.codec_type==='audio')),sha256:await fileHash(file)};
}

// A stale player keeps the last verified snapshot visible; it cannot prove
// a newer authored work. Only this job's separately verified review movie can
// substitute for stale live evidence at formal delivery.
export async function verifyCurrentReviewVideo(projectDir:string,job:any,signal?:AbortSignal){
 const relative=path.posix.join('previews',job.id+'.mp4');
 try{
  const media=await probeDeliveryVideo(projectDir,relative,signal);
  return {kind:'video',jobId:job.id,path:relative,verified:true,contentHash:media.sha256,durationSeconds:media.durationSeconds,hasAudio:media.hasAudio};
 }catch(error:any){throw new Error('新作品实时预览尚未通过核验，且没有本次任务已核验的审核视频；保留上一有效预览：'+error.message)}
}

async function htmlExportCapability(cwd:string,artifact:any,manifest:any){
 // The renderer can reuse an actual indexed video, not an arbitrary media
 // dependency or a claimed JavaScript/export method. HTML with a seek API can
 // be registered as NMT/comp when its real render contract is supplied.
 const candidate=manifest.preview||artifact.previewPath;
 const indexed=(manifest.artifacts||[]).find((item:any)=>item.path===candidate&&item.sha256);
 if(candidate&&indexed){
  try{const media=await probeDeliveryVideo(cwd,candidate);if(media.sha256===indexed.sha256)return {exportable:true,video:candidate,protocol:'existing-video'}}catch{}
 }
 return {exportable:false,reason:'普通网页动画没有已接入的可验证导出能力：可预览，成片交付需要可渲染工程或已核验的视频'};
}

async function prepareAudioReview({ctx,project,cwd,projectDir,job,prepared,onLog}:any){
 const {extractMix}=await import('./material-ops.ts');
 const revision=project.revisions?.production;
 if(!revision?.artifact)throw new Error('当前项目还没有成片，无法做音频校准');
 const {manifest,artifact}=await collectArtifact({ctx,project,cwd,job,prepared});
 const previewSource=path.join(projectDir,'previews',revision.jobId+'.mp4');
 let sourceOutput=existsSync(previewSource)?previewSource:null;
 if(!sourceOutput){const actual=path.join(cwd,'.studio-render','audio-review-input.mp4');await mkdir(path.dirname(actual),{recursive:true});await ctx.renderer.render(cwd,artifact,actual,'preview',{manifest,signal:ctx.abort.signal,onLog,loudness:recipeApplies(project)});sourceOutput=actual}
 if(ctx.abort.signal.aborted)throw new Error('用户取消');
 job.audioReviewSource=sourceOutput;
 const mix=await extractMix(cwd,sourceOutput);
 if(!mix)throw new Error('当前成片没有可用的音轨，无法做音频校准');
 job.mixManifest=mix;
 job.audioReviewBeforeSnapshots=await sceneContentHashes(cwd,artifact);
 const {syncMaterialSound}=await import('../material/sfx.ts');
 job.audioReviewBeforeCues=hash((await syncMaterialSound({cwd,artifact})).events);
 onLog(`\n[音频校准] 平台已从当前成片抽出实际混音 ${mix.file}（sha256 ${String(mix.sha256||'').slice(0,12)}）\n`);
 return {manifest,artifact,sourceOutput,mix};
}

async function finalizeUnifiedAudioReview({ctx,project,cwd,projectDir,job,prepared,onLog,runAgentRound}:any){
 const {runMaterialQa}=await import('../material/qa.ts');
 const {syncMaterialSound,readSfxIndex}=await import('../material/sfx.ts');
 const {extractMix}=await import('./material-ops.ts');
 const {sceneContentHashes,changedMaterialScenes}=await import('../artifacts/nmt-cache.ts');
 const revision=project.revisions?.production;
 if(!revision?.artifact)throw new Error('当前项目还没有成片，无法做音频校准');
 const config=prepared.config;
 let current=await collectArtifact({ctx,project,cwd,job,prepared});
 let artifact=current.artifact,manifest=current.manifest;
 const previewOutput=path.join(projectDir,'previews',job.id+'.mp4');
 await mkdir(path.dirname(previewOutput),{recursive:true});
 let synced:any=await syncMaterialSound({cwd,artifact});
 let lastSnapshots:any=job.audioReviewBeforeSnapshots||await sceneContentHashes(cwd,artifact);
 let lastCuesHash=job.audioReviewBeforeCues||hash(synced.events);
 let currentMix=job.mixManifest;
 let currentOutput=job.audioReviewSource||path.join(projectDir,'previews',revision.jobId+'.mp4');
 const changedScenes:string[]=[];
 // At most one re-compose + one verification round after visual/sound changes.
 for(let round=1;round<2;round++){
  const snapshots=await sceneContentHashes(cwd,artifact);
  const changed=changedMaterialScenes(lastSnapshots,snapshots);
  synced=await syncMaterialSound({cwd,artifact,changedSceneIds:changed.length?changed:undefined});
  lastSnapshots=snapshots;
  for(const id of changed)if(!changedScenes.includes(id))changedScenes.push(id);
  const cuesHash=hash(synced.events);
  const cuesChanged=cuesHash!==lastCuesHash;lastCuesHash=cuesHash;
  if(!changed.length&&!cuesChanged)break;
  onLog(`\n[音频校准] 检测到变化：镜头 ${changed.join('、')||'无'}${cuesChanged?'；声音 cue 有变化':''}；重新合成整片并再次复核…\n`);
  const rerenderOutput=path.join(cwd,'.studio-render','audio-review.mp4');
  await mkdir(path.dirname(rerenderOutput),{recursive:true});
  try{await ctx.renderer.render(cwd,artifact,rerenderOutput,'preview',{manifest,partial:false,forceSingleSample:true,onLog,signal:ctx.abort.signal,loudness:recipeApplies(project)});await cp(rerenderOutput,previewOutput)}
  catch(error:any){onLog(`\n[音频校准] 重新合成失败：${error.message}\n`);throw error}
  currentOutput=previewOutput;
  const nextMix=await extractMix(cwd,currentOutput);
  if(nextMix){currentMix=nextMix;job.mixManifest=nextMix;ctx.store.job(job)}
  // Re-run the optional review Agent against the new actual mix.
  const refreshed=await writeTaskContext({ctx,project,job,cwd,prepared,intent:'audio-review',extra:{}});
  const reviewPrompt=await buildCreativePrompt({ctx,project,job,cwd,prepared,task:refreshed.task,contextFile:refreshed.contextFile,resumable:true});
  job._task=refreshed.task;
  try{await runAgentRound(reviewPrompt,ctx)}
  finally{delete job._task}
  current=await collectArtifact({ctx,project,cwd,job,prepared});artifact=current.artifact;manifest=current.manifest;
  synced=await syncMaterialSound({cwd,artifact});
  const finalSnapshots=await sceneContentHashes(cwd,artifact);const finalCuesHash=hash(synced.events);
  assert(!changedMaterialScenes(lastSnapshots,finalSnapshots).length&&finalCuesHash===lastCuesHash,'音频复核又修改了作品，当前混音已不是对应版本；请重新核验，保留最近有效预览');
  break;
 }
 // No visual/sound change: reuse the existing playable preview for the new version.
 if(!existsSync(previewOutput)||currentOutput!==previewOutput)await cp(currentOutput,previewOutput).catch(()=>{});
 if(!existsSync(previewOutput))throw new Error('当前成片预览文件不存在，无法记录音频校准版本');
 let recipeCheckReport:any=null;
 if(recipeApplies(project)){
  const beforeDigest=String(job.recipeAudioBeforeDigest||''),afterDigest=await studioSourceDigest(cwd);
  if(recipeCheckRequiredForAudio({project,beforeDigest,afterDigest})){
   const checkInfo:any={manifest,artifact,quality:{}};
   await enforceRecipeSelfCheck({ctx,project,prepared,job,stage:'production',cwd,artifactInfo:checkInfo,allowPlatformReport:true});
   recipeCheckReport=checkInfo.quality.checkReport||null;
  }else{
   markRecipeNode(ctx,job,'code','skipped','音频校准未改作品源码','audio-review');
   markRecipeNode(ctx,job,'self-check','skipped','仅混音变化，未改源文件','audio-review');
  }
 }
 const qa=await runMaterialQa({cwd,artifact,previewFile:existsSync(previewOutput)?previewOutput:currentOutput});
 const hashInput=revisionHashInput({project,planDecision:project.revisions?.plan?.plan?planDecision(project.revisions.plan.plan):null,sourceDigest:sourceDigestOf(manifest),previewDigest:null,skillIds:prepared.skillIds||[],mediaConfig:{audioReviewJob:job.id,mixSha256:currentMix?.sha256||null}});
 const prior=project.revisions.production;
 project.revisionHistory||=[];project.revisionHistory.push({stage:'production',revision:prior});
 const soundIndex=await readSfxIndex(cwd);
 const live=job.livePreview||null;
 const currentReviewVideo=await verifyCurrentReviewVideo(projectDir,job,ctx.abort?.signal);
 const previewDigest=previewDigestOf(currentReviewVideo||live);
 (hashInput as any).previewDigest=previewDigest;
 project.revisions.production={...prior,artifactManifest:manifest,artifactAdapterId:config.artifact,artifact,cwd,jobId:job.id,hash:revisionHashV2(hashInput),hashVersion:CURRENT_HASH_VERSION,hashInput,sourceDigest:hashInput.sourceDigest,previewDigest,livePreview:null,reviewVerified:true,previewStale:false,quality:{...(prior.quality||{}),qa,currentReviewVideo,...(recipeCheckReport?{checkReport:recipeCheckReport}:{})},draft:{...(prior.draft||{}),preview:path.posix.join('previews',job.id+'.mp4'),playerUrl:live?.url||`/player/${project.id}/${job.id}/index.html`,qa,changedScenes,mix:currentMix,sound:{assets:Object.keys(soundIndex.assets||{}).length,events:synced.events?.length||0}},createdAt:new Date().toISOString()};
 await writeFile(path.join(projectDir,'.studio','render-manifest.json'),JSON.stringify(project.revisions.production,null,2)).catch(()=>{});
 await ctx.syncWorkspace(projectDir,project,onLog);
 ctx.invalidate(project,'production');delete project.outputJob;
 ctx.openCheckpoint(project,'delivery');setState(project,'DELIVERY_REVIEW',x=>ctx.store.save(x));
 job.status='completed';ctx.store.job(job);ctx.store.save(project);
 return false;
}

async function savePlanRevision({ctx,project,cwd,projectDir,job,plan,prepared,artifactInfo,onLog,draftSnapshot}:any){
 if(ctx.abort.signal.aborted)throw new Error('用户取消');
 const incomingScript=plan.script??null;
 const script=incomingScript??project.script??null;
 // 方案里的导演脚本是本轮讨论后的最新版本：更新项目脚本并保留历史版本。
 if(incomingScript&&hash(incomingScript)!==hash(project.script||null)){
  if(project.script){project.scriptHistory||=[];project.scriptHistory.push({script:project.script,updatedAt:project.scriptUpdatedAt||null})}
  project.script=incomingScript;project.scriptUpdatedAt=new Date().toISOString();
 }
 // Warning-only checks: unknown motion cards remain in the plan and are shown
 // for review; observed Skill reads are recorded as evidence when transcripts exist.
 const motionFamilies=[...(prepared.skillIds||[])].filter(Boolean);
 const knownRecipes=new Set<string>();
 for(const family of motionFamilies){const adapter=ctx.skills?.[family];if(adapter&&typeof adapter.motionLibrary==='function'){try{for(const recipe of await adapter.motionLibrary())knownRecipes.add(recipe.id)}catch{}}}
 const fakeCards:string[]=[];
 for(const scene of plan.scenes||[])for(const motion of scene.motion||[])if(motion.kind==='motion_recipe'){
  const id=typeof motion.id==='string'?motion.id:null;
  if(!id||!knownRecipes.has(id))fakeCards.push(`${scene.id}: ${id||'（未写 ID）'}`);
 }
 if(fakeCards.length)plan.warnings=[...new Set([...(plan.warnings||[]),`以下动效配方尚未在注册表核实（${motionFamilies.join('+')||'未选择 Skill'}），待审核：${fakeCards.join('、')}`])];
 if(project.referenceBreakdown){
  try{const {validateReferenceShifts}=await import('../breakdown/reference.ts');const alignment=validateReferenceShifts(plan,project.referenceBreakdown);if(alignment.problems.length)plan.warnings=[...(plan.warnings||[]),'拆片复刻对齐表提示：'+alignment.problems.join('；')];if(alignment.warnings.length)plan.warnings=[...(plan.warnings||[]),...alignment.warnings]}
  catch{}
 }
 let evidence:any=null;
 try{
  const {observedReads}=await import('../agents/reads.ts');const {verifySkillSources}=await import('../../../../packages/shared/src/contracts.ts');
  const reads=observedReads(String(job.log||''),cwd);
  const roots=[...await Promise.all((prepared.skillIds||[]).map(async(id:string)=>{const adapter=ctx.skills?.[id];if(typeof adapter?.readDirs==='function')return adapter.readDirs().catch(()=>[]);return[]})).then(lists=>lists.flat()),cwd];
  const observed=reads.paths.length?reads.paths:reads.toolEvents>0?[]:undefined;
  evidence=verifySkillSources({claimed:plan.skillSources||[],observed,roots});
  if(evidence?.missing?.length)plan.warnings=[...new Set([...(plan.warnings||[]),`Skill 资源核对提示：${evidence.readEvidence}`])];
 }catch(error:any){onLog(`\n[Skill 证据] 核对失败（不阻塞）：${error.message}\n`)}
 project.skillVersions||={};
 for(const manifest of prepared.skillManifest||[])project.skillVersions[manifest.id]={version:manifest.version,fingerprint:manifest.fingerprint,license:manifest.license||null,at:new Date().toISOString()};
 const prior=project.revisions?.plan;
 const wasApproved=project.checkpoints?.plan?.status==='approved';
 let planHashFields=hashPlanRevision(project,plan,script);
 // Visual-only edits to a draft preserve the actual approved decision and
 // script snapshot. A new direction, real narration/timing, selected input or
 // Skill version must instead receive another plan approval.
 if(!isScriptFirstProject(project)&&wasApproved&&prior&&hash(approvalPlanDecision(prior.plan))===hash(approvalPlanDecision(plan))&&!scriptNarrationChanged(prior.script||prior.plan?.script,script)){
  const candidate={...planHashFields.hashInput,script:prior.script||prior.plan?.script||null};
  const oldInput=prior.hashInput;
  if(!oldInput?.plan||hash({...oldInput,plan:approvalPlanDecision(prior.plan),script:prior.script||prior.plan?.script||null})===hash(candidate)){
   planHashFields={hash:prior.hash,hashVersion:prior.hashVersion,hashInput:prior.hashInput};
   plan=prior.plan;
  }
 }
 const planHash=planHashFields.hash;

 const live=job.livePreview||null;
 let draftIssues:any[]=[];
 try{const {readDraftIssues}=await import('./material-ops.ts');draftIssues=await readDraftIssues(cwd)}catch{}
 const revision:any={
  plan,script:wasApproved&&prior?.hash===planHash?(prior.script||prior.plan?.script||null):script,evidence:evidence??null,styleFrames:[],cwd:projectDir,jobId:job.id,
  ...planHashFields,
  sourceDigest:artifactInfo?sourceDigestOf(artifactInfo.manifest):null,
  previewDigest:previewDigestOf(live),
  provenance:{agentId:prepared.config.agent,skillId:prepared.skillIds[0]||'platform'},
  assetManifestHash:hash(project.assetManifest||{}),
  createdAt:new Date().toISOString(),
  artifact:artifactInfo?.artifact||null,
  artifactManifest:artifactInfo?.manifest||null,
  artifactAdapterId:prepared.config.artifact,
  quality:artifactInfo?.quality||null,
  livePreview:live,
  draft:live||artifactInfo||draftIssues.length?{
   preview:live?.kind==='video'?live.source:null,
   playerUrl:live?.url||null,
   livePreview:live,
   issues:[...(artifactInfo?.artifact?.reviewWarnings||[]).map((message:string)=>({kind:'other',sceneId:null,message,source:'platform'})),...draftIssues],
   failedScenes:[],
   changedScenes:draftSnapshot?.changedScenes||[],
   sceneSnapshots:draftSnapshot?.snapshots||(artifactInfo?.artifact?.renderEngine==='nmt'?await (async()=>{try{return await sceneContentHashes(cwd,artifactInfo.artifact)}catch{return {}}})():{}),
   renderedAt:new Date().toISOString(),
  }:undefined,
 };
 try{const {mergePlanInferences}=await import('../assets/analyzer.ts');project.assetManifest=mergePlanInferences(project.assetManifest||{schemaVersion:1,assets:[]},plan,{transcript:String(job.log||''),planHash});await ctx.refreshAssetManifestFile(project,projectDir,project.assetManifest)}catch{}
 if(prior&&prior.hash!==planHash){project.revisionHistory||=[];project.revisionHistory.push({stage:'plan',revision:prior})}
 project.revisions.plan=revision;
 // Native plan files remain untouched; a summary-only plan lives in the DB.
 if(plan.script){
  const scriptFile=path.join(cwd,'creative-script.json');
  let existing:any=null;try{existing=JSON.parse(await readFile(scriptFile,'utf8'))}catch{}
  if(hash(existing)!==hash(plan.script))await writeFile(scriptFile,JSON.stringify(plan.script,null,2));
 }
 project.assetNeeds=plan.assets?.needs||project.assetNeeds||[];
 if(!wasApproved||prior?.hash!==planHash)ctx.openCheckpoint(project,'plan');
 if(wasApproved&&prior?.hash!==planHash)await invalidatePlanAndDownstream({ctx,project,onLog,reason:'方案已批准后被更新'});
 else if(!wasApproved){project.status='PLAN_REVIEW';project.checkpointState='plan'}
 await ctx.syncWorkspace(projectDir,project,onLog);
 if(job?.recipe?.steps?.length){markRecipeNode(ctx,job,'review','done','成片检查完成');markRecipeNode(ctx,job,'deliver','done','已保存版本')}
 return revision;
}

async function invalidatePlanAndDownstream({ctx,project,onLog,reason='作品修改'}:any){
 ctx.invalidate(project,'plan');delete project.outputJob;delete project.materialStrategy;
 const flow=flowFor(project);
 for(const downstream of flow.slice(1))if(project.revisions[downstream]){project.revisionHistory||=[];project.revisionHistory.push({stage:downstream,revision:project.revisions[downstream]});delete project.revisions[downstream]}
 project.status='PLAN_REVIEW';
 ctx.openCheckpoint(project,'plan');
 onLog(`\n[审批] ${reason}：方案与下游审批已失效，请重新审核。\n`);
 ctx.store.save(project);
}

async function creativeReadDirs(ctx:any,prepared:any,additional:string[]=[]){
 const skills=await Promise.all([prepared.primarySkill,...prepared.secondarySkills].filter(Boolean).map((skill:any)=>typeof skill.readDirs==='function'?skill.readDirs().catch(()=>[]):[]));
 return [...new Set<string>([...(prepared.soundDirs||[]),...(prepared.reference?.readDirs||[]),prepared.motionRoot,...additional,...(prepared.caseReferences||[]).flatMap((entry:any)=>[entry.source?.root,entry.preview?.path?path.dirname(entry.preview.path):null]),ctx.library?.root,...skills.flat()].filter(Boolean))];
}
/** Shared Agent turn used by review and native editor handoffs. They retain
 * version-specific finalization, but use exactly the same context, resume,
 * activity, cancellation and live preview lifecycle as normal creation. */
export async function executeCreativeRevision({ctx,project,job,cwd,projectDir,onLog,note,workbench,extraPrompt='',taskFields={},additionalReadDirs=[]}:any){
 const prepared=await prepareCreativeContext({ctx,project,job,cwd,projectDir,onLog,intent:'revision'});
 const {config,agent}=prepared;
 job.methodFingerprints=(prepared.skillManifest||[]).map((m:any)=>[m.id,m.fingerprint]);
 job.sessionId=resumeCandidate(project,config,agent.id,job)||undefined;
 const {task,contextFile}=await writeTaskContext({ctx,project,job,cwd,prepared,intent:'revision',extra:{note,workbench}});
 job._task={...task,...taskFields,sessionId:job.sessionId,model:config.model,effort:config.effort||null};
 const build=async(resumable:boolean)=>[await buildCreativePrompt({ctx,project,job,cwd,prepared,task:job._task,contextFile,resumable}),extraPrompt].filter(Boolean).join('\n');
 const readDirs=await creativeReadDirs(ctx,prepared,additionalReadDirs);
 const watcher=watchCreativePreview({ctx,project,job,cwd,projectDir,onLog});
 try{return await executeCreativeAgent({ctx,project,job,cwd,prompt:await build(Boolean(job.sessionId)),fallbackPrompt:()=>build(false),readDirs,onLog,phaseLabel:'创作返修'})}
 finally{delete job._task;await watcher.close();if(!ctx.abort.signal.aborted)await publishFinalPreview({ctx,project,job,cwd,projectDir,onLog})}
}

export async function saveWorkRevision({ctx,project,cwd,projectDir,job,stage,artifactInfo,prepared=artifactInfo.prepared,onLog,repairOnly,sceneId,qa,mixManifest,revisionFields={}}:any){
 if(ctx.abort.signal.aborted)throw new Error('用户取消');
 const {manifest,artifact,quality}=artifactInfo;
 const live=job.livePreview||null;
 const sourceDigest=sourceDigestOf(manifest);
 const exportable=artifactInfo.exportability||await workExportable({cwd,artifact,manifest});
 const md={fps:Number(artifact.fps)||30,width:Number(artifact.width)||1920,height:Number(artifact.height)||1080,durationSeconds:Number(artifact.scenes?.reduce((sum:number,scene:any)=>sum+Number(scene.durationFrames||0),0)||0)/(Number(artifact.fps)||30)};
 // Stale live content remains visible as history, not as proof of this source.
 const matchingLive=live?.snapshotJobId===job.id&&previewMatchesManifest(live,manifest);
 if(!matchingLive){
  if(exportable.exportable){if(quality.currentReviewVideo?.jobId!==job.id)quality.currentReviewVideo=await verifyCurrentReviewVideo(projectDir,job,ctx.abort?.signal)}
  else throw new Error('网页演示尚未通过当前实际工程的同源指纹核验');
 }
 const previewDigest=previewDigestOf(quality.currentReviewVideo||live);
 const hashInput=revisionHashInput({project,planDecision:project.revisions?.plan?.plan?planDecision(project.revisions.plan.plan):null,sourceDigest,previewDigest,skillIds:prepared.skillIds||[],mediaConfig:md});
 const revision:any={
  artifactManifest:manifest,artifactAdapterId:prepared.config.artifact,artifact,cwd,jobId:job.id,
  hash:revisionHashV2(hashInput),hashVersion:CURRENT_HASH_VERSION,hashInput,
  sourceDigest,previewDigest,quality,
  exportable:exportable.exportable,exportReason:exportable.reason||null,exportProtocol:exportable.protocol||null,
  previewOnly:Boolean(exportable.previewOnly),
  livePreview:matchingLive?live:null,
  reviewVerified:true,
  provenance:{agentId:prepared.config.agent,skillId:prepared.skillIds[0]||'platform'},
  pilot:stage==='storyboard',repairOnly:Boolean(repairOnly),sceneId:sceneId||null,
  draft:qa||mixManifest||live||quality.currentReviewVideo?{
   preview:existsSync(path.join(projectDir,'previews',job.id+'.mp4'))?path.posix.join('previews',job.id+'.mp4'):null,
   playerUrl:matchingLive?live?.url||`/player/${project.id}/${job.id}/index.html`:null,
   livePreview:matchingLive?live:null,
   qa:qa||null,
   issues:[...(artifact.reviewWarnings||[]).map((message:string)=>({kind:'other',sceneId:null,message,source:'platform'}))],
   failedScenes:[],
   changedScenes:[],
   mix:mixManifest||null,
   renderedAt:new Date().toISOString(),
  }:undefined,
  createdAt:new Date().toISOString(),
  ...revisionFields,
 };
 const prior=project.revisions?.[stage];
 if(prior){project.revisionHistory||=[];project.revisionHistory.push({stage,revision:prior})}
 project.revisions[stage]=revision;
 await mkdir(path.join(projectDir,'.studio'),{recursive:true});
 await writeFile(path.join(projectDir,'.studio',stage==='storyboard'?'storyboard.json':'render-manifest.json'),JSON.stringify({artifactManifest:manifest,artifact,cwd,jobId:job.id,hash:revision.hash,hashVersion:CURRENT_HASH_VERSION,createdAt:revision.createdAt},null,2)).catch(()=>{});
 if(stage==='storyboard'){
  ctx.openCheckpoint(project,'storyboard');
  project.status='PRODUCTION';
  setState(project,'PRODUCTION',x=>ctx.store.save(x));
 }else{
  ctx.openCheckpoint(project,'delivery');
  setState(project,'DELIVERY_REVIEW',x=>ctx.store.save(x));
 }
 if(job.noteId){
  const note=project.review?.notes?.find((item:any)=>item.id===job.noteId);
  if(note){const at=new Date().toISOString();note.status='待看';note.progressStage='已更新作品，等待人工复核';note.stageAt=at;note.doneAt=at;note.updatedAt=at;note.log.push({at,stage:'已更新作品，等待人工复核',owner:note.owner||''})}
 }
 await ctx.syncWorkspace(projectDir,project,onLog);
 if(job?.recipe?.steps?.length){markRecipeNode(ctx,job,'review','done','成片检查完成');markRecipeNode(ctx,job,'deliver','done','已保存版本')}
 return revision;
}

async function workExportable({cwd,artifact,manifest}:any){
 if(manifest.engine==='html'){
  const cap=await htmlExportCapability(cwd,artifact,manifest);
  return {exportable:cap.exportable,reason:cap.reason,protocol:cap.protocol,previewOnly:!cap.exportable};
 }
 if(manifest.engine==='preview'||(artifact.previewPath&&!artifact.source&&!artifact.nmt&&!artifact.timeline&&artifact.renderEngine!=='comp'&&!artifact.htmlEntry)){
  return {exportable:true,protocol:'existing-video',previewOnly:false};
 }
 if(artifact.htmlEntry&&!artifact.nmt&&!artifact.source&&!artifact.timeline&&artifact.renderEngine!=='comp'){
  const cap=await htmlExportCapability(cwd,artifact,manifest);
  return {exportable:cap.exportable,reason:cap.reason,protocol:cap.protocol,previewOnly:!cap.exportable};
 }
 return {exportable:true,protocol:manifest.engine||'render'};
}

function interactiveApprovalLink(project:any,input:any,stage:string){
 const raw=typeof input==='string'?{question:input}:input&&typeof input==='object'?input:null;
 if(!raw)return null;
 const type=raw.type;
 const checkpointId=stage==='storyboard'?'storyboard':stage==='plan'?'plan':stage==='keyframes'&&isScriptFirstProject(project)?'keyframes':stage==='production'?'delivery':null;
 if(!checkpointId||type!=='approval'||raw.approvalScope!==checkpointId)return null;
 const refs=Array.isArray(raw.artifactRefs)?raw.artifactRefs:[];
 if(checkpointId==='plan'&&!refs.some((ref:any)=>['creative-plan.json','plan.json','skills_producer/context/creative-plan.json',...(isScriptFirstProject(project)&&project.script?['creative-script.json']:[])].includes(ref)))return null;
 const checkpoint=project.checkpoints?.[checkpointId];
 const revision=checkpointId==='delivery'?project.revisions?.production:project.revisions?.[stage];
 if(!checkpoint||checkpoint.status!=='pending'||!revision?.hash)return null;
 if(checkpointId==='keyframes'){
  const images=(revision.artifactManifest?.artifacts||[]).filter((item:any)=>item.type==='image');
  if(!images.length||!refs.includes('keyframes.json')&&!refs.includes('storyboard.json')&&!images.every((item:any)=>refs.includes(item.path)))return null;
  return {checkpointId,expectedHash:revision.hash};
 }
 if(checkpointId!=='plan'&&(!revision.livePreview?.verified||revision.livePreview?.stale||!refs.some((ref:any)=>ref===revision.livePreview?.source||ref==='studio-artifacts.json')))return null;
 return {checkpointId,expectedHash:revision.hash};
}


/** 生产阶段的 recipe 自查门禁：源码工程要求 agent 报告 + 平台复跑；一次补轮只改自查问题。 */
async function runRecipeSelfCheckGate({ctx,project,job,cwd,prepared,artifactInfo,stage,config,onLog,prompt,fallbackPrompt,readDirs,allowCorrection,task}:any){
 if(!recipeApplies(project))return artifactInfo;
 if(!needsRecipeSelfCheck(artifactInfo)){
  if(job.recipe?.steps?.length)markRecipeNode(ctx,job,'self-check','skipped','无源码工程','无需结构检查');
  return artifactInfo;
 }
 try{await enforceRecipeSelfCheck({ctx,project,prepared,job,stage:stage||'production',cwd,artifactInfo,allowPlatformReport:!allowCorrection});return artifactInfo}
 catch(error:any){
  if(!allowCorrection)throw error;
  let currentInfo=artifactInfo;
  while((job.recipeCheckAttempts||0)<2){
   if(error?.code==='check-errors')break;
   job.recipeCheckAttempts=(job.recipeCheckAttempts||0)+1;
   job._task=task;
   let correction:any;
   try{correction=await executeCreativeAgent({ctx,project,job,cwd,prompt:recipeCorrectionPrompt(error.message),fallbackPrompt,readDirs,onLog,phaseLabel:'自查补轮'})}finally{delete job._task}
   if(correction?.interaction){ctx.pauseForInteraction(project,job,correction.interaction,correction.sessionId);return null}
   currentInfo=await collectArtifact({ctx,project,cwd,job,config,prepared,onLog});
   if(job.recipe?.steps?.length)markRecipeNode(ctx,job,'code','done','已收集作品',currentInfo.manifest?.entry||'studio-artifacts.json');
   try{await enforceRecipeSelfCheck({ctx,project,prepared,job,stage:stage||'production',cwd,artifactInfo:currentInfo});return currentInfo}
   catch(next:any){error=next;if(next?.code==='check-errors')throw next}
  }
  // 自查报告问题不能把用户卡死：平台复跑已经通过时由平台生成报告并继续（证据标明平台生成）。
  await enforceRecipeSelfCheck({ctx,project,prepared,job,stage:stage||'production',cwd,artifactInfo:currentInfo,allowPlatformReport:true});
  return currentInfo;
 }
}

/** recipe 成片机检门禁：检查真实预览视频，最多一轮自动修复；修不动则保留结果与提示进入审核。 */
export async function runRecipeMediaGate({ctx,project,job,cwd,projectDir,artifactInfo,stage='production',onLog,repair}:{
 ctx:any;project:any;job:any;cwd:string;projectDir:string;artifactInfo:any;stage?:string;onLog:(text:string)=>void;
 repair:(prompt:string,sheetPath:string|null)=>Promise<{paused?:boolean;artifactInfo?:any}>;
}):Promise<{ok:boolean;artifactInfo:any}>{
 if(!recipeApplies(project)||!needsRecipeSelfCheck(artifactInfo))return {ok:true,artifactInfo};
 const video=path.join(projectDir,'previews',job.id+'.mp4');
 if(!existsSync(video))return {ok:true,artifactInfo};
 const {runRecipeMediaQa}=await import('../qa/recipe-media.ts');
 const qaDir=path.join(projectDir,'.studio','qa',job.id);
 const runQa=async()=>{
  const qa=await runRecipeMediaQa({video,artifact:artifactInfo.artifact,manifest:artifactInfo.manifest,outputDir:qaDir});
  artifactInfo.quality.mediaQa={...qa,frames:undefined};
  artifactInfo.artifact.reviewWarnings=[...new Set([...(artifactInfo.artifact.reviewWarnings||[]),...qa.warnings])];
  if(job.recipe?.steps?.length)markRecipeNode(ctx,job,'review',qa.ok?'done':'running',qa.ok?'机检通过':`机检待修复：${qa.warnings.slice(0,2).join('；')}`);
  return qa;
 };
 let mediaQa=await runQa();
 if(!mediaQa.ok&&!job.recipeMediaRepairAttempted){
  job.recipeMediaRepairAttempted=true;
  const issues=mediaQa.warnings.slice(0,8).map((warning:string,index:number)=>`${index+1}. ${warning}`).join('\n');
  const sheetNote=mediaQa.sheetPath?`\n平台生成的接触表：${mediaQa.sheetPath}（如果你能查看图片，请先看这张图再改；不能看就按上面的检查项修）。`:'';
  const prompt=`平台成片机检未通过，请先修复源作品再结束本轮（不要只改报告或说明）：\n${issues}${sheetNote}\n修复后运行 node skills_producer/context/studio.mjs check 确认 0 error 与最新 check-report.json，并更新 REPORT.md。`;
  const result=await repair(prompt,mediaQa.sheetPath||null);
  if(result?.paused)return {ok:false,artifactInfo};
  if(result?.artifactInfo)artifactInfo=result.artifactInfo;
  mediaQa=await runQa();
  if(job.recipe?.steps?.length)markRecipeNode(ctx,job,'review','done',mediaQa.ok?'自动修复后机检通过':`机检仍有提示：${mediaQa.warnings.slice(0,2).join('；')}`);
 }
 if(job.recipe?.steps?.length&&mediaQa.ok)markRecipeNode(ctx,job,'review','done','机检通过');
 return {ok:true,artifactInfo};
}

/** 生产阶段渲染 + 成片机检 + 最多一轮自动修复（参考 OpenTake：渲染后机检，不过才改一轮）。 */
async function runRecipeProductionRenderGate({ctx,project,job,cwd,projectDir,prepared,artifactInfo,stage,config,onLog,prompt,fallbackPrompt,readDirs,task}:any):Promise<{ok:boolean;artifactInfo:any}>{
 const rerender=async()=>{await ensureReviewable({ctx,project,cwd,projectDir,job,stage,artifactInfo,prepared,onLog,forceRender:true})};
 const collect=async()=>{
  artifactInfo=await collectArtifact({ctx,project,cwd,job,config,prepared,onLog});
  if(job.recipe?.steps?.length)markRecipeNode(ctx,job,'code','done','已收集作品',artifactInfo.manifest?.entry||'studio-artifacts.json');
 };
 try{await rerender()}
 catch(error:any){
  if(job.recipeRenderRepairAttempted)throw error;
  job.recipeRenderRepairAttempted=true;
  if(job.recipe?.steps?.length)markRecipeNode(ctx,job,'render','running','渲染失败，自动修复一轮',String(error?.message||error).slice(0,180));
  const correction=`平台渲染失败：${String(error?.message||error).slice(0,800)}。请先检查并修复源作品中的实际错误（不要重建无关文件），修复后运行 node skills_producer/context/studio.mjs check 并更新 REPORT.md，然后结束本轮，平台会重新渲染。`;
  job._task=task;let result:any;
  try{result=await executeCreativeAgent({ctx,project,job,cwd,prompt:correction,fallbackPrompt,readDirs,onLog,phaseLabel:'渲染修复'})}finally{delete job._task}
  if(result?.interaction){ctx.pauseForInteraction(project,job,result.interaction,result.sessionId);return {ok:false,artifactInfo}}
  await collect();
  await enforceRecipeSelfCheck({ctx,project,prepared,job,stage,cwd,artifactInfo,allowPlatformReport:true});
  await rerender();
 }
 const media=await runRecipeMediaGate({ctx,project,job,cwd,projectDir,artifactInfo,stage,onLog,repair:async(promptText:string,sheetPath:string|null)=>{
  job._task=sheetPath?{...task,images:[...(Array.isArray(task?.images)?task.images:[]),sheetPath]}:task;
  let result:any;
  try{result=await executeCreativeAgent({ctx,project,job,cwd,prompt:promptText,fallbackPrompt,readDirs,onLog,phaseLabel:'机检修复'})}finally{delete job._task}
  if(result?.interaction){ctx.pauseForInteraction(project,job,result.interaction,result.sessionId);return {paused:true,artifactInfo}}
  await collect();
  await enforceRecipeSelfCheck({ctx,project,prepared,job,stage,cwd,artifactInfo,allowPlatformReport:true});
  await rerender();
  return {artifactInfo};
 }});
 if(!media.ok)return {ok:false,artifactInfo};
 artifactInfo=media.artifactInfo;
 return {ok:true,artifactInfo};
}

export async function runCreativeStage(ctx:any,project:any,job:any,projectDir:string,cwd:string,_metaDir:string,onLog:(text:string)=>void){
 const stage=job.stage;
 // These intents need existing review/editor version finalization, but their
 // creative work is still executed by executeCreativeRevision/CreativeAgent.
 if(stage==='review-repair'){if(recipeApplies(project))await initRecipeRun({ctx,project,job,stage,cwd});await ctx.runReviewRepair(project,job,onLog,projectDir);return job.status!=='waiting'}
 if(stage==='editor-apply'){if(recipeApplies(project))await initRecipeRun({ctx,project,job,stage,cwd});await ctx.runWorkbenchApply(project,job,projectDir,onLog);return job.status!=='waiting'}
 // Gate checks: only the current authorization scope may run. Plan/exploratory
 // drafts may run before plan approval; formal production waits for approval.
 if(!['plan','keyframes','storyboard','production','conversation','draft-update','plan-update','audio-review'].includes(stage))throw new Error('未知创作阶段：'+stage);
 if(!['plan','conversation','draft-update','plan-update'].includes(stage))assertProductionGate(project,stage);
 await initRecipeRun({ctx,project,job,stage,cwd});
 const resumeIntent:Record<string,string>={
  plan:'plan',keyframes:'production',storyboard:'storyboard',production:'production',
  conversation:'conversation','draft-update':'revision','plan-update':'revision','audio-review':'audio-review',
 };
 const intent=job.intent||resumeIntent[stage]||'create';
 // Keep one shared workspace; only material copies change.
 if(['storyboard','production'].includes(stage)&&typeof ctx.prepareWorkspace==='function')await ctx.prepareWorkspace(cwd).catch((error:any)=>onLog(`\n[运行环境] 准备提示：${error.message}\n`));
 const prepared=await prepareCreativeContext({ctx,project,job,cwd,projectDir,onLog,intent});
 if(recipeApplies(project)&&job.recipeBaseline&&stage==='plan')job.recipeBaseline={...job.recipeBaseline,plan:await planBaselineDigest(cwd)};
 if(ctx.abort.signal.aborted)throw new Error('用户取消');
 // The compact approved-plan contract is useful to later production stages,
 // but editing the plan itself needs its complete Skill-owned fields.
 if(['conversation','draft-update','plan-update'].includes(stage)&&project.revisions?.plan?.plan){
  await writeFile(path.join(cwd,'creative-plan.json'),JSON.stringify(project.revisions.plan.plan,null,2));
 }
 const {config,agent}=prepared;
 const readDirs=await creativeReadDirs(ctx,prepared);
 job.methodFingerprints=(prepared.skillManifest||[]).map((m:any)=>[m.id,m.fingerprint]);
 const resumed=resumeCandidate(project,config,agent.id,job);
 job.sessionId=resumed||undefined;
 if((stage==='draft-update'||stage==='plan-update')&&!project.revisions?.plan?.artifact){job.intent=job.intent||'revision'}
 const effectiveTaskStage=stage==='draft-update'?'plan-update':stage;
 const queuedUser=ctx.store.messages(project.id).filter((entry:any)=>entry.role==='user'&&entry.status==='queued');
 const queuedParagraph=queuedUser.filter((entry:any)=>entry.targetParagraph||entry.scriptParagraph).at(-1);
 const targetParagraph=job.scriptParagraph||queuedParagraph?.scriptParagraph||queuedParagraph?.targetParagraph||null;
 const targetInstruction=job.targetInstruction||queuedParagraph?.text||'';
 // Render-failure retry: when the workspace matches the saved comp render
 // checkpoint, continue rendering without calling the AI again.
 let recoveredManifest:any=null;
 const resumeRenderId=typeof job.resumeRenderFromJobId==='string'&&/^[a-f0-9-]{36}$/i.test(job.resumeRenderFromJobId)?job.resumeRenderFromJobId:null;
 if(resumeRenderId){
  const failedJob=ctx.store.jobs(project.id).find((entry:any)=>entry.id===resumeRenderId);
  const saved=failedJob?.renderCheckpoint?JSON.stringify(failedJob.renderCheckpoint):null;
  assert(saved,'找不到上一次渲染检查点，无法直接续渲');
  recoveredManifest=JSON.parse(saved);
  const collector=ctx.artifacts[config.artifact];
  assert(recoveredManifest.stage===job.stage&&['comp','nmt'].includes(recoveredManifest.engine),'上一次渲染检查点与当前阶段不匹配');
  await ensureNativePublicAssets(cwd);
  const current=await collector.collect(cwd,job.stage);
  if(recoveredManifest.engine==='comp'){
   await collector.verify({...recoveredManifest,workDir:cwd});
   assert(manifestDigest(current)===manifestDigest(recoveredManifest),'工程内容已改变，无法安全恢复上一轮的渲染帧');
  }else{
   // NMT validates each cached clip against its actual dependencies. Changed
   // inputs invalidate only affected clips, including shared-file dependants.
   recoveredManifest=current;
  }
  onLog('\n[渲染恢复] 已核验上一轮制作产物与当前工程一致，直接继续渲染（不重新调用 AI）。\n');
 }
 if(stage==='audio-review')await prepareAudioReview({ctx,project,cwd,projectDir,job,prepared,onLog});
 if(recipeApplies(project)&&stage==='audio-review')job.recipeAudioBeforeDigest=await studioSourceDigest(cwd);
 const taskBundle=await writeTaskContext({ctx,project,job,cwd,prepared,intent,extra:{feedback:job.feedbackItem?[job.feedbackItem]:job.feedback,note:job.reviewNote||undefined,targetParagraph,targetInstruction,stage:effectiveTaskStage}});
 // Put task onto job only for adapter call; not persisted serializing huge objects.
 job._task=taskBundle.task;
 const resumable=Boolean(job.sessionId);
 const freshPrompt=()=>buildCreativePrompt({ctx,project,job,cwd,prepared,task:taskBundle.task,contextFile:taskBundle.contextFile,resumable:false});
 const prompt=recoveredManifest?'':resumable?await buildCreativePrompt({ctx,project,job,cwd,prepared,task:taskBundle.task,contextFile:taskBundle.contextFile,resumable:true}):await freshPrompt();
 // Start preview observation before the Agent starts; the watcher publishes
 // any playable candidate independently of revisions/approval.
 const observePreview=!isScriptFirstProject(project)||stage==='production'||Boolean(project.revisions?.production);
 const previewWatcher=recoveredManifest||!observePreview?null:watchCreativePreview({ctx,project,job,cwd,projectDir,onLog});
 const workbenchWatcher=!recoveredManifest&&['storyboard','production','draft-update','plan-update','conversation'].includes(stage)?await ctx.watchLiveWorkbench(project,cwd,onLog).catch(()=>null):null;
 let acceptedDraft=false;
 if(stage==='production'&&!job.repairOnly&&!job.noteId&&!job.retryOfFailed){
  const draft=project.revisions?.plan;
  // Only an explicitly complete frozen preview of the approved draft can
  // bypass creative execution. Re-collect and compare actual dependencies.
  if(hasCompletePlanPreview(draft)){
   try{await publishFinalPreview({ctx,project,job,cwd,projectDir,onLog});const current=await collectArtifact({ctx,project,cwd,job,config,prepared,onLog});acceptedDraft=sourceDigestOf(current.manifest)===draft.sourceDigest&&previewMatchesManifest(job.livePreview,current.manifest)&&job.livePreview?.snapshotJobId===job.id&&current.exportability.exportable;if(acceptedDraft)onLog('\n[作品复用] 已批准方案的完整探索性作品源和真实播放一致，无需重复 AI。\n')}catch{}
  }
 }
 let agentResult:any={workDir:cwd};
 const initialQueued=new Set(ctx.store.messages(project.id).filter((entry:any)=>entry.status==='queued').map((entry:any)=>entry.id));
 try{
  if(!recoveredManifest&&!acceptedDraft)agentResult=await executeCreativeAgent({ctx,project,job,cwd,prompt,fallbackPrompt:freshPrompt,readDirs,onLog,phaseLabel:'创作执行'});
 }finally{
  await previewWatcher?.close();
  workbenchWatcher?.close();
  for(const message of ctx.store.messages(project.id).filter((entry:any)=>entry.status==='queued'&&initialQueued.has(entry.id)))ctx.store.updateMessage({...message,status:'delivered',taskId:job.id});
  delete job._task;
 }
 if(recipeApplies(project)&&['plan','plan-update','draft-update'].includes(String(stage))){
  await enforceRecipePlanGate({ctx,project,job,cwd,agentResult,retry:async(reason:string)=>{
   const correction=`本轮没有交出可审核方案：${reason}。请写入通过校验的 creative-plan.json（脚本先行项目写 creative-script.json），不要只回复摘要。原任务与授权不变。`;
   job._task=taskBundle.task;
   try{const again=await executeCreativeAgent({ctx,project,job,cwd,prompt:correction,fallbackPrompt:freshPrompt,readDirs,onLog,phaseLabel:'方案补轮'});agentResult=again;return again}finally{delete job._task}
  }});
 }
 if(agentResult?.summary)ctx.store.message({id:randomUUID(),projectId:project.id,taskId:job.id,role:'agent',text:agentResult.summary,createdAt:new Date().toISOString()});
 // Optional: found assets are recorded when the Agent used asset-finder.
 try{const {ingestFoundAssets}=await import('./found-assets.ts');const found=await ingestFoundAssets({project,cwd,projectDir,uploadsRoot:ctx.uploadsRoot,onLog});if(found.length)await ctx.refreshAssetManifestFile(project,projectDir)}catch(error:any){if(!/ENOENT/.test(String(error?.message)))onLog(`\n[素材检索] 收录失败（不影响当前任务）：${error.message}\n`)}
 if(ctx.abort?.signal?.aborted)throw new Error('用户取消');
 // Feedback items are marked applied after a successful run.
 if(job.feedbackItem){const appliedAt=new Date().toISOString();const index=project.feedback.findIndex((item:any)=>item&&item.at===job.feedbackItem.at&&item.text===job.feedbackItem.text);if(index>=0)project.feedback[index]={...project.feedback[index],appliedAt};job.feedbackItem={...job.feedbackItem,appliedAt}}
 if(job.feedback?.sceneId){try{await ctx.ingestStagePlan?.(project,cwd,projectDir,prepared.primarySkill,onLog)}catch(error:any){onLog(`\n[创作方案] 同步失败（不阻塞）：${error.message}\n`)}}
 // Final preview probe after the Agent stops.
 if(observePreview)await publishFinalPreview({ctx,project,job,cwd,projectDir,onLog});
 if(ctx.abort.signal.aborted)throw new Error('用户取消');
 // Optional script update is collected only when present; history persists.
 const paragraphScope=targetParagraph?{targetParagraph:{...targetParagraph,label:targetParagraph.label||`段落 ${Number(targetParagraph.index)+1}${targetParagraph.sceneId?`（${targetParagraph.sceneId}）`:''}`}}:{};
 await ingestOptionalScript(ctx,project,cwd,projectDir,onLog,paragraphScope);
 if(isScriptFirstProject(project)&&stage!=='keyframes'&&project.revisions?.keyframes&&project.checkpoints?.plan?.status==='approved'){
  const prior=project.revisions.keyframes;
  let frames:any;
  try{frames=await collectKeyframes(cwd,ctx.abort.signal)}
  catch(error){
   invalidateFrameWork(ctx,project);
   throw error;
  }
  const changed=hash(frames.storyboard.scenes)!==hash(prior.artifact.scenes)||
   project.checkpoints?.keyframes?.status==='pending'&&sourceDigestOf(frames)!==prior.sourceDigest;
  if(changed){
   frames.adapterId=config.artifact;
   await saveLegacyKeyframesRevision({ctx,project,cwd,projectDir,job,artifactInfo:{manifest:frames,artifact:frames.storyboard},prepared,onLog});
   invalidateFrameWork(ctx,project);
   onLog('\n[画面确认] 关键帧发生变化，已保留历史版本，等待重新确认画面。\n');
   return true;
  }
 }
 // Save the actual result. A missing optional file is never a failure reason.
 // Only the preview publisher can record firstPlayableAt after a real playback probe.
 let artifactInfo:any=null;
 let collectError:string|null=null;
 if(stage!=='audio-review'){
  try{artifactInfo=await collectArtifact({ctx,project,cwd,job,config,prepared,onLog})}
  catch(error:any){collectError=error.message}
 }
 if(artifactInfo&&job.recipe?.steps?.length)markRecipeNode(ctx,job,'code','done','已收集作品',artifactInfo.manifest?.entry||'studio-artifacts.json');
 // Handle a real user-decision request from the Agent. When it asks to confirm
 // the current complete candidate, merge with the platform checkpoint (same
 // revision hash) so the UI shows a single confirmation action.
 if(agentResult?.interaction){
  // Asking a question is itself valid work. Stages that can run without a work
  // artifact (plan, conversation and plan/draft updates) pause for the answer
  // instead of failing on a missing artifact index; only approval-bearing work
  // stages require a real collected artifact to pause with.
  if(collectError&&!artifactInfo&&!['plan','conversation','draft-update','plan-update'].includes(stage))throw new Error(collectError);
  if(stage==='plan'||stage==='keyframes'||stage==='storyboard'||stage==='production'){
   if(stage==='plan'){
    const planRaw=await readOptionalPlan(cwd);
    // A clarification question before any plan exists pauses without creating
    // a fake plan revision; only an explicit approval request is merged with
    // the pending checkpoint and saved revision below.
    const planApproved=explicitPlanApproval(agentResult.interaction);
    if((planRaw||isScriptFirstProject(project)&&project.script)&&planApproved){const plan=planRaw?validateCreativePlan(planRaw):planObjectFromContext({project,agentResult,artifact:artifactInfo?.artifact});await savePlanRevision({ctx,project,cwd,projectDir,job,plan,agentResult,prepared,artifactInfo,onLog});if(job.recipe?.steps?.length)markRecipeNode(ctx,job,'plan','done','已生成方案','creative-plan.json')}

    else{await ctx.syncWorkspace(projectDir,project,onLog);ctx.pauseForInteraction(project,job,agentResult.interaction,agentResult.sessionId);return false}
   }else if(stage==='keyframes'){
    if(artifactInfo){await saveLegacyKeyframesRevision({ctx,project,cwd,projectDir,job,artifactInfo,prepared,onLog});if(job.recipe?.steps?.length)markRecipeNode(ctx,job,'keyframes','done','关键帧已产出','keyframes.json');if(isScriptFirstProject(project))ctx.openCheckpoint(project,'keyframes')}
   }else if(artifactInfo){
    await ensureReviewable({ctx,project,cwd,projectDir,job,stage,artifactInfo,prepared,onLog});
    await saveWorkRevision({ctx,project,cwd,projectDir,job,stage,artifactInfo,prepared,onLog,repairOnly:job.repairOnly,sceneId:job.sceneId});
   }
   const link=interactiveApprovalLink(project,agentResult.interaction,stage);
   ctx.pauseForInteraction(project,job,agentResult.interaction,agentResult.sessionId,link);
   return false;
  }
  ctx.pauseForInteraction(project,job,agentResult.interaction,agentResult.sessionId);
  return false;
 }
 if(collectError&&!['plan','audio-review','conversation','draft-update','plan-update'].includes(stage)){
  if((isScriptFirstProject(project)&&!recipeApplies(project))||ctx.abort.signal.aborted||job.creativeContinuation||!job.sessionId||recoveredManifest)throw new Error(collectError);
  job.creativeContinuation=true;ctx.store.job(job);job._task=taskBundle.task;
  const correction=`继续当前项目会话；本轮作品未能收集：${collectError}。只修复该实际问题，交付可播放作品，遵循 ${taskBundle.contextFile} 原有授权范围。`;
  try{const second=await executeCreativeAgent({ctx,project,job,cwd,prompt:correction,fallbackPrompt:freshPrompt,readDirs,onLog});if(second?.interaction){ctx.pauseForInteraction(project,job,second.interaction,second.sessionId);return false}}finally{delete job._task}
  if(ctx.abort.signal.aborted)throw new Error('用户取消');
  if(observePreview)await publishFinalPreview({ctx,project,job,cwd,projectDir,onLog});
  artifactInfo=await collectArtifact({ctx,project,cwd,job,config,prepared,onLog});collectError=null;
  if(job.recipe?.steps?.length)markRecipeNode(ctx,job,'code','done','已收集作品',artifactInfo.manifest?.entry||'studio-artifacts.json');
 }
 if(stage==='plan'||stage==='draft-update'||stage==='plan-update'){
  const planRaw=await readOptionalPlan(cwd);
  let plan:any;
  if(planRaw){
   try{plan=validateCreativePlan(planRaw)}
   catch(error:any){
    plan={...planRaw,schemaVersion:2,understanding:planRaw.understanding||{summary:agentResult?.summary||project.brief},style:planRaw.style||{direction:''},assets:planRaw.assets||{existing:[],needs:[]},scenes:Array.isArray(planRaw.scenes)?planRaw.scenes:[],skillSources:Array.isArray(planRaw.skillSources)?planRaw.skillSources:[]};
    plan=validateCreativePlan(plan);
    onLog(`\n[创作方案] 文件字段按兼容方式读取：${error.message}\n`);
   }
  }else plan=planObjectFromContext({project,agentResult,artifact:artifactInfo?.artifact});
  if(artifactInfo?.artifact?.reviewWarnings?.length)plan.warnings=[...new Set([...(plan.warnings||[]),...artifactInfo.artifact.reviewWarnings])];
  let draftSnapshot:any=null;
  if(artifactInfo?.artifact?.renderEngine==='nmt'){
   try{const snapshots=await sceneContentHashes(cwd,artifactInfo.artifact);draftSnapshot={changedScenes:changedMaterialScenes(project.revisions?.plan?.draft?.sceneSnapshots||null,snapshots),snapshots}}catch{}
  }
  await savePlanRevision({ctx,project,cwd,projectDir,job,plan,agentResult,prepared,artifactInfo,onLog,draftSnapshot});
  if(job.recipe?.steps?.length)markRecipeNode(ctx,job,'plan','done','已生成方案','creative-plan.json');
  return true;
 }else if(stage==='keyframes'){
  if(!artifactInfo)throw new Error(collectError||'没有可确认的关键帧/分镜产物');
  await saveLegacyKeyframesRevision({ctx,project,cwd,projectDir,job,artifactInfo,prepared,onLog});
  if(job.recipe?.steps?.length)markRecipeNode(ctx,job,'keyframes','done','关键帧已产出','keyframes.json');
  job.status='completed';ctx.store.job(job);
  if(isScriptFirstProject(project)){ctx.openCheckpoint(project,'keyframes');ctx.store.save(project)}
  else ctx.enqueue(project,'storyboard');
  return false;
 }else if(stage==='conversation'){
  // 方案尚未批准时，对话讨论对 creative-plan.json 的修改直接更新方案并保持待批准。
  let planUpdatedDuringConversation=false;
  if(project.revisions?.plan&&project.checkpoints?.plan?.status!=='approved'){
   const planRaw=await readOptionalPlan(cwd);
   if(planRaw){
    const plan=validateCreativePlan(planRaw);
    if(hash(plan)!==hash(project.revisions.plan.plan)){
     await savePlanRevision({ctx,project,cwd,projectDir,job,plan,agentResult,prepared,artifactInfo,onLog});
     planUpdatedDuringConversation=true;
    }
   }
  }
  // A conversation turn does not require a work artifact: plain conversation is
  // valid. If it changed an existing work, save a new revision for re-approval.
  const changed=job.reviewStage!=='keyframes'&&artifactInfo?await conversationChanged({project,artifactInfo,projectDir}):false;
  if(artifactInfo&&changed){
   const wasPlanApproved=project.checkpoints?.plan?.status==='approved';
   if(wasPlanApproved&&project.revisions?.production&&(artifactInfo.artifact.renderEngine&&stage!=='plan')){
    // Existing work modified via conversation: update the active work revision.
    const activeStage=project.revisions.production?'production':project.revisions.storyboard?'storyboard':'plan';
    if(activeStage==='production'||activeStage==='storyboard'){
     const recipe=recipeApplies(project);
     if(recipe)await enforceRecipeSelfCheck({ctx,project,prepared,job,stage:activeStage,cwd,artifactInfo,allowPlatformReport:true});
     ctx.invalidate(project,activeStage);
     if(recipe){
      const gated=await runRecipeProductionRenderGate({ctx,project,job,cwd,projectDir,prepared,artifactInfo,stage:activeStage,config,onLog,prompt,fallbackPrompt:freshPrompt,readDirs,task:taskBundle.task});
      if(!gated.ok)return false;
      artifactInfo=gated.artifactInfo;
     }else await ensureReviewable({ctx,project,cwd,projectDir,job,stage:activeStage,artifactInfo,prepared,onLog});
     await saveWorkRevision({ctx,project,cwd,projectDir,job,stage:activeStage,artifactInfo,prepared,onLog,sceneId:job.sceneId});
    }
    else{const planRaw=await readOptionalPlan(cwd);if(planRaw&&!planUpdatedDuringConversation)await savePlanRevision({ctx,project,cwd,projectDir,job,plan:validateCreativePlan(planRaw),agentResult,prepared,artifactInfo,onLog})}
   }else if(project.revisions?.plan&&!planUpdatedDuringConversation){
    const planRaw=await readOptionalPlan(cwd);
    if(planRaw){
     const plan=validateCreativePlan(planRaw);
     await savePlanRevision({ctx,project,cwd,projectDir,job,plan,agentResult,prepared,artifactInfo,onLog});
    }
   }
  }
  // Skills without a separate creative script edit creative-plan.json directly.
  if(intent==='conversation'||stage==='conversation'){
   try{const sync=await ctx.ingestStagePlan(project,cwd,projectDir,prepared.primarySkill,onLog);if(sync?.changed)await ctx.syncWorkspace(projectDir,project,onLog)}catch(error:any){onLog(`\n[创作方案] 同步失败（不阻塞会话）：${error.message}\n`)}
  }
  const waiting=ctx.store.interactions(project.id).some((item:any)=>item.status==='pending');
  if(waiting)project.status='WAITING_INPUT';
  else if(isScriptFirstProject(project)&&project.revisions?.keyframes&&project.checkpoints?.keyframes?.status==='pending'&&project.checkpoints?.plan?.status==='approved')project.status='PRODUCTION';
  else if(project.status==='WAITING_INPUT')project.status=job.previousStatus||'PLAN_REVIEW';
  ctx.store.save(project);
  job.status='completed';
  return false;
 }else if(stage==='audio-review'){
  const runAgentRound=async(promptText:string,roundCtx:any)=>executeCreativeAgent({ctx:roundCtx,project,job,cwd,prompt:promptText,fallbackPrompt:async()=>promptText,readDirs,onLog,phaseLabel:'音频复核'});
  await finalizeUnifiedAudioReview({ctx,project,cwd,projectDir,job,prepared,onLog,runAgentRound});
  if(job.recipe?.steps?.length){finishRecipeJob(job,new Date().toISOString());ctx.store.job(job)}
  return false;
 }else{
  if(!artifactInfo)throw new Error(collectError||'没有可交付的作品');
  if(stage==='production'&&recipeApplies(project)){
   if(acceptedDraft||recoveredManifest){if(job.recipe?.steps?.length)markRecipeNode(ctx,job,'self-check','skipped',acceptedDraft?'平台复用已批准草稿':'渲染恢复',acceptedDraft?'reuse':'recover')}
   else{const gated=await runRecipeSelfCheckGate({ctx,project,job,cwd,prepared,artifactInfo,stage,config,onLog,prompt,fallbackPrompt:freshPrompt,readDirs,allowCorrection:true,task:taskBundle.task});if(!gated)return false;artifactInfo=gated}
  }
  // When formal production runs and the only playable preview is HTML
  // without export capability, record that fact (user can still review or
  // request a renderable format). No forced full render here.
  if(stage==='production'&&project.checkpoints?.plan?.status!=='approved')throw new Error('创作方案尚未批准，不能进入制作');
  if(stage==='production'&&recipeApplies(project)){
   const gated=await runRecipeProductionRenderGate({ctx,project,job,cwd,projectDir,prepared,artifactInfo,stage,config,onLog,prompt,fallbackPrompt:freshPrompt,readDirs,task:taskBundle.task});
   if(!gated.ok)return false;
   artifactInfo=gated.artifactInfo;
  }else await ensureReviewable({ctx,project,cwd,projectDir,job,stage,artifactInfo,prepared,onLog});
  await saveWorkRevision({ctx,project,cwd,projectDir,job,stage:stage==='storyboard'?'storyboard':'production',artifactInfo,prepared,onLog,repairOnly:job.repairOnly,sceneId:job.sceneId});
  return true;
 }
}

export async function ensureReviewable({ctx,project,cwd,projectDir,job,stage,artifactInfo,prepared=artifactInfo.prepared,onLog,forceRender=false}:any){
 const {artifact,manifest}=artifactInfo;
 const live=job.livePreview;
 if(job?.recipe?.steps?.length)markRecipeNode(ctx,job,'render','running','逐帧渲染');
 if(!forceRender&&live?.snapshotJobId===job.id&&previewMatchesManifest(live,manifest)&&!job.resumeRenderFromJobId){if(job?.recipe?.steps?.length)markRecipeNode(ctx,job,'render','done','实时预览已核验');return}
 const exportability=artifactInfo.exportability||await workExportable({cwd,artifact,manifest});
 if(!exportability.exportable){
  assert(live?.snapshotJobId===job.id&&previewMatchesManifest(live,manifest),'网页演示尚未通过当前实际工程的同源指纹核验');
  if(job?.recipe?.steps?.length)markRecipeNode(ctx,job,'render','done','网页演示已核验');
  return;
 }
 const sound=manifest.engine==='nmt'?await (await import('../artifacts/audio-mix.ts')).previewSoundSeeds(cwd,artifact):null;
 if(sound){
  assert(!sound.warnings.length,'音轨输入未就绪：'+sound.warnings.join('；'));
  assert(!(sound.requiresCues&&(live?.audioReady===false||live?.stale&&live.attemptedAudioReady===false)),'音效尚未与当前实际动作帧完成混音核验，请先完成声音预览');
 }
 const outputFile=path.join(projectDir,'previews',job.id+'.mp4');
 await mkdir(path.dirname(outputFile),{recursive:true});
 if(['comp','nmt'].includes(manifest.engine)||job.resumeRenderFromJobId){job.renderCheckpoint=manifest;ctx.store.job(job)}
 const started=Date.now();
 const renderLog=(text:string)=>{
  onLog(text);
  if(!job?.recipe?.steps?.length)return;
  const match=/(\d{1,3})\s*%/.exec(String(text||''));
  if(match&&Number(match[1])<=100)markRecipeNode(ctx,job,'render','running',`渲染 ${match[1]}%`);
 };
 try{
  await ctx.renderer.check(cwd,artifact);
  const result=await ctx.renderer.render(cwd,artifact,outputFile,stage==='storyboard'?'pilot':'preview',{manifest,onLog:renderLog,signal:ctx.abort.signal,reusePreview:Boolean(artifact.previewPath)&&!sound?.requiresCues,nativePreviewSince:Date.parse(job.startedAt||job.createdAt)||undefined,loudness:recipeApplies(project),...(manifest.engine==='nmt'?{partial:false,forceSingleSample:true}:{})});
  job.renderResult=result;
  artifactInfo.quality.sceneResults=result?.sceneResults||null;
  if(result?.warnings?.length)artifact.reviewWarnings=[...new Set([...(artifact.reviewWarnings||[]),...result.warnings])];
  if(ctx.abort.signal.aborted)throw new Error('用户取消');
  if(result?.renderInputs?.length){
   const collected=await ctx.artifacts[prepared.config.artifact].collect(cwd,stage,{preview:job.livePreview,observedInputs:result.renderInputs});
   const now=new Map((collected.artifacts||[]).map((file:any)=>[file.path,file.sha256]));
   assert((manifest.artifacts||[]).every((file:any)=>now.get(file.path)===file.sha256),'渲染期间作品输入发生变化，必须重新核验');
   collected.adapterId=prepared.config.artifact;artifactInfo.manifest=collected;
  }

  artifactInfo.quality.currentReviewVideo=await verifyCurrentReviewVideo(projectDir,job,ctx.abort.signal);
  if(job?.recipe?.steps?.length)markRecipeNode(ctx,job,'render','done','预览已生成');
  if(stage==='production'&&manifest.engine==='nmt')await (await import('../artifacts/audio-mix.ts')).assertNmtReviewAudio(cwd,artifact,result,artifactInfo.quality.currentReviewVideo);
 }catch(error:any){if(manifest.engine==='nmt')error.renderRetryable=true;throw error}
 finally{job.renderDurationMs=(job.renderDurationMs||0)+(Date.now()-started);ctx.store.job(job)}
}

function invalidateFrameWork(ctx:any,project:any){
 ctx.invalidate(project,'keyframes');ctx.openCheckpoint(project,'keyframes');
 for(const stage of ['storyboard','production'])if(project.revisions[stage]){
  project.revisionHistory||=[];project.revisionHistory.push({stage,revision:project.revisions[stage]});delete project.revisions[stage];
 }
 delete project.outputJob;project.status='PRODUCTION';ctx.store.save(project);
}

async function saveLegacyKeyframesRevision({ctx,project,cwd,projectDir,job,artifactInfo,prepared,onLog}:any){
 const {manifest,artifact}=artifactInfo;
 const hashInput=revisionHashInput({project,planDecision:project.revisions?.plan?.plan?planDecision(project.revisions.plan.plan):null,sourceDigest:sourceDigestOf(manifest),skillIds:prepared.skillIds||[]});
 const keyframeSnapshotRoot=isScriptFirstProject(project)?await snapshotKeyframes(cwd,projectDir,job.id,manifest):null;
 const prior=project.revisions?.keyframes;
 if(prior){project.revisionHistory||=[];project.revisionHistory.push({stage:'keyframes',revision:prior})}
 project.revisions.keyframes={keyframeSnapshotRoot,artifactManifest:manifest,artifactAdapterId:prepared.config.artifact,artifact,cwd,jobId:job.id,hash:revisionHashV2({...hashInput,mediaConfig:null}),hashVersion:CURRENT_HASH_VERSION,hashInput,sourceDigest:hashInput.sourceDigest,provenance:{agentId:prepared.config.agent,skillId:prepared.skillIds[0]||'platform'},createdAt:new Date().toISOString()};
 await writeFile(path.join(projectDir,'.studio','storyboard.json'),JSON.stringify(project.revisions.keyframes,null,2)).catch(()=>{});
 await ctx.syncWorkspace(projectDir,project,onLog);
}

async function conversationChanged({project,artifactInfo,projectDir}:any){
 try{
  const active=project.revisions?.production||project.revisions?.storyboard||project.revisions?.plan;
  if(!active)return Boolean(artifactInfo?.artifact);
  if(!active.artifactManifest?.artifacts?.length){
   // Plan-stage conversation: a changed creative-plan.json triggers re-approval.
   const file=path.join(projectDir,'creative-plan.json');
   if(!existsSync(file))return false;
   const raw=JSON.parse(await readFile(file,'utf8'));
   return hash(planDecision(raw))!==hash(planDecision(active.plan||{}));
  }
  if(!artifactInfo?.manifest?.artifacts?.length)return false;
  const before=hash(active.artifactManifest.artifacts.map((item:any)=>[item.path,item.sha256]));
  const after=hash(artifactInfo.manifest.artifacts.map((item:any)=>[item.path,item.sha256]));
  return before!==after;
 }catch{return false}
}
