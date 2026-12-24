import {assertProductionGate} from './production.ts';
import {isScriptFirstProject} from '../../../../packages/shared/src/review.ts';
import {assertKeyframesUnchanged} from '../artifacts/keyframes.ts';
import {currentCheckpoint} from './interaction.ts';
const creativeStages=['plan','keyframes','storyboard','production'];
import {randomUUID} from 'node:crypto';
import {mkdir,cp,rm,rename,stat,lstat,symlink,readFile,readdir,realpath} from 'node:fs/promises';
import path from 'node:path';
import {existsSync,realpathSync,statSync,mkdirSync,writeFileSync} from 'node:fs';
import {relativeAssetPath} from '../../../../packages/shared/src/assets.ts';
import {assert,hash,aspectRatio,normalizeAgentEffort} from '../../../../packages/shared/src/contracts.ts';
import {setState,statusForStage} from './transitions.ts';
import {projectDirectoryName} from '../artifacts/workspace.ts';
import {assertPreset} from '../skills/presets.ts';
import {recipeMarkerFor} from './recipe.ts';
import {hasReferenceBreakdown} from '../breakdown/reference.ts';
import {referenceStyleFromImage} from '../artifacts/style-options.ts';
import {invalidateApprovals,checkpointIdFor} from './domain.ts';
import {validateUploadedMaterials} from './materials.ts';
import {projectMaterialRoots} from '../assets/location.ts';
import {flowFor,flowForNewProject,nextStage} from './flow.ts';
import {interactionAnswerLabels} from './agent-view.ts';
import {isAllowedDownloadUrl} from '../assets/providers/shared.ts';
import {isCompRenderInterruption} from '../artifacts/comp-resume.ts';
import {previewDigestOf,sourceDigestOf,revisionHashV2} from './revision-hash.ts';
import {previewMatchesManifest} from '../artifacts/live-preview.ts';
import {runtimeRoot} from './context.ts';
import {platformRuntimeDir,registerRuntimeRoot,unregisterRuntimeRoot} from './runtime-registry.ts';
import {effectiveCreationConfig} from './creative-context.ts';

// Project operations: creation, queueing, approvals, revisions, invalidation,
// interactions and editor hand-off. Every function takes the Workflow instance
// as ctx and preserves the original sync/transaction semantics.

export async function migrateProjectDirectories(ctx:any){
  for(const project of ctx.store.list()){
   // A user-picked folder is already the workspace. Re-bind its runtime
   // directory after a restart instead of moving anything inside the folder.
   if(project?.workspace?.external&&project.workspace.path){
    const runtimeDir=project.runtimeDir||platformRuntimeDir(project.id,ctx.root);
    if(!project.runtimeDir){project.runtimeDir=runtimeDir;ctx.store.save(project)}
    registerRuntimeRoot(String(project.workspace.path),runtimeDir);
    continue;
   }
   const target=ctx.projectDirFor(project);
   const legacy=path.join(ctx.root,project.id);
   if(path.resolve(target)!==path.resolve(legacy)&&existsSync(legacy)&&!existsSync(target)){
    await mkdir(path.dirname(target),{recursive:true});
    await rename(legacy,target);
   }
   // Older builds kept agent CLI state/render caches inside the workspace as
   // ai_runtime/. Move it out to data/runtime so project folders only contain
   // authored work.
   const legacyRuntime=path.join(target,'ai_runtime');
   if(existsSync(legacyRuntime)){
    const runtime=runtimeRoot(target);
    if(!existsSync(runtime)){
     await mkdir(path.dirname(runtime),{recursive:true});
     await rename(legacyRuntime,runtime).catch(()=>{});
    }
    await rm(legacyRuntime,{recursive:true,force:true}).catch(()=>{});
   }
   for(const revision of [...Object.values(project.revisions||{}),...(project.revisionHistory||[]).map((entry:any)=>entry?.revision)].filter(Boolean) as any[]){
    if(revision.cwd===legacy)revision.cwd=target;
   }
   project.workspace={folder:path.basename(target),path:target,updatedAt:new Date().toISOString()};
   ctx.store.save(project);
  }
}

export async function prepareAgentAssets(_ctx:any, project:any,cwd:string){
  const assetsDir=path.join(cwd,'public','assets');
  await mkdir(assetsDir,{recursive:true});
  // A user-picked workspace already holds the material; expose it to the Agent
  // and renderers through relative symlinks instead of copying bytes. Every
  // link stays inside the workspace, so the sandbox and artifact checks accept
  // it. Legacy uploads keep the copy for projects whose workspace differs.
  const external=Boolean(project?.workspace?.external&&project.workspace.path);
  for(const asset of [...(project?.assets||[]),...(project?.styleReferences||[])]){
   if(!asset?.path)continue;
   const target=path.join(assetsDir,...relativeAssetPath(asset).split('/'));
   const source=path.resolve(asset.path);
   if(path.resolve(target)===source)continue;
   if(external){
    const existing=await lstat(target).catch(()=>null);
    if(existing?.isSymbolicLink()){
     const current=await realpath(target).catch(()=>null);
     if(current===await realpath(source).catch(()=>null))continue;
    }
    await rm(target,{recursive:true,force:true});
    await mkdir(path.dirname(target),{recursive:true});
    await symlink(path.relative(path.dirname(target),source),target);
    continue;
   }
   try{const [a,b]=await Promise.all([stat(source),stat(target)]);if(a.isFile()&&b.isFile()&&a.size===b.size&&a.mtimeMs===b.mtimeMs)continue}catch{}
   await rm(target,{recursive:true,force:true});
   await mkdir(path.dirname(target),{recursive:true});
   await cp(source,target,{preserveTimestamps:true});
  }
}

/** 素材创作成片后的可选音频校准（earshot）：由用户在成片审核页选择触发。 */
export function startAudioReview(ctx:any, id:string){
  return ctx.store.transaction(()=>{
   const project=ctx.store.get(id);
   assert(!ctx.store.jobs(id).some((job:any)=>['queued','running'].includes(job.status)),'已有任务正在执行，请等待完成后再做音频校准');
   assert(project.revisions?.production?.artifact,'当前项目还没有成片，无法做音频校准');
   ctx.invalidate(project,'production');ctx.store.save(project);
   return ctx.enqueue(project,'audio-review',{previousStatus:project.status});
  });
}

