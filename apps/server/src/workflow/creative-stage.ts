import {createActivitySink} from '../agents/activity-store.ts';
import {prepareSoundTools} from '../skills/sound-tools.ts';
import {randomUUID} from 'node:crypto';
import {mkdir,cp,writeFile,readFile} from 'node:fs/promises';
import path from 'node:path';
import {existsSync} from 'node:fs';
import {assert,hash,validateCreativePlan,verifySkillSources,aspectWarning,planContract,planDecision} from '../../../../packages/shared/src/contracts.ts';
import {observedReads} from '../agents/reads.ts';
import {motionCoverage,planCoverageWarnings,assetCoverageWarnings,sameOtherScenes} from './guards.ts';
import {motionLibraryFor} from './motion-cards.ts';
import {setState} from './transitions.ts';
import {validateMediaPlan} from '../media/quality.ts';
import {buildTimelineProject} from '../artifacts/timeline.ts';
import {preparePlanStyleFrames,ensureStoryboardKeyframes} from '../artifacts/style-frames.ts';
import {watchQaImages} from '../artifacts/qa-images.ts';
import {writeMotionRegistry} from '../artifacts/motion-registry.ts';
import {mergePlanInferences} from '../assets/analyzer.ts';
import {planCapabilities} from '../skills/capability-planner.ts';
import {hasReferenceBreakdown,validateReferenceShifts,injectReferenceBreakdown,referenceBreakdownNote} from '../breakdown/reference.ts';
import {injectStyleContext,styleLibraryNote} from '../styles/library.ts';
import {ensureNativePublicAssets} from './native-public.ts';
import {ingestFoundAssets} from './found-assets.ts';
import {safeFile,fileHash} from '../artifacts/collector.ts';
import {manifestDigest} from '../artifacts/comp-resume.ts';
import {absorbStageIntoLibrary,libraryIndexPath,refreshLibraryDerived,writeLibraryIndex} from '../library/cache.ts';
import {contextPath,ensureContextDir,runtimePath,ensureRuntimeDir} from './context.ts';
import {runVisualQa} from '../qa/visual.ts';
import {compactAgentManifest,compactMessages,assetFinderPath,pageCapturePath,sfxSourcePath,interactionAnswerLabels,presetNeedsMotion,customReport,_stylePromptMeta} from './agent-view.ts';
import {workspaceGovernance,sourceDiscipline} from './prompts.ts';
import {sharedToolsNote,interactionProtocol} from '../skills/shared-tools.ts';
import {stageContract} from '../skills/task-prompt.ts';
import {presetGuidanceNote,isMaterialPreset} from '../skills/presets.ts';
import {flowFor,prevStage} from './flow.ts';
import {assertProductionGate} from './production.ts';
import {relativeAssetPath} from '../../../../packages/shared/src/assets.ts';

// Creative stages (plan / keyframes / storyboard / production): pre-checks,
// workspace preparation, task construction, agent execution, and output
// finalization. The job runner owns the log closure, failure archival and
// cleanup; this module owns the stage work itself.