export function submitDraftFeedback(ctx:any, id:string, input:any={}){
  return ctx.store.transaction(()=>{
   const project=ctx.store.get(id);
   assert(project.revisions.plan||project.revisions.production||project.revisions.storyboard,'还没有可修改的作品');
   assert(!ctx.store.jobs(id).some((job:any)=>['queued','running'].includes(job.status)),'已有任务正在执行，请等待完成后再提交修改');
   const text=String(input.text||input.feedback||'').trim();
   assert(text,'请填写修改意见');
   const sceneId=input.sceneId?String(input.sceneId):null;
   const active=project.revisions.production?'production':project.revisions.storyboard?'storyboard':'plan';
   const revision=project.revisions[active];
   if(sceneId)assert((revision.artifact?.scenes||revision.plan?.scenes||[]).some((scene:any)=>scene.id===sceneId),'所选镜头不存在');
   const item:any={stage:active,text,sceneId,visualNotes:'',assets:[],draft:active==='plan',...(input.scriptEdited?{scriptEdited:true}:{}),...(input.scriptParagraph?{scriptParagraph:input.scriptParagraph}:{}),at:new Date().toISOString()};
   const previousStatus=project.status;
   project.feedback.push(item);if(active!=='plan')ctx.invalidate(project,active);ctx.store.save(project);
   const job=ctx.enqueue(project,active==='plan'?'plan-update':active,{intent:'revision',feedbackItem:item,sceneId,repairOnly:active!=='plan'&&Boolean(sceneId),previousStatus,...(input.scriptParagraph?{scriptParagraph:input.scriptParagraph}:{})});
   return job;
  });
}