export async function runCreativeStage(ctx:any,project:any,job:any,projectDir:string,cwd:string,metaDir:string,onLog:(text:string)=>void){
 // 平台内置流程（素材创作）走专属阶段实现，不读取外部 Skill 规范。
 if(isMaterialPreset(project.preset)){const {runMaterialStage}=await import('../material/stage.ts');return runMaterialStage(ctx,project,job,projectDir,cwd,metaDir,onLog)}
 const resumeDir=null;
 const copyPreviousArtifact=async(sourceRoot:string,item:any)=>{
  const source=path.join(sourceRoot,item.path),target=path.join(cwd,item.path);
  if(item.path.startsWith('public/assets/'))return;
  if(path.resolve(source)===path.resolve(target))return;
  if(!existsSync(source)){onLog(`\n[恢复] 跳过缺失的旧产物：${item.path}\n`);return}
  await mkdir(path.dirname(target),{recursive:true});await cp(source,target);
 };
   // —— creative stages ——
   // The plan gates storyboard and production; the storyboard checkpoint gates
   // production. Both approvals are bound to the exact revision hash.
   assertProductionGate(project,job.stage);
   // Legacy projects that still expose an independent keyframes checkpoint keep
   // its approval gate; the new flow reviews keyframes together with the pilot.
   if(job.stage==='storyboard'&&project.checkpoints?.keyframes){
    assert(project.checkpoints.keyframes.status==='approved','关键帧与分镜尚未批准，不能开始首镜制作');
    assert(project.checkpoints.keyframes.approvedHash===project.revisions.keyframes?.hash,'关键帧与分镜已变化，必须重新审核');
   }
   // Revisions share the uploaded workdir, so a later stage is expected to
   // extend the same files. Fingerprint checks of an older revision only make
   // sense for legacy isolated directories; the approval hash and per-scene
   // integrity checks still guard the shared workspace.
   if(job.stage==='storyboard'&&project.revisions?.keyframes&&path.resolve(project.revisions.keyframes.cwd)!==path.resolve(cwd)){
    assert(await ctx.fingerprint(project.revisions.keyframes.cwd,project.revisions.keyframes.artifact,project.revisions.keyframes.artifactManifest)===project.revisions.keyframes.hash,'关键帧与分镜已发生变化，请重新生成');
   }
   const flow=flowFor(project);
   if(job.stage==='production'&&prevStage(flow,'production')==='storyboard'){
    assert(project.checkpoints?.storyboard?.status==='approved','首镜样片尚未批准，不能开始制作');
    assert(project.checkpoints.storyboard.approvedHash===project.revisions.storyboard?.hash,'首镜样片已变化，必须重新审核');
    if(path.resolve(project.revisions.storyboard.cwd)!==path.resolve(cwd))assert(await ctx.fingerprint(project.revisions.storyboard.cwd,project.revisions.storyboard.artifact,project.revisions.storyboard.artifactManifest)===project.revisions.storyboard.hash,'已批准首镜发生变化，必须重新审核');
   }

   const config=project.config[job.stage]||project.config.storyboard;
   const agent=ctx.agents[config.agent],skill=ctx.skills[config.skill];
   if(!job.resumeRenderFromJobId)await agent.check();
   // Capability gate: a preset is only runnable when the real Skill files and
   // tools back every required capability. Custom per-stage configs skip the
   // preset contract but still get a manifest for the planner.
   let report=project.capabilityReport;
   const capabilityWarnings:string[]=[];
   if(project.preset!=='custom'&&project.preset){
    report=await planCapabilities({presetId:project.preset,skills:ctx.skills,editors:ctx.editors});
    // Capability detection is advisory: the Skill itself decides how to work.
    if(!report.available)capabilityWarnings.push(`制作预设「${project.preset}」能力检测未全部通过（继续按 Skill 实际能力执行）：${report.checks.filter((check:any)=>!check.ok).map((check:any)=>check.id+' '+check.detail).join('；')}`);
   }else if(typeof skill.describe==='function'){
    try{const manifest=await skill.describe();report={...customReport(skill),manifest}}catch(e:any){throw new Error('Skill 能力检测失败：'+e.message)}
   }else report=report||customReport(skill);
   project.capabilityReport=report;
   project.capabilityWarnings=capabilityWarnings;
   for(const warning of capabilityWarnings)onLog(`\n[能力检测提示] ${warning}\n`);
   if(job.stage!=='plan'&&job.stage!=='keyframes'){
    // Only the actual native renderer's prerequisites matter to this Skill.
    // An unrelated engine must never prevent the Agent from creating files.
    try{await ctx.renderer.check(project.template?.renderTarget==='nmt'?{engine:'nmt'}:typeof skill.compRenderer==='function'?{engine:'comp',...await skill.compRenderer()}:undefined)}
    catch(error:any){onLog('\n[渲染环境检查] '+error.message+'；创作可继续，实际渲染时检查所需引擎。\n')}
   }

   if(project.assetsDirty){project.assetManifest=await ctx.refreshAssetManifest(project,projectDir);delete project.assetsDirty}

   // Continue from the previous version of this same stage (a revision reuses
   // the files the agent already wrote). The approved keyframe/storyboard
   // revision is also copied for the first-shot and production stages.
   const approvedBoard=project.revisions.keyframes?.artifact||project.revisions.storyboard?.artifact;
   const prior=project.revisions[job.stage]||(job.stage==='storyboard'?project.revisions.keyframes:job.stage==='production'?project.revisions.storyboard:null);
   if(job.stage!=='plan'&&job.stage!=='keyframes'&&project.revisions.keyframes?.artifactManifest){
    for(const item of project.revisions.keyframes.artifactManifest.artifacts)await copyPreviousArtifact(project.revisions.keyframes.cwd,item)
   }
   if(prior?.artifactManifest){
    for(const item of prior.artifactManifest.artifacts)await copyPreviousArtifact(prior.cwd,item)
   }
   await ensureContextDir(cwd);
   if(approvedBoard&&job.stage!=='keyframes')await writeFile(contextPath(cwd,'approved-storyboard.json'),JSON.stringify(approvedBoard,null,2));
   if(hasReferenceBreakdown(project.referenceBreakdown))await injectReferenceBreakdown(cwd,project.referenceBreakdown);
   const styleContext=await injectStyleContext(cwd,project.template?.style).catch(()=>null);
   const liveScript=ctx.scriptFor(project);
   if(liveScript)await writeFile(path.join(cwd,'creative-script.json'),JSON.stringify(liveScript,null,2));
   if(resumeDir&&path.resolve(resumeDir)!==path.resolve(cwd)&&existsSync(resumeDir))await cp(resumeDir,cwd,{recursive:true,force:true});
   if(project.revisions.plan&&job.stage!=='plan')await writeFile(path.join(cwd,'creative-plan.json'),JSON.stringify(planContract(project.revisions.plan.plan),null,2));
   if(job.stage==='storyboard'||job.stage==='production')await ctx.prepareWorkspace(cwd);
   // The same optional tools are available throughout the native workflow.
   await cp(assetFinderPath,contextPath(cwd,'asset-finder.mjs')).catch(()=>{});
   await writeFile(contextPath(cwd,'asset-finder.json'),JSON.stringify({prefix:project.sourceFolder||''},null,2));
   await cp(pageCapturePath,contextPath(cwd,'page-capture.mjs')).catch(()=>{});
   const skillRuntime=report?.manifest?.runtime||(typeof skill.runtime==='function'?await skill.runtime().catch(()=>null):null);
   if(typeof skill.locate==='function'){
    const root=await skill.locate().catch(()=>null);
    if(root&&existsSync(sfxSourcePath(root)))await cp(sfxSourcePath(root),contextPath(cwd,'sfx-source.py')).catch(()=>{});
   }
   if(project.assetManifest)await ctx.writeAgentManifest(cwd,project.assetManifest);
   const supplies=Array.isArray(project.assetSupplies)?project.assetSupplies:[];
   if(supplies.length){
    await writeFile(contextPath(cwd,'content-facts.json'),JSON.stringify(supplies.map((item:any)=>({id:item.id,needId:item.needId,needDescription:item.needDescription,scenes:item.scenes||[],text:item.text||'',urls:item.urls||[],note:item.note||'',at:item.at})),null,2));
   }
   // The effect registry is written per project: Skill cards for the native
   // Remotion path, platform components only for the shared timeline path.
   const motionLibrary=await motionLibraryFor(project,ctx.skills).catch(()=>({skill:null,cards:[] as any[],labels:{}}));
   let motionRoot:string|null=null;
   if(motionLibrary.skill){
    const motionAdapter=ctx.skills[motionLibrary.skill];
    try{motionRoot=typeof motionAdapter?.locate==='function'?await motionAdapter.locate():(typeof motionAdapter?.root==='string'?motionAdapter.root:null)}catch{}
   }
   await writeMotionRegistry(cwd,{skillId:motionLibrary.skill,cards:motionLibrary.cards,root:motionRoot});
   // Shared material cache: last task's index + any newly found material.
   if(ctx.library){
    try{
     await writeLibraryIndex({library:ctx.library,root:ctx.library.root});
     await cp(libraryIndexPath(ctx.library.root),contextPath(cwd,'library-index.json'));
    }catch(error:any){onLog('\n[共享素材库] '+error.message+'\n')}
   }
   const focus=job.stage==='production'&&job.sceneId?approvedBoard?.scenes.find((scene:any)=>scene.id===job.sceneId):null;
   if(job.stage==='production'&&job.sceneId)assert(focus,'制作任务缺少有效镜头');
   const focusedPlan=focus&&project.revisions.plan?.plan?planContract({...project.revisions.plan.plan,scenes:project.revisions.plan.plan.scenes.filter((scene:any)=>scene.id===focus.id)}):project.revisions.plan?planContract(project.revisions.plan.plan):undefined;
   const targetSceneId=(job.stage==='keyframes'||job.stage==='storyboard')?job.targetSceneId:null;
   const allMessages=ctx.store.messages(project.id);
   const taskMessages=compactMessages(allMessages);
   const answeredInteractions=ctx.store.interactions(project.id).filter((item:any)=>item.status==='answered').map((item:any)=>({stage:item.stage,type:item.type,question:item.question,options:item.options||[],questions:item.questions||null,answer:item.answer,answerLabels:interactionAnswerLabels(item,item.answer)})).slice(-8);
   // One continuous Agent conversation per project: when the previous stage
   // used the same agent + skill, resume that session so the model keeps the
   // Skill rules and approved context it already read.
   if(!job.sessionId&&project.agentSession&&project.agentSession.agent===agent?.id&&project.agentSession.skill===skill?.id&&project.agentSession.sessionId)job.sessionId=project.agentSession.sessionId;
   const resumableFromPrevious=Boolean(job.sessionId&&!job.resumeFromJobId&&job.sessionId===project.agentSession?.sessionId);
   const task={
    id:job.id,stage:job.stage,sceneId:focus?.id,targetSceneId,focusScene:focus,repairOnly:Boolean(job.repairOnly),skillId:config.skill,brief:project.brief,
    aspect:project.aspect,preset:project.preset,creationMode:project.creationMode||null,
    analysis:undefined,
    assetManifest:compactAgentManifest(project.assetManifest),skillManifest:report?.manifest?{id:report.manifest.id,version:report.manifest.version,root:report.manifest.root}:undefined,
    skillRuntime:skillRuntime?{captureCommand:skillRuntime.captureCommand||null,sfxSourcing:Boolean(skillRuntime.sfxSourcing),workbenchLabel:skillRuntime.workbenchLabel||null,modes:skillRuntime.modes||[]}:undefined,
    assets:focus?[...new Set([...focus.assets,...(project.feedback||[]).filter((entry:any)=>entry.sceneId===focus.id).flatMap((entry:any)=>entry.assets||[]),project.revisions.plan?.plan.understanding?.narrationAsset].filter(Boolean))]:project.assets.map(relativeAssetPath),
    styleReferences:(project.styleReferences||[]).map((reference:any)=>({name:reference.name,path:'public/assets/'+reference.relativePath})),
    template:project.template||null,renderTarget:project.template?.renderTarget||null,
    sourceFolder:project.sourceFolder,approvedPlan:focusedPlan,
    approvedStoryboard:focus?{...approvedBoard,scenes:[focus]}:approvedBoard,
    implementedScenes:job.stage==='production'&&!focus&&approvedBoard?.scenes?.length?[approvedBoard.scenes[0].id]:undefined,
    pendingScenes:job.stage==='production'&&!focus&&approvedBoard?.scenes?.length?approvedBoard.scenes.slice(1).map((item:any)=>item.id):undefined,
    script:liveScript,
    referenceBreakdown:hasReferenceBreakdown(project.referenceBreakdown)?project.referenceBreakdown.meta:null,
    feedback:focus?project.feedback.filter((entry:any)=>entry.sceneId===focus.id):job.stage==='production'?project.feedback.filter((entry:any)=>entry.stage==='production'&&!entry.sceneId):project.feedback,
    model:config.model,conversation:taskMessages,interactionAnswer:job.interactionAnswer,answeredInteractions,materialStrategy:project.materialStrategy||null,sessionId:job.sessionId,
   };
   // Store the working context once. Agents read what they need instead of
   // receiving scripts, history, asset lists and production rules on every turn.
   const contextFile='skills_producer/context/task.json';
   const promptTask={...task,contextFile};
   await writeFile(contextPath(cwd,'task.json'),JSON.stringify({
    ...task,analysis:undefined,assetManifest:undefined,approvedPlan:undefined,approvedStoryboard:undefined,script:undefined,
    approvedStages:Object.entries(project.checkpoints||{}).filter(([,checkpoint]:any)=>checkpoint.status==='approved').map(([stage])=>stage),
    approvedPlanFile:project.revisions.plan?'creative-plan.json':null,
    approvedStoryboardFile:approvedBoard?'skills_producer/context/approved-storyboard.json':null,
    scriptFile:liveScript?'creative-script.json':null
   },null,2));
   const soundDirs=await prepareSoundTools(cwd);
   const readDirs=[...soundDirs,...(typeof skill.readDirs==='function'?await skill.readDirs():[]),...(ctx.library?[ctx.library.root]:[])];
   await ensureRuntimeDir(cwd);
   const transcriptPath=runtimePath(cwd,'agent-transcript.log');let transcript='';
   const appendLog=(text:string)=>{transcript=(transcript+text).slice(-2_000_000);onLog(text)};
   const resumeNote=job.resumeFromJobId?`\n从已有文件继续。${job.resumeError?'上次错误：'+job.resumeError:''}`:'';
   const answeredNote=answeredInteractions.length?`\n已由用户回答的问题：${JSON.stringify(answeredInteractions.map(({question,answer,answerLabels}:any)=>({question,answer,answerLabels})))}。按用户授权结合当前素材与 Skill 规则自行推进。`:'';
   const strategy=project.materialStrategy;
   const strategyDescription:Record<string,string>={search:'主动检索真实外部素材',video:'允许使用真实视频录屏',explore:'探索完整素材库',keep:'保留已批准方案中的素材'};
   const strategyNote=strategy?`\n用户确认的素材策略：${strategy.label||strategy.mode}（${strategyDescription[strategy.mode]||strategy.mode}）。`:'';

   const referenceNote=referenceBreakdownNote(project.referenceBreakdown);
   const presetNote=presetGuidanceNote(project.preset);
   const styleNote=styleLibraryNote(project.template?.style?_stylePromptMeta(project.template.style,styleContext):null);
   const commonPrompt=`\n用户需求：${task.brief}\n任务上下文：${contextFile}\n${sharedToolsNote()}\n${interactionProtocol}${resumeNote}${answeredNote}${strategyNote}${presetNote}${referenceNote}${styleNote}${sourceDiscipline}${workspaceGovernance}`;
   const freshPrompt=async()=>((await skill.prepareTask(promptTask))||stageContract(task))+commonPrompt;
   const resumable=typeof job.sessionId==='string'&&Boolean(job.resumeFromJobId||resumableFromPrevious||project.agentSession?.sessionId===job.sessionId);
   const prompt=job.resumeRenderFromJobId?'':resumable
    ? (typeof skill.prepareResumeTask==='function'?await skill.prepareResumeTask(promptTask):'继续当前项目会话。'+stageContract(task))+commonPrompt
    : await freshPrompt();
   let recoveredManifest:any=null,resumeFrames:string|undefined;
   const resumeRenderId=job.resumeRenderFromJobId;
   if(typeof resumeRenderId==='string'&&/^[a-f0-9-]{36}$/i.test(resumeRenderId)){
    const failedJob=ctx.store.jobs(project.id).find((entry:any)=>entry.id===resumeRenderId);
    const checkpoint=runtimePath(cwd,`render-checkpoint-${resumeRenderId}.json`);
    const saved=failedJob?.renderCheckpoint?JSON.stringify(failedJob.renderCheckpoint):await readFile(checkpoint,'utf8').catch(()=>null);
    assert(saved,'找不到上一次渲染检查点，无法直接续渲');
    recoveredManifest=JSON.parse(saved);
    const collector=ctx.artifacts[config.artifact];
    assert(recoveredManifest.stage===job.stage&&recoveredManifest.engine==='comp','上一次渲染检查点与当前阶段不匹配');
    await collector.verify({...recoveredManifest,workDir:cwd});
    const current=await collector.collect(cwd,job.stage);
    assert(manifestDigest(current)===manifestDigest(recoveredManifest),'工程内容已改变，无法安全恢复上一轮的渲染帧');
    appendLog('\n[渲染恢复] 已核验上一轮制作产物与当前工程一致，直接继续渲染（不重新调用 AI）。\n');
   }
   let agentResult;
   const nativePreviewSince=Date.now();
   if(!recoveredManifest){
    const qaWatcher=watchQaImages(cwd,{onLog:appendLog});
    const workbenchWatcher=['storyboard','production'].includes(job.stage)?await ctx.watchLiveWorkbench(project,cwd,appendLog):null;
    const onSession=(sessionId:string)=>{
     if(job.sessionId===sessionId)return;
     job.sessionId=sessionId;ctx.store.job(job);
     project.agentSession={agent:agent.id,skill:skill.id,sessionId,stage:job.stage,jobId:job.id,at:new Date().toISOString()};
     ctx.store.save(project);
    };
    const agentStarted=Date.now();
    const activity=createActivitySink(job,()=>ctx.store.job(job));
    try{agentResult=await agent.execute(task,{cwd,prompt,onLog:appendLog,signal:ctx.abort.signal,readDirs,onSession,fallbackPrompt:freshPrompt,onEvent:activity.onEvent})}
    finally{activity.finish();job.agentDurationMs=Date.now()-agentStarted;ctx.store.job(job);await qaWatcher.close();workbenchWatcher?.close()}
    job.usage=agentResult?.usage||null;
    if(agentResult?.sessionId){
     job.sessionId=agentResult.sessionId;
     project.agentSession={agent:agent.id,skill:skill.id,sessionId:agentResult.sessionId,stage:job.stage,jobId:job.id,at:new Date().toISOString()};
    }
    ctx.store.job(job);ctx.store.save(project);
    for(const message of allMessages.filter((entry:any)=>entry.status==='queued'))ctx.store.updateMessage({...message,status:'delivered',taskId:job.id});
    await writeFile(transcriptPath,transcript);
   }
   if(agentResult?.summary)ctx.store.message({id:randomUUID(),projectId:project.id,taskId:job.id,role:'agent',text:agentResult.summary,createdAt:new Date().toISOString()});
   if(agentResult?.interaction){ctx.pauseForInteraction(project,job,agentResult.interaction,agentResult.sessionId);return false}
   let foundAssets:any[]=[];
   if(['plan','keyframes','storyboard','production'].includes(job.stage)){
    try{foundAssets=await ingestFoundAssets({project,cwd,projectDir,uploadsRoot:ctx.uploadsRoot,onLog});if(foundAssets.length)await ctx.refreshAssetManifestFile(project,projectDir)}catch(error:any){onLog(`\n[素材检索] 自动收录失败（不影响当前阶段）：${error.message}\n`)}
   }
   // Keep the shared cache index fresh after the Agent's discoveries (found
   // assets were ingested above; fonts/CSS may be new).
   if(ctx.library&&['plan','keyframes'].includes(job.stage)){
    try{await refreshLibraryDerived({library:ctx.library});await writeLibraryIndex({library:ctx.library,root:ctx.library.root})}catch(error:any){onLog(`\n[素材库] 索引刷新失败（不影响当前阶段）：${error.message}\n`)}
   }

   if(job.stage!=='plan')await ctx.ingestStageScript(project,cwd,projectDir,onLog);

   if(job.stage==='plan'){
    const planReadWarnings:string[]=[];
    let raw:any=null;
    try{raw=await ctx.readPlanFile(cwd)}
    catch(error:any){
     planReadWarnings.push(`未找到或无法读取 creative-plan.json：${error.message}；按 Skill 实际产物继续，可在此补充方案说明`);
     raw={schemaVersion:2,understanding:{summary:''},style:{direction:''},assets:{existing:[],needs:[]},scenes:[],skillSources:[]};
    }
    if(foundAssets.length&&raw&&typeof raw==='object'&&raw.assets){
     const byNeed=new Map(foundAssets.filter((record:any)=>record.needId).map((record:any)=>[record.needId,record]));
     raw.assets.existing=Array.isArray(raw.assets.existing)?raw.assets.existing:[];
     for(const need of raw.assets.needs||[]){const record=byNeed.get(need?.id);if(!record)continue;need.status='existing';need.assetId=record.id;if(!raw.assets.existing.includes(record.id))raw.assets.existing.push(record.id)}
    }
    let plan:any;
    try{plan=validateCreativePlan(raw)}
    catch(e:any){
     planReadWarnings.push(`creative-plan.json 内容按兼容方式读取：${e.message}`);
     plan=raw&&typeof raw==='object'&&!Array.isArray(raw)?raw:{schemaVersion:2,understanding:{summary:''},style:{direction:''},assets:{existing:[],needs:[]},scenes:[],skillSources:[]};
     plan.scenes=Array.isArray(plan.scenes)?plan.scenes:[];
    }
    if(typeof skill.validatePlan==='function'){try{plan=skill.validatePlan(plan)}catch(e:any){planReadWarnings.push(`Skill 方案校验提示：${e.message}`)}}
    // 拆片复刻：对齐表问题作为审核提示，不阻断创作本身。
    if(hasReferenceBreakdown(project.referenceBreakdown)&&!isMaterialPreset(project.preset)){
     const alignment=validateReferenceShifts(plan,project.referenceBreakdown);
     if(alignment.problems.length)planReadWarnings.push('拆片复刻对齐表提示：'+alignment.problems.join('；'));
     if(alignment.warnings.length)plan.warnings=[...(plan.warnings||[]),...alignment.warnings];
    }
    if(planReadWarnings.length)plan.warnings=[...(plan.warnings||[]),...planReadWarnings];
    // Motion suggestions in the plan must point at recipes that really exist in
    // the detected family (or its declared motion companion). This is the same
    // index used later to validate the storyboard, so the plan cannot promise a
    // card the Skill does not ship.
    const motionFamilies=[config.skill,...(presetNeedsMotion(project.preset)?[report?.motionSkill?.id].filter(Boolean):[])] as string[];
    const knownRecipes=new Set<string>();
    for(const family of motionFamilies){const adapter=ctx.skills[family];if(adapter&&typeof adapter.motionLibrary==='function'){try{for(const recipe of await adapter.motionLibrary())knownRecipes.add(recipe.id)}catch{}}}
    // Unknown recipe IDs are retained for the user to review and reported as unverified reuse.
    const fakeCards:string[]=[];
    for(const scene of plan.scenes)for(const motion of scene.motion||[])if(motion.kind==='motion_recipe'){
     const id=typeof motion.id==='string'?motion.id:null;
     if(!id||!knownRecipes.has(id))fakeCards.push(`${scene.id}: ${id||'（未写 ID）'}`);
    }
    if(fakeCards.length){
     plan.warnings=[...(plan.warnings||[]),`以下动效配方尚未在注册表核实（${motionFamilies.join('+')}），待审核：${fakeCards.join('、')}`];
    }
    const reads=observedReads(transcript,cwd);
    const roots=[...(typeof skill.readDirs==='function'?await skill.readDirs():[]),cwd];
    // 区分已观察到的读取、未观察到读取和执行器没有可解析记录。
    // 日志不完整时只标注未核实，不能据此断定 Agent 没有读取文件。
    const observed=reads.paths.length?reads.paths:reads.toolEvents>0?[]:undefined;
    const evidence=verifySkillSources({claimed:plan.skillSources,observed,roots});
    if(evidence.missing?.length)plan.warnings=[...(plan.warnings||[]),`Skill 资源核对提示：${evidence.readEvidence}`];
    project.assetManifest=mergePlanInferences(project.assetManifest,plan,{transcript,planHash:hash(plan)});
    await ctx.refreshAssetManifestFile(project,projectDir);
    const styleFrames=await preparePlanStyleFrames({cwd,plan,project,jobId:job.id,previewsDir:path.join(projectDir,'previews'),assetManifest:project.assetManifest}).catch((error:any)=>{onLog(`\n[静态预览帧] 生成失败：${error.message}\n`);return []});
    project.revisions.plan={plan,evidence,styleFrames,transcript:transcript.slice(-40_000),cwd,jobId:job.id,hash:hash(planDecision(plan)),provenance:{agentId:agent.id,skillId:skill.id},assetManifestHash:hash(project.assetManifest),createdAt:new Date().toISOString()};
    if(plan.script){project.script=plan.script;project.scriptUpdatedAt=new Date().toISOString();await writeFile(path.join(projectDir,'creative-script.json'),JSON.stringify(plan.script,null,2));await writeFile(path.join(cwd,'creative-script.json'),JSON.stringify(plan.script,null,2))}
    // Record which Skill version produced the plan; an upgrade later is
    // flagged for compatibility re-validation instead of silently assumed.
    project.skillVersions||={};
    for(const manifest of [report?.manifest,report?.motionSkill].filter(Boolean))project.skillVersions[manifest.id]={version:manifest.version,fingerprint:manifest.fingerprint,at:new Date().toISOString()};
    project.assetNeeds=plan.assets?.needs||[];
    await ctx.writePlanFiles(projectDir,null,plan);
    await ctx.syncWorkspace(projectDir,project,onLog);
    ctx.openCheckpoint(project,'plan');
    setState(project,'PLAN_REVIEW',x=>ctx.store.save(x));
   }else if(job.stage==='keyframes'){
    const collector=ctx.artifacts[config.artifact];
    const collectKeyframes=()=>collector.collect(cwd,'storyboard').catch((error:any)=>{
     throw new Error(`Agent 没有产出可确认的关键帧与分镜：${error.message}`);
    });
    let artifactManifest=await collectKeyframes();
    artifactManifest.adapterId=config.artifact;
    let artifact=artifactManifest.storyboard;
    if(!artifact.narrationAsset&&project.revisions.plan?.plan?.understanding?.narrationAsset)artifact.narrationAsset=project.revisions.plan.plan.understanding.narrationAsset;
    const keyframeResult=await ensureStoryboardKeyframes({cwd,artifact,project,assetManifest:project.assetManifest});
    if(keyframeResult.changed){
     const storyboardFile=await ctx.storyboardFilePath(cwd);
     await writeFile(storyboardFile,JSON.stringify(artifact,null,2));
     artifactManifest=await collectKeyframes();
     artifactManifest.adapterId=config.artifact;
     artifact=artifactManifest.storyboard;
     if(!artifact.narrationAsset&&project.revisions.plan?.plan?.understanding?.narrationAsset)artifact.narrationAsset=project.revisions.plan.plan.understanding.narrationAsset;
    }
    skill.validateOutput(artifact,'storyboard');
    const reviewWarnings:string[]=[...keyframeResult.warnings,...(artifactManifest.warnings||[])];
    const aspectNote=aspectWarning(project.aspect,artifact);
    if(aspectNote)reviewWarnings.push(aspectNote);
    if(skill.nativeWorkflow?.requiresShotbook&&artifact.shotbook){
     try{await safeFile(cwd,artifact.shotbook)}catch(error:any){reviewWarnings.push('storyboard 指向的 SHOTBOOK 文件不存在：'+artifact.shotbook)}
    }else if(skill.nativeWorkflow?.requiresShotbook){
     reviewWarnings.push('未提供 Skill 要求的 SHOTBOOK（可在返修时补充；不影响继续审核）');
    }
    if(artifact.scenes.some((scene:any)=>scene.motionRefs?.length)){
     const families=[config.skill,...(presetNeedsMotion(project.preset)?[report?.motionSkill?.id].filter(Boolean):[])];
     const known=new Set<string>();
     for(const family of families){const adapter=ctx.skills[family];if(adapter&&typeof adapter.motionLibrary==='function'){try{for(const recipe of await adapter.motionLibrary())known.add(recipe.id)}catch{}}}
     reviewWarnings.push(...motionCoverage(artifact,known,families.join('+')));
    }
    artifact.source=artifactManifest.source;artifact.previewPath=artifactManifest.preview;artifact.requireAudio=Boolean(artifact.narrationAsset);
    if(project.revisions.plan){
     reviewWarnings.push(...planCoverageWarnings(artifact,project.revisions.plan.plan));
     reviewWarnings.push(...assetCoverageWarnings(artifact,project.revisions.plan.plan,(project.assetManifest?.assets||[]).map((asset:any)=>asset.relativePath)));
    }
    if(prior?.artifact&&targetSceneId){
     try{sameOtherScenes(artifact,prior.artifact,targetSceneId)}
     catch(error:any){reviewWarnings.push(error.message+'。本次仍按 Skill 实际产物继续，请在审核时确认其他镜头变化')}
    }
    artifact.reviewWarnings=[...new Set(reviewWarnings)];
    const keyframesHash=await ctx.fingerprint(cwd,artifact,artifactManifest);
    if(project.revisions.keyframes){project.revisionHistory||=[];project.revisionHistory.push({stage:'keyframes',revision:project.revisions.keyframes})}
    project.revisions.keyframes={artifactManifest,artifactAdapterId:config.artifact,artifact,cwd,jobId:job.id,hash:keyframesHash,provenance:{agentId:agent.id,skillId:skill.id},createdAt:new Date().toISOString()};
    await writeFile(path.join(metaDir,'storyboard.json'),JSON.stringify(project.revisions.keyframes,null,2));
    await ctx.syncWorkspace(projectDir,project,onLog);
    // Keyframes are an internal fast stage: continue straight into the first-shot
    // pilot and let the user review keyframes + pilot together in one checkpoint.
    job.status='completed';ctx.store.job(job);
    ctx.enqueue(project,'storyboard');
    return false;
   }else{
    const collector=ctx.artifacts[config.artifact];
    await ensureNativePublicAssets(cwd);
    const artifactManifest=await collector.collect(cwd,job.stage).catch((error:any)=>{
     // A missing index/storyboard is the agent's output problem, not a platform
     // fault: keep the raw reason so the summary asks for a concrete fix.
     throw new Error(`Agent 没有产出可渲染的产物：${error.message}`);
    });
    await writeFile(path.join(metaDir,'manifest.json'),JSON.stringify(artifactManifest,null,2));
    artifactManifest.adapterId=config.artifact;
    const artifact=artifactManifest.storyboard;
    const nativeWorkflow=artifactManifest.engine==='nmt'?null:skill.nativeWorkflow||null;
    const artifactWarnings:string[]=[];
    if(nativeWorkflow?.requiresShotbook&&!artifactManifest.shotbook)artifactWarnings.push('缺少 Skill 要求的 SHOTBOOK：studio-artifacts.json 未索引 SHOTBOOK 文件（继续渲染，请在审核时确认）');
    if(nativeWorkflow?.engine==='native'&&(artifactManifest.engine!=='native'||!artifactManifest.source))artifactWarnings.push('该 Skill 通常要求原生 Remotion 工程，本次产物未提供原生工程索引（按现有产物继续渲染）');
    // A project that ships storyboard + timeline data is rendered by the one
    // shared engine. Skills that emit their own Remotion project keep the
    // native path; both are real renders, never a stand-in.
    // The plan is where the narration audio is identified; use it when the
    // storyboard did not repeat it, so the shared engine still gets the voice.
    if(!artifact.narrationAsset&&project.revisions.plan?.plan?.understanding?.narrationAsset)artifact.narrationAsset=project.revisions.plan.plan.understanding.narrationAsset;
    let timelineProject:any=null;
    if(artifactManifest.engine==='timeline'){
     // A Skill may ship a timeline sidecar; if it ships nothing but a
     // storyboard, the timeline is derived from the storyboard and flagged as
     // structural placeholder rather than pretending to be finished design.
     timelineProject=await buildTimelineProject({cwd,storyboard:artifact,assetManifest:project.assetManifest}).catch((error:any)=>{
      throw new Error(`时间轴编译失败：${error.message}。请检查 storyboard.json 与 timeline.json 的镜头 id/时长/图层是否一致`);
     });
     artifact.timeline=timelineProject.timeline;
     artifact.renderEngine='timeline';
     artifact.timelineWarnings=timelineProject.warnings;
     artifact.placeholderScenes=timelineProject.placeholderScenes;
    }else if(artifactManifest.engine==='nmt'){
     artifact.renderEngine='nmt';artifact.nmt=artifactManifest.nmt;
    }else if(artifactManifest.engine==='comp'){
     artifact.renderEngine='comp';
     artifact.compPath=artifactManifest.comp;
     artifact.compAudio=artifactManifest.audio;
     artifact.compRenderer=typeof skill?.compRenderer==='function'?await skill.compRenderer():null;
    }else{
     artifact.renderEngine='native';
    }
    skill.validateOutput(artifact,job.stage);
    if(nativeWorkflow?.enforceMotionSources){
     const targetScenes=job.stage==='production'?artifact.scenes:artifact.scenes.slice(0,1);
     const missing:string[]=[];
     for(const scene of targetScenes)for(const ref of scene.motionRefs||[]){const id=typeof ref==='string'?ref:ref?.id;if(id&&!artifactManifest.motionSources?.[id])missing.push(`${scene.id}: ${id}`)}
     if(missing.length)artifactWarnings.push('以下动效卡已声明复用，但 studio-artifacts.json.motionSources 未登记工程内卡片源码：'+missing.join('、'));
    }
    const reviewWarnings:string[]=[...(artifact.timelineWarnings||[]),...artifactWarnings,...(artifactManifest.warnings||[])];
    const aspectNote=aspectWarning(project.aspect,artifact);
    if(aspectNote)reviewWarnings.push(aspectNote);
    if(artifact.scenes.some((scene:any)=>scene.motionRefs?.length)){
     const families=[config.skill,...(presetNeedsMotion(project.preset)?[report?.motionSkill?.id].filter(Boolean):[])];
     const known=new Set<string>();
     for(const family of families){const adapter=ctx.skills[family];if(adapter&&typeof adapter.motionLibrary==='function'){try{for(const recipe of await adapter.motionLibrary())known.add(recipe.id)}catch{}}}
     const coverage=motionCoverage(artifact,known,families.join('+'));
     reviewWarnings.push(...coverage);
    }
    artifact.source=artifactManifest.source;artifact.previewPath=artifactManifest.preview;artifact.requireAudio=Boolean(artifact.narrationAsset);
    if(job.stage==='storyboard'){
     const missingKeyframes=artifact.scenes.filter((scene:any)=>!Array.isArray(scene.keyframes)||!scene.keyframes.length).map((scene:any)=>scene.id);
     if(missingKeyframes.length)reviewWarnings.push(`以下镜头缺少多节点关键帧设计（对应问题场景/片段不只开头）：${missingKeyframes.join('、')}。可在返修意见中要求补齐每镜入场/中段/落定关键帧`);
    }
    if(project.revisions.plan){
     // Gaps are surfaced at review and handed back on revision; they don't
     // stop the rest of the film from being produced and judged.
     reviewWarnings.push(...planCoverageWarnings(artifact,project.revisions.plan.plan));
     reviewWarnings.push(...assetCoverageWarnings(artifact,project.revisions.plan.plan,(project.assetManifest?.assets||[]).map((asset:any)=>asset.relativePath)));
    }
    // A per-scene repair may not silently rewrite the other approved scenes.
    // This is an integrity error, so it fails the job with a precise diff list.
    if(job.stage==='storyboard'&&prior?.artifact&&targetSceneId){
     try{sameOtherScenes(artifact,prior.artifact,targetSceneId)}
     catch(error:any){reviewWarnings.push(error.message+'。本次仍按 Skill 实际产物继续，请在审核时确认其他镜头变化')}
    }
    // A targeted production repair normally touches one scene; other scene
    // changes are surfaced for review instead of blocking the render.
    if(job.stage==='production'&&job.repairOnly&&job.sceneId&&prior?.artifact){
     try{sameOtherScenes(artifact,prior.artifact,job.sceneId)}
     catch(error:any){reviewWarnings.push(error.message+'。本次仍按 Skill 实际产物继续，请在审核时确认其他镜头变化')}
    }
    if(job.stage==='production'){
     const unfinished=artifact.scenes.filter((scene:any)=>/待制作|占位|placeholder/i.test(scene.design||'')||/placeholder/i.test(scene.implementation?.componentId||'')).map((scene:any)=>scene.id);
     if(unfinished.length)reviewWarnings.push(`以下镜头仍留有待制作或占位标记：${unfinished.join('、')}`);
    }
    await mkdir(path.join(cwd,'.studio-render'),{recursive:true});
    const quality=await validateMediaPlan(cwd,artifact,project.assetManifest,artifactManifest);
    if(quality?.warnings?.length)reviewWarnings.push(...quality.warnings);
    artifact.reviewWarnings=[...new Set(reviewWarnings)];
    await ctx.fingerprint(cwd,artifact,artifactManifest);
    setState(project,'PRODUCTION',x=>ctx.store.save(x));
    if(artifactManifest.engine==='comp'){
     if(recoveredManifest)assert(manifestDigest(artifactManifest)===manifestDigest(recoveredManifest),'渲染前工程内容发生改变，已停止旧帧恢复');
     job.renderCheckpoint=artifactManifest;ctx.store.job(job);
     await writeFile(runtimePath(cwd,`render-checkpoint-${job.id}.json`),JSON.stringify(artifactManifest));
    }
    let renderResult:any;
    const renderStarted=Date.now();
    try{renderResult=await ctx.renderer.render(cwd,artifact,path.join(cwd,'.studio-render/preview.mp4'),job.stage==='storyboard'?'pilot':'preview',{manifest:artifactManifest,onLog,signal:ctx.abort.signal,resumeFrames,nativePreviewSince:recoveredManifest?undefined:nativePreviewSince})}
    finally{job.renderDurationMs=Date.now()-renderStarted;ctx.store.job(job)}

    if(renderResult?.soundEvents)artifact.soundEvents=renderResult.soundEvents;
    if(renderResult?.warnings?.length)artifact.reviewWarnings=[...new Set([...(artifact.reviewWarnings||[]),...renderResult.warnings])];
    const visualQa=await runVisualQa(path.join(cwd,'.studio-render/preview.mp4'),artifact,path.join(cwd,'.studio-tmp','visual-qa'));
    if(visualQa.warnings.length)artifact.reviewWarnings=[...new Set([...(artifact.reviewWarnings||[]),...visualQa.warnings])];
    artifact.visualQa={ok:visualQa.ok,warnings:visualQa.warnings,blackFrameCount:visualQa.blackFrameCount,checkedAt:new Date().toISOString()};
    if(ctx.abort.signal.aborted)throw new Error('用户取消');
    const styleFrames=job.stage==='storyboard'&&ctx.renderer.styleFrames?await ctx.renderer.styleFrames(path.join(cwd,'.studio-render/preview.mp4'),artifact.scenes[0].durationFrames,artifact.fps,path.join(cwd,'.studio-render/style-frames')):[];
    if(project.revisions[job.stage]?.quality){project.revisionHistory||=[];project.revisionHistory.push({stage:job.stage,revision:project.revisions[job.stage]})}
    project.revisions[job.stage]={artifactManifest,artifactAdapterId:config.artifact,quality,pilot:job.stage==='storyboard',styleFrames:styleFrames.map((_,i)=>`style-${i+1}.jpg`),artifact,cwd,jobId:job.id,hash:await ctx.fingerprint(cwd,artifact,artifactManifest),provenance:{agentId:agent.id,skillId:skill.id},createdAt:new Date().toISOString()};
    await writeFile(path.join(metaDir,job.stage==='storyboard'?'storyboard.json':'render-manifest.json'),JSON.stringify(project.revisions[job.stage],null,2));
    await ctx.syncWorkspace(projectDir,project,onLog);
    if(ctx.library){
     try{
      const ingested=await absorbStageIntoLibrary({library:ctx.library,project,cwd,projectDir,uploadsRoot:ctx.uploadsRoot,job,artifactManifest,onLog});
      job.libraryIngest={added:ingested?.added||0,deduplicated:ingested?.deduplicated||0,fonts:ingested?.fonts||0,found:ingested?.found||0,errors:ingested?.errors||0};
      await writeLibraryIndex({library:ctx.library,root:ctx.library.root});
     }catch(error:any){job.libraryIngest={error:error.message};onLog(`\n[素材库] 入库失败（不影响项目）：${error.message}\n`)}
    }
    await cp(path.join(cwd,'.studio-render/preview.mp4'),path.join(projectDir,'previews',job.id+'.mp4'));
    for(const [i,file] of styleFrames.entries())await cp(file,path.join(projectDir,'previews',`${job.id}-style-${i+1}.jpg`));
    await ctx.syncWorkspace(projectDir,project,onLog);
    if(job.noteId){
     const note=project.review?.notes?.find((item:any)=>item.id===job.noteId);
     if(note){const at=new Date().toISOString();note.status='待看';note.progressStage='整片已重渲，等待人工复核';note.stageAt=at;note.doneAt=at;note.updatedAt=at;note.log.push({at,stage:'整片已重渲，等待人工复核',owner:note.owner||''})}
    }
    if(job.stage==='storyboard'){
     ctx.openCheckpoint(project,'storyboard');
     setState(project,'PRODUCTION',x=>ctx.store.save(x));
    }else{
     ctx.openCheckpoint(project,'delivery');
     setState(project,'DELIVERY_REVIEW',x=>ctx.store.save(x));
    }
   }
 return true;
}