export function create(ctx:any, input){
  assert(typeof input.title==='string'&&input.title.trim(),'请填写项目名称');
  assert(typeof input.brief==='string'&&input.brief.trim(),'请填写制作要求');
  // A folder picked on the user's own disk is the project workspace: material
  // and every produced file live there, so no per-project folder is reserved.
  const externalWorkspace=Boolean(input.workspace?.external&&input.workspace?.path);
  let workspaceFolder='';
  if(input.sourceFolder&&!externalWorkspace){
   const folder=relativeAssetPath({relativePath:input.sourceFolder});assert(!folder.includes('/'),'上传目录名必须是单个文件夹');
   for(const asset of input.assets||[]){
    const relative=relativeAssetPath(asset);
    assert(relative.includes('/'),'项目素材必须位于所选上传目录内：'+relative);
    const sourceFolder=String(asset.sourceFolder||relative.split('/')[0]||'');
    assert(sourceFolder&&!sourceFolder.startsWith('.'),'项目素材必须来自所选上传目录：'+relative);
   }
   const dirName=projectDirectoryName({sourceFolder:folder});
   const used=new Set(ctx.store.list().map((item:any)=>projectDirectoryName(item)));
   workspaceFolder=dirName;
   for(let version=2;used.has(workspaceFolder)||existsSync(path.join(ctx.root,workspaceFolder));version++)workspaceFolder=`${dirName}-${version}`;
  }
  // Presets are convenience combinations; a project may also run without a
  // Skill at all. Explicit per-stage configs are kept as legacy overrides.
  let presetId=input.preset||input.config?.preset||(input.config?'custom':ctx.defaults?.preset||'custom');
  const preset=presetId==='custom'?null:assertPreset(presetId);
  // 「拆片复刻」项目必须绑定一次已完成的拆片：快照在创建时冻结并存进项目，
  // 后续拆片记录被删除或修订也不会偷偷改变已批准的参考。
  const referenceBreakdown=input.referenceBreakdown&&typeof input.referenceBreakdown==='object'?input.referenceBreakdown:null;
  if(referenceBreakdown&&!hasReferenceBreakdown(referenceBreakdown))throw new Error('拆片参考快照无效：缺少镜头表');

  const rawReferenceSource=input.referenceSource&&typeof input.referenceSource==='object'&&!Array.isArray(input.referenceSource)?input.referenceSource:null;
  if(rawReferenceSource&&(typeof rawReferenceSource.videoFile!=='string'||!rawReferenceSource.videoFile))throw new Error('参考视频来源无效：缺少视频文件');
  const referenceSource=rawReferenceSource?{id:String(rawReferenceSource.id||''),title:String(rawReferenceSource.title||'参考视频'),videoFile:String(rawReferenceSource.videoFile),subtitleFile:rawReferenceSource.subtitleFile?String(rawReferenceSource.subtitleFile):null,videoInfo:rawReferenceSource.videoInfo&&typeof rawReferenceSource.videoInfo==='object'?rawReferenceSource.videoInfo:null}:null;
  const aspect=input.aspect||ctx.defaults?.aspect||'16:9';
  assert(aspectRatio(aspect),'无效画面比例：'+aspect);
  const config:any={...(input.config||ctx.defaults||{})};
  if(!input.config&&ctx.defaults)config.preset=presetId;
  const requestedEffort=normalizeAgentEffort(input.config?.creation?.effort??config.effort??config.production?.effort??config.plan?.effort??ctx.defaults?.effort??null);
  const creationMode=input.creationMode?String(input.creationMode):null;
  const flow=flowForNewProject({presetId,explicitFlow:input.flow,config:input.config,creationMode});
  // Only the requested fields are normalised. A project may have no Skill.
  const legacyExplicitConfig=Boolean(input.config&&!input.config.creation&&['keyframes','storyboard'].some(stage=>input.config[stage]));
  const explicitStageSkill=(input.config?.creation?.skillIds??input.skillIds??input.skills??(legacyExplicitConfig?(input.config?.plan?.skill?[input.config.plan.skill]:input.config?.production?.skill?[input.config.production.skill]:null):null));
  const requestedSkills=explicitStageSkill??(preset&&!preset.builtin&&preset.skillId?[preset.skillId]:[]);
  const skillIds=(Array.isArray(requestedSkills)?requestedSkills:[requestedSkills]).filter((id:any)=>typeof id==='string'&&id.trim()).map((id:string)=>id.trim());
  const stageArtifact=config.production?.artifact||config.plan?.artifact||ctx.defaults?.production?.artifact||ctx.defaults?.storyboard?.artifact||'talkcraft-artifacts';
  const agentId=input.config?.creation?.agent||config.production?.agent||config.plan?.agent||ctx.defaults?.production?.agent||ctx.defaults?.storyboard?.agent||Object.keys(ctx.agents||{})[0];
  assert(agentId&&ctx.agents[agentId],'未知执行器：'+(agentId||'（空）'));
  const artifactId=input.config?.creation?.artifact||stageArtifact;
  assert(ctx.artifacts[artifactId],'未知产物适配器：'+artifactId);
  for(const id of skillIds)assert(ctx.skills?.[id],'Unknown selected Skill or not installed: '+id);
  // 自由创作入口已取消：未选择外部 Skill 的新项目一律归为「素材创作」。
  if(presetId==='custom'&&!skillIds.length&&input.config?.creation)presetId='chaipian-remake';
  const recipeMarker=recipeMarkerFor({presetId,hasCreationConfig:Boolean(input.config?.creation),skillIds});
  // New projects persist one effective creation config; per-stage entries are
  // still filled for legacy readers/old jobs. Stage-specific overrides from an
  // explicit legacy input are preserved as-is.
  const sharedModel=typeof input.config?.creation?.model==='string'&&input.config.creation.model.trim()?input.config.creation.model.trim():(typeof config.model==='string'?config.model.trim():'');
  config.creation={
   agent:(input.config?.creation?.agent||config.production?.agent||config.plan?.agent||agentId),
   model:sharedModel||input.config?.creation?.model||config.production?.model||config.plan?.model||null,
   effort:requestedEffort,
   artifact:artifactId,
   skillIds,
   renderTarget:input.config?.creation?.renderTarget??input.template?.renderTarget??(input.config?.creation?null:preset?.renderTarget??null),
  };
  config.preset=presetId;
  if(legacyExplicitConfig)config.legacyStageOverrides=true;
  const configStages=Array.from(new Set([...flow,...creativeStages.filter(stage=>config[stage])]));
  const clearBuiltinSkill=Boolean(preset?.builtin)&&!input.skillIds&&!Array.isArray(input.skills)&&!input.config?.creation?.skillIds;
  for(const stage of configStages){
   config[stage]=config[stage]===undefined?{}:{...config[stage]};
   if(clearBuiltinSkill)delete config[stage].skill;
   else if(config[stage].skill===undefined){if(skillIds[0])config[stage].skill=skillIds[0];else delete config[stage].skill}
   config[stage].artifact||=config.creation.artifact;
   if(!config[stage].agent)config[stage].agent=config.creation.agent;
   if(!config[stage].model&&config.creation.model)config[stage].model=config.creation.model;
   if(config[stage].effort===undefined&&config.creation.effort)config[stage].effort=config.creation.effort;
  }
  // Template/render target and reference are now independent of preset.
  const styleReferences=(input.references||[]).map((reference:any)=>{
   const relativePath=relativeAssetPath(reference);
   assert(typeof reference.name==='string'&&path.basename(reference.name)===reference.name&&typeof reference.path==='string','参考图片格式错误');
   assert(/\.(png|jpe?g|webp|gif|svg)$/i.test(reference.name),'参考图片只支持图片文件');
   assert(projectMaterialRoots({workspace:input.workspace},ctx.uploadsRoot).some(root=>realpathSync(reference.path).startsWith(realpathSync(root)+path.sep))&&statSync(reference.path).isFile(),'参考图片必须通过工作台上传');
   return {name:reference.name,relativePath,path:reference.path,origin:'style_reference',addedAt:new Date().toISOString(),...(reference.sha256?{sha256:String(reference.sha256)}:{})};
  });
  let template:any=null;
  if(input.template?.styleLibrary&&input.template?.style){
   // 整片风格库（如 Lemo-Opuscar）：预设声明 styleLibrary 后在创建页提供；
   // Table-VideoSOP 系与内置素材创作声明，Talkcraft / Shotcraft 用自己的风格体系。
   const style=input.template.style;
   // A style library is a user-selected reference. Any preset may use one; the
   // Skill decides how to apply it.
   assert(typeof style.styleId==='string'&&/^[a-z0-9-]+$/.test(style.styleId),'所选风格无效');
   template={
    styleLibrary:String(input.template.styleLibrary),
    style:{
     library:String(input.template.styleLibrary),libraryTitle:String(style.libraryTitle||''),styleId:style.styleId,
     name:String(style.name||'').slice(0,120),nameCn:String(style.nameCn||'').slice(0,120),category:String(style.category||'').slice(0,60),
     film:String(style.film||'').slice(0,120),filmCn:String(style.filmCn||'').slice(0,120),
     line:String(style.line||'').slice(0,600),lineCn:String(style.lineCn||'').slice(0,600),
     uses:Array.isArray(style.uses)?style.uses.map(String).slice(0,8):[],
     attribution:String(style.attribution||'').slice(0,300),
    },
   };
  }else if(input.template){
   const card=input.template.card,theme=input.template.theme;
   template={
    skill:String(input.template.skill||''),
    card:card?{id:String(card.id||''),name:String(card.name||''),category:String(card.category||''),description:String(card.description||'').slice(0,1500),source:String(card.source||'').slice(0,300)}:null,
    theme:theme?{id:String(theme.id||''),name:String(theme.name||''),colors:Object.fromEntries(Object.entries(theme.colors||{}).filter(([,value])=>typeof value==='string'&&/^#[0-9a-fA-F]{3,8}$/.test(value)))}:null,
   };
   const creationSkill=config.creation?.skillIds?.[0]||config.production?.skill||'';
   if(template.skill&&creationSkill!==template.skill)template.skillNotice='所选模板来自 Skill「'+template.skill+'」，当前制作'+(creationSkill?' Skill 为「'+creationSkill+'」':'方式为平台内置流程')+'，由制作流程自行决定如何使用';
   if(!template.card&&!template.theme&&!template.skillNotice)template=null;
  }
  if(config.creation.renderTarget){assert(['nmt','native','comp','timeline'].includes(config.creation.renderTarget),'未知渲染目标');template={...(template||{}),renderTarget:config.creation.renderTarget}}
  const id=randomUUID();
  const external=externalWorkspace?{folder:String(input.workspace.folder||path.basename(String(input.workspace.path))),path:String(input.workspace.path),external:true,updatedAt:new Date().toISOString()}:null;
  if(external){
   registerRuntimeRoot(external.path,platformRuntimeDir(id,ctx.root));
   // Claim the user's folder for this project immediately so a second project
   // cannot select the same directory before the first one starts.
   try{
    mkdirSync(path.join(external.path,'.studio'),{recursive:true});
    writeFileSync(path.join(external.path,'.studio','workspace.json'),JSON.stringify({projectId:id,external:true,createdAt:new Date().toISOString()},null,2));
   }catch{}
  }
  return ctx.store.save({
   id,title:input.title,brief:input.brief,
   aspect,preset:presetId,flow,...(recipeMarker?{recipe:recipeMarker}:{}),
   // The Skill's creative mode (e.g. Shotcraft: template / free / guided). The
   // platform maps its review gates onto the chosen mode; unsupported modes are
   // rejected instead of being silently downgraded.
   creationMode:input.creationMode?String(input.creationMode):null,
   creationModeNotice:input.creationModeNotice?String(input.creationModeNotice):null,
   referenceBreakdown:referenceBreakdown?{...referenceBreakdown,copiedAt:new Date().toISOString()}:null,
   referenceSource,
   creativeReferences:{caseIds:[...new Set<string>((Array.isArray(input.creativeReferences?.caseIds)?input.creativeReferences.caseIds:[]).filter((v:any)=>typeof v==='string'&&v.length<=120))].slice(0,20),preferences:[...new Set<string>((Array.isArray(input.creativeReferences?.preferences)?input.creativeReferences.preferences:[]).filter((v:any)=>typeof v==='string').map((v:string)=>v.trim().slice(0,300)).filter(Boolean))].slice(0,20)},
   template,
   assets:(input.assets||[]).map(asset=>({...asset,origin:'user_initial'})),
   styleReferences,
   sourceFolder:input.sourceFolder||null,workspaceFolder:workspaceFolder||null,
   // The user's own folder is the workspace: records the project's produced
   // files share with the material instead of a per-project folder under
   // projects/. Runtime state stays in data/runtime/<projectId>.
   ...(external?{workspace:external,runtimeDir:platformRuntimeDir(id,ctx.root)}:{}),
   config,
   script:null,scriptUpdatedAt:null,
   status:'CREATED',revisions:{},approvals:[],feedback:[],assetNeeds:[],checkpoints:{},
   createdAt:new Date().toISOString(),
  });
}

export function enqueue(ctx:any, project,stage,extra:any={}){
  assert(!ctx.store.jobs(project.id).some((job:any)=>['queued','running'].includes(job.status)),'已有任务正在执行');
  const expectedPlanHash=['keyframes','storyboard','production','export','review-repair','editor-apply','audio-review'].includes(stage)?project.revisions?.plan?.hash:null;
  const expectedWorkHash=['export','editor-apply','audio-review'].includes(stage)?project.revisions?.production?.hash:null;
  const job=ctx.store.job({id:randomUUID(),project:project.id,stage,...(expectedPlanHash?{expectedPlanHash}:{}),...(expectedWorkHash?{expectedWorkHash}:{}),...extra,status:'queued',createdAt:new Date().toISOString()});
  if(!['review-repair','preview-refresh','workbench-preview','editor-apply'].includes(stage))project.status=statusForStage[stage]||project.status;
  project.error=null;
  ctx.store.save(project);
  return job;
}

export function updateCreationSettings(ctx:any,id:string,input:any={}){
 return ctx.store.transaction(()=>{
  const project=ctx.store.get(id);
  assert(!ctx.store.jobs(id).some((job:any)=>['queued','running'].includes(job.status)),'已有任务正在执行，请等待完成后再修改执行设置');
  const creation={...(project.config?.creation||{})};
  if('agent' in input){
   const agent=typeof input.agent==='string'?input.agent.trim():'';
   assert(agent&&ctx.agents?.[agent],'未知执行器：'+(agent||'（空）'));
   if(agent!==effectiveCreationConfig(project).agent&&!('model' in input))creation.model=null;
   creation.agent=agent;
  }
  if('effort' in input)creation.effort=normalizeAgentEffort(input.effort);
  if('model' in input){
   const model=typeof input.model==='string'?input.model.trim().slice(0,200):'';
   creation.model=model||null;
  }
  project.config={...(project.config||{}),creation};
  ctx.store.save(project);
  return {creation:effectiveCreationConfig(project)};
 });
}

export function start(ctx:any, id){
  return ctx.store.transaction(()=>{
   const project=ctx.store.get(id);
   assert(project.status==='CREATED','项目已经开始');
   // Material creation only needs a deterministic asset manifest before the
   // built-in plan job. Let that job refresh it in the same workspace instead
   // of queueing a visible-but-empty analysis hop first.
   return ctx.enqueue(project,'plan');
  });
}

export function approve(ctx:any, id,stage,expectedHash,options:any={}){
  return ctx.store.transaction(()=>{
   const project=ctx.store.get(id);
   const flow=flowFor(project);
   if(stage==='production'&&isScriptFirstProject(project))assertProductionGate(project,'production');
   const previewOnlyDelivery=stage==='production'&&(project.revisions?.production?.exportable===false||project.revisions?.production?.artifactManifest?.htmlOnly===true);
   assert(flow.includes(stage),'该阶段不在当前制作流程中：'+stage);
   const revision=project.revisions[stage];
   assert(revision&&revision.hash===expectedHash,'产物版本已变化，请刷新后重新审核');
   if(stage==='keyframes'&&isScriptFirstProject(project))assertKeyframesUnchanged(revision);
   const checkpointId=checkpointIdFor(stage);
   const checkpoint=currentCheckpoint(ctx.store,project,checkpointId);
   if(checkpoint)project.checkpoints[checkpointId]=checkpoint;
   assert(checkpoint,'当前没有可审批的检查点：'+checkpointId);
   if(checkpoint.status==='approved'&&checkpoint.approvedHash===expectedHash&&project.approvals.some((entry:any)=>entry.stage===stage&&entry.hash===expectedHash))return project;
   assert(checkpoint.status==='pending','当前检查点不在待审核状态：'+checkpoint.title);
   const jobs=ctx.store.jobs(id);
   assert(!jobs.some((job:any)=>['queued','running'].includes(job.status)),'已有任务正在执行，不能批准未完成版本');
   assert(!jobs.some((job:any)=>job.status==='waiting'&&job.id!==(checkpoint.interactionId?ctx.store.getInteraction(checkpoint.interactionId)?.taskId:null)),'存在尚未回答的独立确认，不能批准当前版本');
   if(stage==='plan'&&revision.hashInput?.plan)assert(hash(revision.hashInput)===revision.hash,'方案审批哈希异常，必须重新审核');
   const live=revision.livePreview||revision.draft?.livePreview;
   const currentLive=jobs.find((job:any)=>job.id===revision.jobId)?.livePreview;
   const stale=live?.stale===true||currentLive?.stale===true;
   if((stage==='production'||stage==='storyboard')&&!previewOnlyDelivery)assert(revision.reviewVerified!==false,'本次作品尚无经过核验的完整审核预览，请刷新预览后再批准');
   if(previewOnlyDelivery){
    assert(project.deliveryMode==='preview'||options?.confirmPreviewOnly===true,'当前作品尚无可验证的导出能力；修正为可渲染工程/现成视频，或明确确认仅交付网页演示');
    assert(!stale&&live?.snapshotJobId===revision.jobId&&previewMatchesManifest(live,revision.artifactManifest)&&(!currentLive||(currentLive.snapshotJobId===revision.jobId&&previewMatchesManifest(currentLive,revision.artifactManifest)&&currentLive.contentHash===live.contentHash&&currentLive.snapshotDigest===live.snapshotDigest)),'网页演示尚无经过核验的同源预览，请完成预览后再批准');
    assert(revision.hashVersion===2&&revision.hashInput?.sourceDigest===sourceDigestOf(revision.artifactManifest)&&revision.sourceDigest===revision.hashInput.sourceDigest&&revision.hashInput.previewDigest===previewDigestOf(live)&&revision.previewDigest===revision.hashInput.previewDigest&&revision.hash===revisionHashV2(revision.hashInput),'网页演示源指纹或审核播放器与待批准版本不一致');
   }else if((stage==='storyboard'||stage==='production')&&stale){
    const video=revision.quality?.currentReviewVideo;
    assert(video?.verified===true&&video.jobId===revision.jobId&&video.path===path.posix.join('previews',revision.jobId+'.mp4')&&previewDigestOf(video)===revision.hashInput?.previewDigest&&revision.previewDigest===revision.hashInput?.previewDigest,'当前展示的是上一有效预览，新作品尚无已核验的审核视频，请重新核验后再批准');
   }
   // A plan with unresolved material needs (unrecorded voiceover, missing
   // music, unavailable assets…) may still be approved, but never silently:
   // the user has to acknowledge the gaps explicitly (approvedHash keeps the
   // decision bound to this exact plan).
   if(stage==='plan'){
    const failedScenes=revision.draft?.failedScenes||[];
    if(failedScenes.length&&options?.confirmRenderIssues!==true){
     throw new Error(`初稿有 ${failedScenes.length} 个镜头未成功渲染（${failedScenes.slice(0,5).join('、')}）；请修正或确认已知悉后再批准方案`);
    }
    const needs=Array.isArray(project.assetNeeds)&&project.assetNeeds.length?project.assetNeeds:(revision.plan?.assets?.needs||[]);
    const openNeeds=(needs||[]).filter((need:any)=>!['existing','supplied'].includes(need?.status));
    if(openNeeds.length&&options?.confirmOpenNeeds!==true){
     throw new Error(`方案还有 ${openNeeds.length} 项未满足的素材需求（${openNeeds.slice(0,3).map((need:any)=>`${need.id}: ${String(need.description||'').slice(0,30)}`).join('；')}）；请确认已知悉这些缺口后再批准方案`);
    }
   }
   project.approvals.push({stage,hash:revision.hash,checkpointId,at:new Date().toISOString()});
   checkpoint.status='approved';checkpoint.approvedHash=revision.hash;checkpoint.approvedAt=new Date().toISOString();
   // An Agent interaction that asked to approve this exact revision is closed
   // by the same user action; it is never auto-approved on its own.
   let resume:any={};
   if(checkpoint.interactionId){
    const linked=ctx.store.getInteraction(checkpoint.interactionId);
    const waitingJob=linked&&jobs.find((entry:any)=>entry.id===linked.taskId);
    assert(checkpoint.expectedHash===revision.hash&&linked?.status==='pending'&&linked.expectedHash===revision.hash&&linked.checkpointId===checkpointId&&waitingJob?.status==='waiting','关联确认已失效，请刷新版本重新审核');
    linked.status='answered';linked.answer='approve';linked.updatedAt=new Date().toISOString();ctx.store.interaction(linked);
    ctx.store.message({id:randomUUID(),projectId:id,taskId:waitingJob.id,interactionId:linked.interactionId,role:'user',text:'批准当前版本',createdAt:linked.updatedAt});
    waitingJob.status='completed';ctx.store.job(waitingJob);
    resume={resumeFromJobId:waitingJob.id,sessionId:waitingJob.sessionId,interactionAnswer:{interactionId:linked.interactionId,answer:'approve',question:linked.question,type:'approval',expectedHash:revision.hash}};
   }
   if(stage==='plan'){
    const openNeedIds=((project.assetNeeds||revision.plan?.assets?.needs||[]).filter((need:any)=>!['existing','supplied'].includes(need?.status))).map((need:any)=>need.id);
    if(openNeedIds.length)checkpoint.approvedWithOpenNeeds=openNeedIds;
   }
   if(previewOnlyDelivery){
    project.deliveryMode='preview';delete project.outputJob;
    setState(project,'COMPLETED',x=>ctx.store.save(x));
    return project;
   }
   const next=stage==='production'?'export':nextStage(flow,stage);
   if(['keyframes','storyboard','production','export'].includes(String(next)))ctx.enqueue(project,next,resume);
   return project;
  });
}

export function revise(ctx:any, id,stage,feedback,details:any={}){
  return ctx.store.transaction(()=>{
   const project=ctx.store.get(id);
   const flow=flowFor(project);
   assert(creativeStages.includes(stage)&&flow.includes(stage)&&['PLAN_REVIEW','PRODUCTION','DELIVERY_REVIEW','COMPLETED','FAILED','WAITING_INPUT'].includes(project.status),'当前不可返修');
   const sceneId=details.sceneId||null,visualNotes=String(details.visualNotes||'').trim();
   const assets=details.assets||[];
   assert(Array.isArray(assets),'新增素材格式错误');
   assert((typeof feedback==='string'&&feedback.trim())||visualNotes||assets.length,'请填写修改意见或添加素材');
   if(sceneId)assert((project.revisions[stage]?.artifact?.scenes||project.revisions[stage]?.plan?.scenes||[]).some((scene:any)=>scene.id===sceneId),'所选镜头不存在');
   if(project.status==='WAITING_INPUT'){const checkpoint=currentCheckpoint(ctx.store,project,checkpointIdFor(stage));const item=checkpoint?.interactionId?ctx.store.getInteraction(checkpoint.interactionId):null;const waiting=item&&ctx.store.jobs(id).find((j:any)=>j.id===item.taskId&&j.status==='waiting');assert(item?.status==='pending'&&waiting&&checkpoint.expectedHash===project.revisions[stage]?.hash,'必须先回答当前独立交互');item.status='answered';item.answer='reject';item.updatedAt=new Date().toISOString();ctx.store.interaction(item);waiting.status='completed';ctx.store.job(waiting);details.resume={sessionId:waiting.sessionId,resumeFromJobId:waiting.id,interactionAnswer:{interactionId:item.interactionId,answer:'reject',question:item.question,type:'approval',expectedHash:checkpoint.expectedHash}};}
   const known=new Set<string>((project.assets||[]).map(relativeAssetPath));
   // Material validation is kept separate from revision semantics so upload
   // rules can evolve without making the state machine larger.
   validateUploadedMaterials(assets,projectMaterialRoots(project,ctx.uploadsRoot),known);
   // Changing what must appear on screen or adding material changes the
   // storyboard, not just the final render: never let a production-stage
   // revision silently bypass a fresh storyboard approval.
   if(assets.length)stage='plan';
   else if(flow.includes('keyframes')&&(stage==='storyboard'||stage==='production')&&visualNotes)stage='keyframes';
   if(stage==='plan')delete project.materialStrategy;
   setState(project,'REVISION_REQUIRED',x=>ctx.store.save(x));
   delete project.outputJob;
   project.feedback.push({stage,text:feedback||'',sceneId,visualNotes,assets:assets.map(relativeAssetPath),at:new Date().toISOString()});
   project.assets.push(...assets.map(asset=>({...asset,origin:'user_revision',sceneId,addedAt:new Date().toISOString()})));
   if(assets.length)project.assetsDirty=true;
   if(stage!=='production')project.assetsDirty=true;
   ctx.invalidate(project,stage);
   const downstreamToDrop=flow.slice(flow.indexOf(stage as any)+1);
   for(const downstream of downstreamToDrop)if(project.revisions[downstream]){project.revisionHistory||=[];project.revisionHistory.push({stage:downstream,revision:project.revisions[downstream]});delete project.revisions[downstream]}
   // Production is one whole-film job. A revision that names one scene is a
   // targeted repair of only that scene; a continuous comp film cannot be
   // re-rendered per scene, so it is always revised as a whole.
   const singleScene=stage==='production'?Boolean(sceneId)&&project.revisions.production?.artifact?.renderEngine!=='comp':(stage==='keyframes'||stage==='storyboard')&&Boolean(sceneId);
   return ctx.enqueue(project,stage,{intent:'revision',...(details.resume||{}),...(stage==='plan'?(sceneId?{sceneId}:{}):stage==='production'?(singleScene?{sceneId,repairOnly:true}:{}):singleScene?{targetSceneId:sceneId}:{})});
  });
}

export function supplyNeed(ctx:any, id:string, input:any){
 // Accepts either one need ({needId,text,urls,note}) or a batch ({items:[...]}).
 // A batch is applied atomically and replans once so editing several needs does
 // not start one replan per edit.
 const raw=Array.isArray(input?.items)&&input.items.length?input.items:[input];
 const project=ctx.store.get(id);
 assert(!ctx.store.jobs(id).some((job:any)=>['queued','running','waiting'].includes(job.status)),'已有任务正在执行，请等待完成后再补充内容');
 project.assetSupplies=Array.isArray(project.assetSupplies)?project.assetSupplies:[];
 const details:string[]=[];
 for(const item of raw){
  const needId=String(item?.needId||'').trim();
  assert(needId,'缺少素材需求 ID');
  const baseNeeds=Array.isArray(project.assetNeeds)&&project.assetNeeds.length?project.assetNeeds:(project.revisions?.plan?.plan?.assets?.needs||[]);
  const need=baseNeeds.find((entry:any)=>entry.id===needId);
  assert(need,'素材需求不存在：'+needId);
  const rawUrls=Array.isArray(item.urls)?item.urls:String(item.urls??'').split(/\s+/);
  const urls=rawUrls.map((value:any)=>String(value||'').trim()).filter(Boolean);
  assert(rawUrls.every((value:any)=>typeof value==='string'||typeof value==='undefined'||value===null),'补充链接格式错误');
  for(const url of urls)assert(isAllowedDownloadUrl(url),'补充链接必须是公开 http/https 地址：'+url);
  const text=String(item.text??'').trim();
  const note=String(item.note??'').trim();
  const existingRecord=project.assetSupplies.find((entry:any)=>entry.needId===needId);
  let updated:any;
  if(!text&&!urls.length&&!note){
   const restored=existingRecord?.previousStatus||'to_retrieve';
   updated={...need,status:restored};delete updated.supplied;
   project.assetSupplies=project.assetSupplies.filter((entry:any)=>entry.needId!==needId);
   details.push(`${needId}（清空）`);
  }else{
   const previousStatus=existingRecord?.previousStatus&&existingRecord.previousStatus!=='supplied'?existingRecord.previousStatus:need.status==='supplied'?'to_retrieve':need.status;
   const supply:any={...(text?{text}:{}),...(urls.length?{urls}:{}),...(note?{note}:{}),at:new Date().toISOString()};
   updated={...need,status:'supplied',supplied:supply};
   const record={id:'supply-'+needId,needId,needDescription:need.description,scenes:need.scenes||[],text,urls,note,previousStatus,at:supply.at};
   project.assetSupplies=[...project.assetSupplies.filter((entry:any)=>entry.needId!==needId),record];
   const detail=text||note||(urls.length?urls.join('、'):'');
   details.push(`${needId}${detail?`（${detail.slice(0,80)}）`:''}`);
  }
  project.assetNeeds=(project.assetNeeds||[]).map((entry:any)=>entry.id===needId?updated:entry);
  if(!project.assetNeeds.some((entry:any)=>entry.id===needId))project.assetNeeds=[...project.assetNeeds,updated];
  if(project.revisions?.plan?.plan?.assets?.needs){
   project.revisions.plan.plan.assets.needs=project.revisions.plan.plan.assets.needs.map((entry:any)=>entry.id===needId?updated:entry);
  }
 }
 ctx.store.save(project);
 let replanned=false;
 if(project.revisions?.plan&&details.length){
  replan(ctx,id,`素材需求 ${details.join('、')} 已由用户补充内容：请重新核对方案并在分镜/制作中沿用用户提供的内容`);
  replanned=true;
 }
 const saved=ctx.store.get(id);
 return {needs:saved.assetNeeds||[],supplies:saved.assetSupplies||[],replanned};
}

export function replan(ctx:any, id,feedback){
  return ctx.store.transaction(()=>{
   const project=ctx.store.get(id);
   assert(['CREATED','FAILED','COMPLETED','PLAN_REVIEW','PRODUCTION','DELIVERY_REVIEW','REVISION_REQUIRED'].includes(project.status),'当前不可重新规划');
   assert(typeof feedback==='string'&&feedback.trim(),'请填写重新规划的要求');
   project.feedback.push({stage:'plan',text:feedback,sceneId:null,visualNotes:'',assets:[],replan:true,at:new Date().toISOString()});
   delete project.materialStrategy;
   delete project.outputJob;
   ctx.invalidate(project,'plan');
   for(const downstream of flowFor(project).slice(1))if(project.revisions[downstream]){project.revisionHistory||=[];project.revisionHistory.push({stage:downstream,revision:project.revisions[downstream]});delete project.revisions[downstream]}
   project.status='PLANNING';project.error=null;ctx.store.save(project);
   return ctx.enqueue(project,'plan');
  });
}

export function invalidate(_ctx:any, project:any,stage:string){
 const order=['plan','keyframes','storyboard','delivery'];
 const id=checkpointIdFor(stage);
 invalidateApprovals(project,id,order);
 delete project.outputJob;
}

export function retry(ctx:any,id){
 return ctx.store.transaction(()=>{
  const project=ctx.store.get(id);assert(project.status==='FAILED'||ctx.store.jobs(id).at(-1)?.status==='cancelled','只有失败或已取消任务可以重试');
  const failed=ctx.store.jobs(id).filter((job:any)=>['failed','cancelled'].includes(job.status)).at(-1);
  const compError=String(failed?.error||'');
  const renderOnly=Boolean(failed&&['production','storyboard'].includes(failed.stage)&&(
   compError.includes('comp 渲染失败')?isCompRenderInterruption(compError):failed.renderRetryable
  ));
  const extra={
   ...(failed?.sceneId?{sceneId:failed.sceneId,repairOnly:failed.repairOnly}:failed?.targetSceneId?{targetSceneId:failed.targetSceneId}:{}),
   ...(failed?.clarifyDone?{clarifyDone:true}:{}),
   ...Object.fromEntries(['intent','noteId','reviewStage','reviewAgent','feedbackItem','scriptParagraph','interactionAnswer','previousStatus'].filter(key=>failed?.[key]!==undefined).map(key=>[key,failed[key]])),
   ...(!renderOnly&&(failed?.resumeSessionId||failed?.sessionId)?{sessionId:failed.resumeSessionId||failed.sessionId}:{}),
   ...(renderOnly?{resumeRenderFromJobId:failed.id}:{})
  };
  return ctx.enqueue(project,failed?.stage||project.failedStage,{...extra,...(failed?{resumeFromJobId:failed.id,resumeError:failed.error,retryOfFailed:true}:{})});
 });
}

export function postMessage(ctx:any,id:string,text:string){return ctx.store.transaction(()=>{
 const project=ctx.store.get(id);assert(typeof text==='string'&&text.trim(),'消息不能为空');
 const value=ctx.store.message({id:randomUUID(),projectId:id,taskId:ctx.current?.project===id?ctx.current.id:null,role:'user',text:text.trim(),status:'queued',createdAt:new Date().toISOString()});
 if(!ctx.store.jobs(id).some((job:any)=>['queued','running'].includes(job.status)))ctx.enqueue(project,'conversation',{previousStatus:project.status,...(isScriptFirstProject(project)&&project.checkpoints?.keyframes?.status==='pending'&&!project.revisions?.production?{reviewStage:'keyframes'}:{})});
 return value;
})}

export function postScriptParagraph(ctx:any, id:string,{index,paragraphId,sceneId,instruction}:{index:number;paragraphId?:string;sceneId?:string;instruction:string}){
  return ctx.store.transaction(()=>{
   const project=ctx.store.get(id);
   const script=ctx.scriptFor(project);
   assert(script&&Array.isArray(script.paragraphs)&&script.paragraphs.length,'还没有可修改的创作脚本');
   const idx=Number(index);
   assert(Number.isInteger(idx)&&idx>=0&&idx<script.paragraphs.length,'要修改的段落不存在');
   const paragraph:any=script.paragraphs[idx];
   if(paragraphId&&paragraph.id&&paragraph.id!==paragraphId)throw new Error('段落内容已变化，请刷新后重试');
   if(sceneId&&paragraph.sceneId&&paragraph.sceneId!==sceneId)throw new Error('段落关联镜头已变化，请刷新后重试');
   const text=String(instruction||'').trim();
   assert(text,'请输入这一段要如何修改');
   const targetParagraph={index:idx,id:paragraph.id||null,sceneId:paragraph.sceneId||null,label:`段落 ${idx+1}${paragraph.sceneId?`（${paragraph.sceneId}）`:''}`};
   const scriptParagraph={index:idx,paragraphId:paragraph.id||null,sceneId:paragraph.sceneId||null,instruction:text,label:targetParagraph.label};
   const value=ctx.store.message({id:randomUUID(),projectId:id,taskId:ctx.current?.project===id?ctx.current.id:null,role:'user',text,targetParagraph,status:'queued',createdAt:new Date().toISOString()}) as any;
   const stored=ctx.store.messages(id).find((entry:any)=>entry.id===value.id);
   if(stored&&targetParagraph)Object.assign(stored,{targetParagraph,scriptParagraph});
   if(stored)ctx.store.updateMessage(stored);
   if(!ctx.store.jobs(id).some((job:any)=>['queued','running'].includes(job.status)))ctx.enqueue(project,'conversation',{previousStatus:project.status,scriptParagraph,sceneId:paragraph.sceneId||null});
   return stored||value;
  });
}

export function answerInteraction(ctx:any, id,interactionId,version,answer){
  return ctx.store.transaction(()=>{
   const project=ctx.store.get(id),item=ctx.store.getInteraction(interactionId);
   assert(item&&item.projectId===id,'交互请求不存在');
   assert(item.status==='pending'&&item.version===version,'问题已回答或版本已变化，请刷新页面');
   assert(!item.checkpointId,'该问题对应当前版本的平台审批；请使用平台审批按钮');
   const job=ctx.store.jobs(id).find((entry:any)=>entry.id===item.taskId);
   assert(job?.status==='waiting'&&project.status==='WAITING_INPUT','对应任务已失效，请刷新页面');
   const questions=Array.isArray(item.questions)&&item.questions.length?item.questions:null;
   const canonicalOptionValue=(options:any[],value:any)=>{
    if(typeof value!=='string')return value;
    const match=(options||[]).find((option:any)=>option.value===value||option.label===value);
    return match?match.value:value;
   };
   let normalizedAnswer:any=answer;
   if(questions){
    if(answer&&typeof answer==='object'&&!Array.isArray(answer)){
     const given:any={};
     for(const q of questions){
      const id=q.id||q.question;
      if(!(id in answer)||answer[id]===undefined||answer[id]===null)continue;
      let value=answer[id];
      if(q.kind==='choice'||q.kind==='multi'){
       const list=Array.isArray(value)?value:[value];
       const mapped=list.map(v=>canonicalOptionValue(q.options,v)).filter(v=>v!=='');
       value=q.kind==='multi'?mapped:(mapped[0]??'');
      }else if(Array.isArray(value))value=value.join('、');
      if(value!==''&&value!==undefined)given[id]=typeof value==='string'?value.trim():value;
     }
     normalizedAnswer=Object.keys(given).length>0?given:'由你决定';
    }else{
     const text=Array.isArray(answer)?answer.join('；'):String(answer??'').trim();
     assert(text,'回答不能为空');
     normalizedAnswer=text;
    }
   }else{
    const values=Array.isArray(answer)?answer:[answer];
    const text=values.map(v=>String(v??'').trim()).filter(Boolean);
    assert(text.length>0,'回答不能为空');
    if(item.type==='approval')assert(text.length===1&&['approve','reject'].includes(text[0]),'审核回答必须为 approve 或 reject');
    normalizedAnswer=Array.isArray(answer)?text:(item.type==='choice'&&!item.multiple?text[0]:text.length>1?text:text[0]);
   }
   item.status='answered';item.answer=normalizedAnswer;item.updatedAt=new Date().toISOString();ctx.store.interaction(item);
   const answerLabels=interactionAnswerLabels(item,normalizedAnswer),answerText=answerLabels.length?answerLabels.join('；'):String(normalizedAnswer||'');
   ctx.store.message({id:randomUUID(),projectId:id,taskId:job.id,interactionId,role:'user',text:answerText,createdAt:item.updatedAt});
   if(item.platform==='material-strategy'){
    const values=Array.isArray(answer)?answer:[answer];
    const mode=values[0];project.materialStrategy={mode,label:item.options?.find((option:any)=>option.value===mode)?.label||mode,answer:mode,interactionId,at:item.updatedAt};
   }
   job.status='completed';ctx.store.job(job);project.status=job.previousStatus||project.status;ctx.store.save(project);
   return ctx.enqueue(project,job.stage,{...Object.fromEntries(['noteId','reviewStage','reviewAgent','intent','feedbackItem','scriptParagraph','targetInstruction'].filter(key=>job[key]!==undefined).map(key=>[key,job[key]])),sceneId:job.sceneId,targetSceneId:job.targetSceneId,repairOnly:job.repairOnly,clarifyDone:job.clarifyDone,previousStatus:job.previousStatus,resumeFromJobId:job.id,interactionAnswer:{interactionId,answer:normalizedAnswer,question:item.question,type:item.type,options:item.options||[],questions:item.questions||null,answerLabels,answerText},sessionId:job.sessionId});
  });
}

export function saveEditor(ctx:any, id:string,editor:any,token:string,project:any){
  return ctx.store.transaction(()=>{
   const current=ctx.store.get(id);
   assert(current.status==='DELIVERY_REVIEW','只有成片审核阶段可以保存编辑器修改');
   assert(!ctx.store.jobs(id).some((job:any)=>['queued','running'].includes(job.status)),'已有任务正在执行');
   editor.verify(id,token,project);
   const prior=current.revisions.production;assert(prior,'成片尚未生成');
   if(editor.session.sourceHash)assert(editor.session.sourceHash===prior.hash,'编辑期间主平台版本已变化，请重新打开编辑器');
   assert(project.width===prior.artifact.width&&project.height===prior.artifact.height&&project.fps===prior.artifact.fps,'Workbench 画幅或帧率与已审核工程不一致');
   current.editorDraft={editorId:editor.id,project,snapshotHash:hash(project),sourceHash:prior.hash,at:new Date().toISOString()};
   ctx.invalidate(current,'production');
   ctx.store.save(current);
   return editor.applyMode==='agent-override'?ctx.enqueue(current,'editor-apply',{previousStatus:current.status}):ctx.enqueue(current,'editor-preview');
  });
}

export function cancel(ctx:any, id:string){
  const job=ctx.current;
  if(job?.project===id){job.cancelRequested=true;job.cancelRequestedAt=new Date().toISOString();job.resumeCheckpoint={stage:job.stage,logTail:String(job.log||'').slice(-4000)};ctx.store.job(job);ctx.abort?.abort();}
  else ctx.store.transaction(()=>{
   for(const queued of ctx.store.jobs(id).filter((entry:any)=>['queued','waiting'].includes(entry.status))){queued.status='cancelled';ctx.store.job(queued);const project=ctx.store.get(id);project.status='FAILED';project.failedStage=queued.stage;project.error='用户取消';ctx.store.save(project);for(const item of ctx.store.interactions(id).filter((item:any)=>item.taskId===queued.id&&item.status==='pending'))ctx.store.interaction({...item,status:'invalidated',updatedAt:new Date().toISOString()})}
  });
}

export async function remove(ctx:any, id:string){
  const project=ctx.store.get(id);
  const editor=ctx.editorFor(project);
  if(editor?.close)await editor.close(id);
  ctx.liveWorkbenches?.delete(id);
  ctx.store.delete(id);
  // Runtime state lives outside the workspace; remove it with the project.
  const external=Boolean(project?.workspace?.external&&project.workspace.path);
  const directory=path.resolve(ctx.projectDirFor(project));
  if(external){
   // The user's folder is theirs: remove only the platform-owned subdirectories
   // this project produced, confirmed by the ownership marker written at start.
   const marker=path.join(directory,'.studio','workspace.json');
   const owner=JSON.parse(await readFile(marker,'utf8').catch(()=> 'null'));
   if(owner?.projectId===id){
    for(const name of ['previews','output','.studio','.studio-tmp','.studio-home','.studio-cache','.studio-render'])await rm(path.join(directory,name),{recursive:true,force:true});
    const publicDir=path.join(directory,'public');
    const assetsDir=path.join(publicDir,'assets');
    // The public/assets tree holds only links the platform created; user files
    // are never placed under public/. Remove the platform-owned public/ when
    // the project created it.
    const publicEntries=await readdir(publicDir,{withFileTypes:true}).catch(()=>null);
    if(publicEntries&&publicEntries.every((entry:any)=>entry.name==='assets'||entry.isSymbolicLink()))await rm(publicDir,{recursive:true,force:true});
   }
  }else{
   // Delete only the project's generated workspace under projects/<id>. The
   // user's uploaded/source folder under data/uploads is never removed.
   const root=path.resolve(ctx.root);
   assert(directory.startsWith(root+path.sep),'项目目录越界');
   await rm(directory,{recursive:true,force:true});
  }
  const runtime=path.resolve(project.runtimeDir||runtimeRoot(directory));
  if(external||project.runtimeDir)await rm(runtime,{recursive:true,force:true}).catch(()=>{});
  unregisterRuntimeRoot(directory);
  return {ok:true,id};
}

export async function addStyleReference(ctx:any, id:string,image:any){
  const project=ctx.store.get(id);
  assert(project.status==='PLAN_REVIEW','只有创作方案待审核阶段可以添加参考图；如已批准或开始制作，请重新规划');
  assert(project.checkpoints?.plan?.status==='pending','创作方案检查点不在待审核状态');
  assert(!ctx.store.jobs(id).some((job:any)=>['queued','running','waiting'].includes(job.status)),'已有任务正在执行');
  assert(image&&typeof image.name==='string'&&path.basename(image.name)===image.name&&typeof image.path==='string'&&typeof image.relativePath==='string','参考图片格式错误');
  assert(/\.(png|jpe?g|webp|gif)$/i.test(image.name),'参考图片只支持 png、jpg、webp、gif 图片文件');
  const relativePath=relativeAssetPath(image);
  assert(projectMaterialRoots(project,ctx.uploadsRoot).some(root=>realpathSync(image.path).startsWith(realpathSync(root)+path.sep))&&statSync(image.path).isFile(),'参考图片必须通过工作台上传');
  project.styleReferences||=[];
  if(!project.styleReferences.some((reference:any)=>reference.relativePath===relativePath))project.styleReferences.push({name:image.name,relativePath,path:image.path,origin:'style_reference',addedAt:new Date().toISOString()});
  const option=await referenceStyleFromImage({name:image.name,relativePath,path:image.path});
  project.customStyles||=[];
  const index=project.customStyles.findIndex((item:any)=>item.id===option.id);
  if(index>=0)project.customStyles[index]=option;else project.customStyles.push(option);
  ctx.store.save(project);
  await ctx.syncWorkspace(ctx.projectDirFor(project),project,()=>{});
  return project;
}
