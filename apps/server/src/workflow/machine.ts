import {randomUUID} from 'node:crypto';
import {mkdir,cp,writeFile,readFile,rm,lstat,readlink,symlink,rename} from 'node:fs/promises';
import path from 'node:path';
import {existsSync,realpathSync,statSync,readdirSync,readFileSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {fileHash,safeFile} from '../artifacts/collector.ts';
import {run} from '../agents/process.ts';
import {relativeAssetPath} from '../../../../packages/shared/src/assets.ts';
import {assert,hash,validateCreativePlan,validatePlan,validateScript,mergeLockedNarration,scriptNarrationChanged,verifySkillSources} from '../../../../packages/shared/src/contracts.ts';
import {hasRecordedNarration} from './script.ts';
import {observedReads} from '../agents/reads.ts';
import {assetCoverageWarnings,motionCoverage,planCoverageWarnings,sameOtherScenes,isApproved} from './guards.ts';
import {motionLibraryFor,resolveReviewMotionCard} from './motion-cards.ts';
import {setState,statusForStage} from './transitions.ts';
import {validateMediaPlan} from '../media/quality.ts';
import {buildTimelineProject} from '../artifacts/timeline.ts';
import {preparePlanStyleFrames,ensureStoryboardKeyframes} from '../artifacts/style-frames.ts';
import {watchQaImages} from '../artifacts/qa-images.ts';
import {projectDirectoryName} from '../artifacts/workspace.ts';
import {writeMotionRegistry} from '../artifacts/motion-registry.ts';
import {analyzeAssets,mergePlanInferences} from '../assets/analyzer.ts';
import {planCapabilities} from '../skills/capability-planner.ts';
import {assertPreset} from '../skills/presets.ts';
import {materialStrategyConfirmation} from './material-strategy.ts';
import {cleanupJobTempDirs} from './cleanup.ts';
import {auditWorkspace} from './hygiene.ts';
import {ensureNativePublicAssets} from './native-public.ts';
import {ingestFoundAssets} from './found-assets.ts';
import {absorbStageIntoLibrary,libraryIndexPath,refreshLibraryDerived,writeLibraryIndex} from '../library/cache.ts';
import {contextPath,ensureContextDir,runtimePath,ensureRuntimeDir,contextRel,SKILLS_PRODUCER_DIR} from './context.ts';
import {injectReferenceBreakdown,referenceBreakdownNote,hasReferenceBreakdown,validateReferenceShifts} from '../breakdown/reference.ts';
import {injectStyleContext,styleLibraryNote} from '../styles/library.ts';
import {referenceStyleFromImage} from '../artifacts/style-options.ts';
import {readManifestData,diffWorkbenchProject} from '../editors/workbench-manifest.ts';
import {approvalFor,invalidateApprovals,checkpointIdFor} from './domain.ts';
import {validateUploadedMaterials} from './materials.ts';
import {assertProductionGate} from './production.ts';
import {flowFor,nextStage,prevStage} from './flow.ts';
import {runVisualQa} from '../qa/visual.ts';
import {compactAgentText,compactAgentAsset,compactAgentManifest,compactMessages,qaHelperPath,assetFinderPath,pageCapturePath,sfxSourcePath,interactionAnswerLabels,normalizeInteractionQuestions,scopeScriptParagraph,presetNeedsMotion,customReport,_stylePromptMeta,reviewAgentLabels,reviewAgentLabel} from './agent-view.ts';
import {outputDiscipline,workspaceGovernance} from './prompts.ts';
import {runJob} from './job-runner.ts';

// Creative stage → public state and checkpoint. The platform only knows three
// user gates (plan, storyboard/first-shot, delivery). Every Skill-specific
// step (SHOTBOOK, pilot sample, DESIGN still…) is folded into the manifest's
// checkpoints, not hardcoded here.
const creativeStages=['plan','keyframes','storyboard','production'];

export class Workflow {
 store:any;root:string;uploadsRoot:string;providers:any;agents:any;skills:any;editors:any;renderer:any;prepareWorkspace:any;defaults:any;artifacts:any;library:any;liveWorkbenches:Map<string,any>;busy=false;current:any;abort:any;
 constructor({store,root,agents,skills,editors={},renderer,artifacts={},prepareWorkspace=async(cwd:string)=>{},defaults=null,uploadsRoot=path.resolve(root,'../data/uploads'),providers=null,library=null}){
  Object.assign(this,{store,root,uploadsRoot,agents,skills,editors,renderer,artifacts,prepareWorkspace,defaults,providers,library});
  this.liveWorkbenches=new Map();
  this.busy=false;
 }
 // Project artifacts and the shared Agent workdir live under projects/<id>
 // (as documented in AGENTS.md). The user's uploaded folder stays clean under
 // data/uploads/<sourceFolder>: only user files and confirmed/accepted material
 // are written there; plans, scripts, previews and Agent scratch files never
 // pollute the upload directory.
 projectDirFor(project:any){
  return path.join(this.root,projectDirectoryName(project));
 }
 // Older projects were stored under projects/<projectId>. Move that directory
 // once to projects/<user material folder> without deleting any of its contents.
 async migrateProjectDirectories(){
  for(const project of this.store.list()){
   const target=this.projectDirFor(project);
   const legacy=path.join(this.root,project.id);
   if(path.resolve(target)!==path.resolve(legacy)&&existsSync(legacy)&&!existsSync(target)){
    await mkdir(path.dirname(target),{recursive:true});
    await rename(legacy,target);
   }
   for(const revision of [...Object.values(project.revisions||{}),...(project.revisionHistory||[]).map((entry:any)=>entry?.revision)].filter(Boolean) as any[]){
    if(revision.cwd===legacy)revision.cwd=target;
   }
   project.workspace={folder:path.basename(target),path:target,updatedAt:new Date().toISOString()};
   this.store.save(project);
  }
 }
 // Expose the project's real assets under <workdir>/public/assets/... for the
 // Agent and Remotion. The workdir is a separate project workspace, so files are
 // copied once per stage (not per job snapshot) from the uploaded folder and
 // from confirmed/found materials that the platform placed there.
 async prepareAgentAssets(project:any,cwd:string){
  const assetsDir=path.join(cwd,'public','assets');
  await mkdir(assetsDir,{recursive:true});
  for(const asset of project?.assets||[]){
   if(!asset?.path)continue;
   const relative=relativeAssetPath(asset);
   const target=path.join(assetsDir,...relative.split('/'));
   const source=path.resolve(asset.path);
   if(path.resolve(target)===source)continue;
   await rm(target,{recursive:true,force:true});
   await mkdir(path.dirname(target),{recursive:true});
   await cp(source,target);
  }
  for(const reference of project?.styleReferences||[]){
   if(!reference?.path)continue;
   const target=path.join(assetsDir,...reference.relativePath.split('/'));
   const source=path.resolve(reference.path);
   if(path.resolve(target)===source)continue;
   await rm(target,{recursive:true,force:true});
   await mkdir(path.dirname(target),{recursive:true});
   await cp(source,target);
  }
 }
 create(input){
  assert(typeof input.title==='string'&&input.title.trim(),'请填写项目名称');
  assert(typeof input.brief==='string'&&input.brief.trim(),'请填写制作要求');
  let workspaceFolder='';
  if(input.sourceFolder){
   const folder=relativeAssetPath({relativePath:input.sourceFolder});assert(!folder.includes('/'),'上传目录名必须是单个文件夹');
   for(const asset of input.assets||[]){
    const relative=relativeAssetPath(asset);
    assert(relative.includes('/'),'项目素材必须位于所选上传目录内：'+relative);
    const sourceFolder=String(asset.sourceFolder||relative.split('/')[0]||'');
    assert(sourceFolder&&!sourceFolder.startsWith('.'),'项目素材必须来自所选上传目录：'+relative);
   }
   const dirName=projectDirectoryName({sourceFolder:folder});
   const used=new Set(this.store.list().map((item:any)=>projectDirectoryName(item)));
   workspaceFolder=dirName;
   for(let version=2;used.has(workspaceFolder)||existsSync(path.join(this.root,workspaceFolder));version++)workspaceFolder=`${dirName}-${version}`;
  }
  // An explicit per-stage config is the plugin path (tests, custom Skills).
  // The UI always sends a preset, which is what enables the capability gate.
  const presetId=input.preset||input.config?.preset||this.defaults?.preset||(input.config?'custom':null);
  assert(presetId,'缺少制作预设');
  const preset=presetId==='custom'?null:assertPreset(presetId);
  // 「拆片复刻」项目必须绑定一次已完成的拆片：快照在创建时冻结并存进项目，
  // 后续拆片记录被删除或修订也不会偷偷改变已批准的参考。
  const referenceBreakdown=input.referenceBreakdown&&typeof input.referenceBreakdown==='object'?input.referenceBreakdown:null;
  if(referenceBreakdown&&!hasReferenceBreakdown(referenceBreakdown))throw new Error('拆片参考快照无效：缺少镜头表');
  if(preset?.requiresReference&&!referenceBreakdown)throw new Error('当前制作预设需要先选择一次已完成的拆片作为复刻参考');
  const mode=input.mode||this.defaults?.mode||'voice';
  const aspect=input.aspect||this.defaults?.aspect||'16:9';
  const config=input.config||this.defaults||{};
  config.plan||=config.storyboard||this.defaults?.storyboard||{};
  config.keyframes||=config.storyboard||this.defaults?.storyboard||{};
  config.storyboard||=this.defaults?.storyboard||{};
  config.production||=this.defaults?.production||this.defaults?.storyboard||{};
  config.preset=presetId;
  for(const stage of creativeStages){
   config[stage]=config[stage]||{};
   if(!config[stage].skill&&preset)config[stage].skill=preset.skillId;
   config[stage].artifact||=this.defaults?.[stage]?.artifact||this.defaults?.storyboard?.artifact;
   if(!config[stage].agent)config[stage].agent=this.defaults?.[stage]?.agent||this.defaults?.storyboard?.agent;
   assert(this.agents[config[stage]?.agent]&&this.skills[config[stage]?.skill]&&this.artifacts[config[stage]?.artifact],'未知执行器、Skill 或产物适配器');
  }
  // The create form may send one model for the whole project (or leave it
  // empty to use the CLI default). Copy it into every stage unless the stage
  // already has its own model override.
  const sharedModel=typeof config.model==='string'?config.model.trim():'';
  if(sharedModel)for(const stage of creativeStages)if(!config[stage].model)config[stage].model=sharedModel;
  const styleReferences=(input.references||[]).map((reference:any)=>{
   const relativePath=relativeAssetPath(reference);
   assert(typeof reference.name==='string'&&path.basename(reference.name)===reference.name&&typeof reference.path==='string','参考图片格式错误');
   assert(/\.(png|jpe?g|webp|gif|svg)$/i.test(reference.name),'参考图片只支持图片文件');
   assert(realpathSync(reference.path).startsWith(realpathSync(this.uploadsRoot)+path.sep)&&statSync(reference.path).isFile(),'参考图片必须通过工作台上传');
   return {name:reference.name,relativePath,path:reference.path,origin:'style_reference',addedAt:new Date().toISOString()};
  });
  let template:any=null;
  if(input.template?.styleLibrary&&input.template?.style){
   // 整片风格库（如 Lemo-Opuscar）：只有预设显式声明 styleLibrary 时才允许，
   // 目前是 Table-VideoSOP 系；Talkcraft / Shotcraft 用自己的风格体系，不允许外挂。
   const style=input.template.style;
   const allowedLibrary=preset?.styleLibrary;
   if(allowedLibrary)assert(input.template.styleLibrary===allowedLibrary,`当前制作预设「${preset.title}」只支持风格库 ${allowedLibrary}`);
   else if(preset?.skillId)throw new Error(`当前制作预设「${preset.title}」不使用外部整片风格库`);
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
   assert(template.skill===config.production.skill,'所选模板与项目制作 Skill 不一致');
   if(!template.card&&!template.theme)template=null;
  }
  return this.store.save({
   id:randomUUID(),title:input.title,brief:input.brief,
   mode,aspect,preset:presetId,
   // The Skill's creative mode (e.g. Shotcraft: template / free / guided). The
   // platform maps its review gates onto the chosen mode; unsupported modes are
   // rejected instead of being silently downgraded.
   creationMode:input.creationMode?String(input.creationMode):null,
   referenceBreakdown:referenceBreakdown?{...referenceBreakdown,copiedAt:new Date().toISOString()}:null,
   template,
   assets:(input.assets||[]).map(asset=>({...asset,origin:'user_initial'})),
   styleReferences,
   sourceFolder:input.sourceFolder||null,workspaceFolder:workspaceFolder||null,config,
   script:null,scriptUpdatedAt:null,
   status:'CREATED',revisions:{},approvals:[],feedback:[],assetNeeds:[],checkpoints:{},
   createdAt:new Date().toISOString(),
  });
 }
 enqueue(project,stage,extra:any={}){
  assert(!this.store.jobs(project.id).some((job:any)=>['queued','running'].includes(job.status)),'已有任务正在执行');
  const job=this.store.job({id:randomUUID(),project:project.id,stage,...extra,status:'queued',createdAt:new Date().toISOString()});
  if(!['review-repair','preview-refresh','workbench-preview','editor-apply'].includes(stage))project.status=statusForStage[stage]||project.status;
  project.error=null;
  this.store.save(project);
  return job;
 }
 start(id){
  return this.store.transaction(()=>{
   const project=this.store.get(id);
   assert(project.status==='CREATED','项目已经开始');
   return this.enqueue(project,'analysis');
  });
 }
 // Approval binds the artifact hash to the checkpoint the Skill declared. A
 // stale plan or a changed revision cannot piggyback on an old approval.
 approve(id,stage,expectedHash){
  return this.store.transaction(()=>{
   const project=this.store.get(id);
   const flow=flowFor(project);
   assert(flow.includes(stage),'该阶段不在当前制作流程中：'+stage);
   const revision=project.revisions[stage];
   assert(revision&&revision.hash===expectedHash,'产物版本已变化，请刷新后重新审核');
   if((stage==='production'||stage==='storyboard')&&revision.previewStale)assert(false,'单镜返修后的整片预览尚未重新合成，请先点击“重新合成整片预览”再审核');
   if(stage==='production'){
    const placeholderScenes=new Set<string>(revision.artifact?.placeholderScenes||[]);
    for(const scene of revision.artifact?.scenes||[])if(/待制作|占位|placeholder/i.test(scene.design||'')||/placeholder/i.test(scene.implementation?.componentId||''))placeholderScenes.add(scene.id);
    assert(!placeholderScenes.size,'以下镜头仍是占位内容，不能批准成片：'+[...placeholderScenes].join('、'));
   }
   const checkpointId=checkpointIdFor(stage);
   const checkpoint=project.checkpoints?.[checkpointId];
   assert(checkpoint,'当前没有可审批的检查点：'+checkpointId);
   if(checkpoint.status==='approved'&&checkpoint.approvedHash===expectedHash&&project.approvals.some((entry:any)=>entry.stage===stage&&entry.hash===expectedHash))return project;
   assert(checkpoint.status==='pending','当前检查点不在待审核状态：'+checkpoint.title);
   project.approvals.push({stage,hash:revision.hash,checkpointId,at:new Date().toISOString()});
   checkpoint.status='approved';checkpoint.approvedHash=revision.hash;checkpoint.approvedAt=new Date().toISOString();
   const next=stage==='production'?'export':nextStage(flow,stage);
   if(next==='keyframes'){
    const job=this.enqueue(project,'keyframes',{});
    const confirmation=materialStrategyConfirmation(project);
    if(confirmation)this.pauseForPlatformInteraction(project,job,confirmation);
   }
   else if(next==='storyboard')this.enqueue(project,'storyboard',{});
   else if(next==='production')this.enqueue(project,'production',{});
   else if(next==='export')this.enqueue(project,'export',{});
   return project;
  });
 }
 // Editing material or direction invalidates every downstream approval and the
 // plan itself when material changes. Approval is never granted on the user's
 // behalf here.
 revise(id,stage,feedback,details:any={}){
  return this.store.transaction(()=>{
   const project=this.store.get(id);
   const flow=flowFor(project);
   assert(creativeStages.includes(stage)&&flow.includes(stage)&&['PLAN_REVIEW','PRODUCTION','DELIVERY_REVIEW','COMPLETED','FAILED'].includes(project.status),'当前不可返修');
   const sceneId=details.sceneId||null,visualNotes=String(details.visualNotes||'').trim();
   const assets=details.assets||[];
   assert(Array.isArray(assets),'新增素材格式错误');
   assert((typeof feedback==='string'&&feedback.trim())||visualNotes||assets.length,'请填写修改意见或添加素材');
   // Changing what must appear on screen or adding material changes the
   // storyboard, not just the final render: never let a production-stage
   // revision silently bypass a fresh storyboard approval.
   if(flow.includes('keyframes')&&(stage==='storyboard'||stage==='production')&&(visualNotes||assets.length))stage='keyframes';
   if(sceneId)assert(stage!=='plan'&&project.revisions[stage]?.artifact?.scenes.some((scene:any)=>scene.id===sceneId),'所选镜头不存在');
   const known=new Set<string>((project.assets||[]).map(relativeAssetPath));
   // Material validation is kept separate from revision semantics so upload
   // rules can evolve without making the state machine larger.
   validateUploadedMaterials(assets,this.uploadsRoot,known);
   if(stage==='plan')delete project.materialStrategy;
   setState(project,'REVISION_REQUIRED',x=>this.store.save(x));
   delete project.outputJob;
   project.feedback.push({stage,text:feedback||'',sceneId,visualNotes,assets:assets.map(relativeAssetPath),at:new Date().toISOString()});
   project.assets.push(...assets.map(asset=>({...asset,origin:'user_revision',sceneId,addedAt:new Date().toISOString()})));
   if(assets.length)project.assetsDirty=true;
   if(stage!=='production')project.assetsDirty=true;
   if(flow.includes('keyframes'))invalidateApprovals(project,stage);else this.invalidate(project,stage);
   const downstreamToDrop=flow.slice(flow.indexOf(stage as any)+1);
   for(const downstream of downstreamToDrop)if(project.revisions[downstream]){project.revisionHistory||=[];project.revisionHistory.push({stage:downstream,revision:project.revisions[downstream]});delete project.revisions[downstream]}
   // Production is one whole-film job. A revision that names one scene is a
   // targeted repair of only that scene; a continuous comp film cannot be
   // re-rendered per scene, so it is always revised as a whole.
   const singleScene=stage==='production'?Boolean(sceneId)&&project.revisions.production?.artifact?.renderEngine!=='comp':(stage==='keyframes'||stage==='storyboard')&&Boolean(sceneId);
   return this.enqueue(project,stage,stage==='production'?(singleScene?{sceneId,repairOnly:true}:{}):singleScene?{targetSceneId:sceneId}:{});
  });
 }
 // "Re-plan" is a revision of the plan itself: it invalidates the plan approval
 // and all downstream work without touching uploaded material.
 replan(id,feedback){
  return this.store.transaction(()=>{
   const project=this.store.get(id);
   assert(['CREATED','FAILED','COMPLETED','PLAN_REVIEW','PRODUCTION','DELIVERY_REVIEW','REVISION_REQUIRED'].includes(project.status),'当前不可重新规划');
   assert(typeof feedback==='string'&&feedback.trim(),'请填写重新规划的要求');
   project.feedback.push({stage:'plan',text:feedback,sceneId:null,visualNotes:'',assets:[],replan:true,at:new Date().toISOString()});
   delete project.materialStrategy;
   delete project.outputJob;
   this.invalidate(project,'plan');
   for(const downstream of flowFor(project).slice(1))if(project.revisions[downstream]){project.revisionHistory||=[];project.revisionHistory.push({stage:downstream,revision:project.revisions[downstream]});delete project.revisions[downstream]}
   project.status='PLANNING';project.error=null;this.store.save(project);
   return this.enqueue(project,'plan');
  });
 }
 invalidate(project,stage){
  const flow=flowFor(project);
  const index=flow.indexOf(stage as any);
  if(index>=0){
   project.approvals=(project.approvals||[]).filter((entry:any)=>{const at=flow.indexOf(entry.stage);return at>=0&&at<index});
   const order=flow.slice(index).map(item=>checkpointIdFor(item));
   for(const id of order)if(project.checkpoints?.[id])project.checkpoints[id]={...project.checkpoints[id],status:'pending',approvedHash:undefined,invalidatedAt:new Date().toISOString()};
   return;
  }
  project.approvals=(project.approvals||[]).filter((entry:any)=>creativeStages.indexOf(entry.stage)<creativeStages.indexOf(stage));
  const order=stage==='plan'?['plan','keyframes','storyboard','delivery']:stage==='keyframes'?['keyframes','storyboard','delivery']:stage==='storyboard'?['storyboard','delivery']:['delivery'];
  for(const id of order)if(project.checkpoints?.[id])project.checkpoints[id]={...project.checkpoints[id],status:'pending',approvedHash:undefined,invalidatedAt:new Date().toISOString()};
 }
 retry(id){return this.store.transaction(()=>{const project=this.store.get(id);assert(project.status==='FAILED','只有失败任务可以重试');const failed=this.store.jobs(id).filter((job:any)=>job.status==='failed').at(-1);assert(this.store.jobs(id).filter((job:any)=>job.stage===project.failedStage&&job.resumeFromJobId).length<2,'同一阶段已达到重试上限');const extra={...(failed?.sceneId?{sceneId:failed.sceneId,repairOnly:failed.repairOnly}:failed?.targetSceneId?{targetSceneId:failed.targetSceneId}:{}),...(failed?.clarifyDone?{clarifyDone:true}:{})};return this.enqueue(project,project.failedStage,{...extra,...(failed?{resumeFromJobId:failed.id,resumeError:failed.error}:{})})})}
 postMessage(id,text){return this.store.transaction(()=>{const project=this.store.get(id);assert(typeof text==='string'&&text.trim(),'消息不能为空');const value=this.store.message({id:randomUUID(),projectId:id,taskId:this.current?.project===id?this.current.id:null,role:'user',text:text.trim(),status:'queued',createdAt:new Date().toISOString()});if(!this.store.jobs(id).some((job:any)=>['queued','running'].includes(job.status)))this.enqueue(project,'conversation',{previousStatus:project.status});return value})}
 postScriptParagraph(id:string,{index,paragraphId,sceneId,instruction}:{index:number;paragraphId?:string;sceneId?:string;instruction:string}){
  return this.store.transaction(()=>{
   const project=this.store.get(id);
   const script=this.scriptFor(project);
   assert(script&&Array.isArray(script.paragraphs)&&script.paragraphs.length,'还没有可修改的创作脚本');
   const idx=Number(index);
   assert(Number.isInteger(idx)&&idx>=0&&idx<script.paragraphs.length,'要修改的段落不存在');
   const paragraph:any=script.paragraphs[idx];
   if(paragraphId&&paragraph.id&&paragraph.id!==paragraphId)throw new Error('段落内容已变化，请刷新后重试');
   if(sceneId&&paragraph.sceneId&&paragraph.sceneId!==sceneId)throw new Error('段落关联镜头已变化，请刷新后重试');
   const text=String(instruction||'').trim();
   assert(text,'请输入这一段要如何修改');
   const targetParagraph={index:idx,id:paragraph.id||null,sceneId:paragraph.sceneId||null,label:`段落 ${idx+1}${paragraph.sceneId?`（${paragraph.sceneId}）`:''}`};
   const value=this.store.message({id:randomUUID(),projectId:id,taskId:this.current?.project===id?this.current.id:null,role:'user',text,targetParagraph,status:'queued',createdAt:new Date().toISOString()});
   if(!this.store.jobs(id).some((job:any)=>['queued','running'].includes(job.status)))this.enqueue(project,'conversation',{previousStatus:project.status});
   return value;
  });
 }
 answerInteraction(id,interactionId,version,answer){
  return this.store.transaction(()=>{
   const project=this.store.get(id),item=this.store.getInteraction(interactionId);
   assert(item&&item.projectId===id,'交互请求不存在');
   assert(item.status==='pending'&&item.version===version,'问题已回答或版本已变化，请刷新页面');
   const job=this.store.jobs(id).find((entry:any)=>entry.id===item.taskId);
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
   item.status='answered';item.answer=normalizedAnswer;item.updatedAt=new Date().toISOString();this.store.interaction(item);
   const answerLabels=interactionAnswerLabels(item,normalizedAnswer),answerText=answerLabels.length?answerLabels.join('；'):String(normalizedAnswer||'');
   this.store.message({id:randomUUID(),projectId:id,taskId:job.id,interactionId,role:'user',text:answerText,createdAt:item.updatedAt});
   if(item.platform==='material-strategy'){
    const values=Array.isArray(answer)?answer:[answer];
    const mode=values[0];project.materialStrategy={mode,label:item.options?.find((option:any)=>option.value===mode)?.label||mode,answer:mode,interactionId,at:item.updatedAt};
   }
   job.status='completed';this.store.job(job);project.status=job.previousStatus||project.status;this.store.save(project);
   return this.enqueue(project,job.stage,{sceneId:job.sceneId,targetSceneId:job.targetSceneId,repairOnly:job.repairOnly,clarifyDone:job.clarifyDone,previousStatus:job.previousStatus,resumeFromJobId:job.id,interactionAnswer:{interactionId,answer:normalizedAnswer,question:item.question,type:item.type,options:item.options||[],questions:item.questions||null,answerLabels,answerText},sessionId:job.sessionId});
  });
 }
 editorFor(project:any){return Object.values(this.editors).find((editor:any)=>editor.forSkills?.includes(project.config?.production?.skill)) as any}
 liveWorkbenchFor(id:string){return this.liveWorkbenches?.get(id)||null}
 // SKILL.md ⑤-2: the workbench link/dev-server must be opened once the
 // skeleton exists. Agent sandboxes may only write the task directory, so the
 // platform owns link-project.sh + dev server lifecycle and keeps it alive
 // while the agent keeps saving files (the Skill workbench auto-syncs tracks).
 async watchLiveWorkbench(project:any,cwd:string,onLog:(text:string)=>void){
  const editor=this.editorFor(project);
  if(!editor||typeof editor.open!=='function')return {close(){}};
  let stopped=false,attached=false,busy=false,lastError='';
  const attempt=async()=>{
   if(stopped||attached||busy)return;
   busy=true;
   try{
    if(typeof editor.workbenchReady==='function'&&!await editor.workbenchReady(cwd))return;
    const opened=await editor.open(project.id,cwd);
    attached=true;
    const url=`http://127.0.0.1:${editor.port||5199}/?tracks`;
    this.liveWorkbenches||=new Map();
    this.liveWorkbenches.clear();
    this.liveWorkbenches.set(project.id,{url,openUrl:opened?.url||url,editorId:editor.id,attachedAt:new Date().toISOString()});
    onLog(`\n[工作台] 已接入 Skill 原生多轨工作台：${url}\n`);
    if(typeof editor.openBrowser==='function'){
     const openedBrowser=await editor.openBrowser(url);
     if(openedBrowser)onLog('[工作台] 已在浏览器打开实时多轨看板（骨架/镜头/字幕/音效存盘后自动刷新）\n');
    }
   }catch(e:any){
    if(e.message!==lastError){lastError=e.message;onLog(`\n[工作台] 等待合成骨架与拆解契约就绪：${e.message}\n`)}
   }finally{busy=false}
  };
  void attempt();
  const timer=setInterval(()=>{void attempt()},1000);
  timer.unref?.();
  return {close(){stopped=true;clearInterval(timer)}};
 }
 saveEditor(id:string,editor:any,token:string,project:any){
  return this.store.transaction(()=>{
   const current=this.store.get(id);
   assert(current.status==='DELIVERY_REVIEW','只有成片审核阶段可以保存编辑器修改');
   assert(!this.store.jobs(id).some((job:any)=>['queued','running'].includes(job.status)),'已有任务正在执行');
   editor.verify(id,token,project);
   const prior=current.revisions.production;assert(prior,'成片尚未生成');
   if(editor.session.sourceHash)assert(editor.session.sourceHash===prior.hash,'编辑期间主平台版本已变化，请重新打开编辑器');
   assert(project.width===prior.artifact.width&&project.height===prior.artifact.height&&project.fps===prior.artifact.fps,'Workbench 画幅或帧率与已审核工程不一致');
   const snapshotHash=hash(project);
   // A workbench whose edits are accepted as a declared override file (no
   // in-workbench render API) hands the project to an Agent that applies the
   // diff to the Remotion source; the platform then re-renders and re-reviews.
   if(editor.applyMode==='agent-override'){
    current.editorDraft={editorId:editor.id,project,snapshotHash,sourceHash:prior.hash,at:new Date().toISOString()};
    current.approvals=current.approvals.filter((entry:any)=>entry.stage!=='production');
    if(current.checkpoints?.delivery)current.checkpoints.delivery={...current.checkpoints.delivery,status:'pending',approvedHash:undefined,invalidatedAt:new Date().toISOString()};
    delete current.outputJob;
    this.store.save(current);
    return this.enqueue(current,'editor-apply',{previousStatus:current.status});
   }
   current.editorDraft={editorId:editor.id,project,snapshotHash,sourceHash:prior.hash,at:new Date().toISOString()};
   current.approvals=current.approvals.filter((entry:any)=>entry.stage!=='production');
   if(current.checkpoints?.delivery)current.checkpoints.delivery={...current.checkpoints.delivery,status:'pending',approvedHash:undefined,invalidatedAt:new Date().toISOString()};
   delete current.outputJob;
   this.store.save(current);
   return this.enqueue(current,'editor-preview');
  });
 }
 cancel(id:string){
  const job=this.current;
  if(job?.project===id){job.cancelRequested=true;job.cancelRequestedAt=new Date().toISOString();job.resumeCheckpoint={stage:job.stage,logTail:String(job.log||'').slice(-4000)};this.store.job(job);this.abort?.abort();}
  else this.store.transaction(()=>{
   for(const queued of this.store.jobs(id).filter((entry:any)=>['queued','waiting'].includes(entry.status))){queued.status='cancelled';this.store.job(queued);const project=this.store.get(id);project.status='FAILED';project.failedStage=queued.stage;project.error='用户取消';this.store.save(project);for(const item of this.store.interactions(id).filter((item:any)=>item.taskId===queued.id&&item.status==='pending'))this.store.interaction({...item,status:'invalidated',updatedAt:new Date().toISOString()})}
  });
 }
 async remove(id:string){
  const project=this.store.get(id);
  const editor=this.editorFor(project);
  if(editor?.close)await editor.close(id);
  this.liveWorkbenches?.delete(id);
  this.store.delete(id);
  // Delete only the project's generated workspace under projects/<id>. The
  // user's uploaded/source folder under data/uploads is never removed.
  const directory=path.resolve(this.projectDirFor(project)),root=path.resolve(this.root);
  assert(directory.startsWith(root+path.sep),'项目目录越界');
  await rm(directory,{recursive:true,force:true});
  return {ok:true,id};
 }
 // —— 动态创作脚本 ——
 // The script is one live document shared by planning, dialogue and every
 // later stage. It is not a separate approval gate: pending plans bind the
 // latest script by hash, while approved plans keep their snapshot and later
 // stages receive the live script through project.script / creative-script.json.
 scriptFor(project:any){return project.script||project.revisions?.plan?.plan?.script||null}
 scriptState(project:any){const script=this.scriptFor(project);return {script,narrationLocked:hasRecordedNarration(project,script),updatedAt:project.scriptUpdatedAt||null}}
 async writePlanFiles(projectDir:string,cwd:string|null,plan:any){
  const text=JSON.stringify(plan,null,2);
  await writeFile(path.join(projectDir,'creative-plan.json'),text);
  if(cwd&&existsSync(cwd))await writeFile(path.join(cwd,'creative-plan.json'),text);
 }
 async persistScript(project:any,projectDir:string,script:any){
  project.script=script;project.scriptUpdatedAt=new Date().toISOString();
  await writeFile(path.join(projectDir,'creative-script.json'),JSON.stringify(script,null,2));
  const revision=project.revisions?.plan;
  // While the plan is still awaiting review, the approval hash must bind the
  // latest script. An already approved plan snapshot is never silently edited.
  if(revision&&project.checkpoints?.plan?.status!=='approved'){
   const plan={...revision.plan,script};
   project.revisions.plan={...revision,plan,hash:hash(plan)};
   await this.writePlanFiles(projectDir,revision.cwd||null,plan);
  }
 }
 async editScript(id:string,incoming:any){
  const project=this.store.get(id);
  assert(!this.store.jobs(id).some((job:any)=>['queued','running'].includes(job.status)),'已有任务正在执行，请等待完成后再修改脚本');
  const script=validateScript(JSON.parse(JSON.stringify(incoming??null)));
  const previous=this.scriptFor(project);
  if(previous&&hasRecordedNarration(project,previous)&&scriptNarrationChanged(previous,script)){
   throw new Error('已有录音的真实口播内容需保留：不能修改口播原文与时间范围，可调整画面文字、关键词、素材匹配与表达建议');
  }
  const projectDir=this.projectDirFor(project);await mkdir(projectDir,{recursive:true});
  await this.persistScript(project,projectDir,script);
  this.store.save(project);
  await this.syncWorkspace(projectDir,project,()=>{});
  return {...this.scriptState(project),project};
 }
 async ingestStageScript(project:any,cwd:string,projectDir:string,onLog=(text:string)=>{},options:any={}){
  const file=path.join(cwd,'creative-script.json');
  if(!existsSync(file))return false;
  let raw:any;
  try{raw=JSON.parse(await readFile(file,'utf8'))}
  catch(error:any){throw new Error('创作脚本 creative-script.json 不是有效 JSON：'+error.message)}
  assert(raw&&typeof raw==='object'&&!Array.isArray(raw),'创作脚本必须是对象');
  const previous=this.scriptFor(project);
  let candidate=raw,preserved=false;
  if(options.targetParagraph){
   candidate=scopeScriptParagraph(previous,raw,options.targetParagraph);
   onLog(`\n[创作脚本] 已按单段修改范围锁定其他段落：${options.targetParagraph.label||('段落 '+(Number(options.targetParagraph.index)+1))}\n`);
  }
  let next=candidate;
  if(previous&&hasRecordedNarration(project,previous)){
   const merged=mergeLockedNarration(previous,candidate);
   next=merged.script;preserved=merged.changed;
  }
  validateScript(next);
  if(hash(next)===hash(previous))return false;
  await this.persistScript(project,projectDir,next);
  this.store.save(project);
  if(preserved)onLog('\n[创作脚本] 已保留已有录音的真实口播原文与时间范围，仅采纳视觉表达等修订。\n');
  else onLog('\n[创作脚本] 已同步 Agent 更新后的创作脚本。\n');
  return true;
 }
 async syncWorkspace(projectDir:string,project:any,_onLog=(text:string)=>{}){
  const folder=path.basename(projectDir),updatedAt=new Date().toISOString();
  const relativePath=path.relative(path.dirname(this.root),projectDir).replace(/\\/g,'/');
  project.workspace={folder,path:projectDir,relativePath,updatedAt};
  this.store.save(project);
  return {folder,root:projectDir,relativePath,updatedAt};
 }
 // —— 审片台：圈注意见、交给本机 Codex 修复、单镜重渲与版本留存 ——
 initReview(project:any){
  project.review||={notes:[],versions:{},noteSeq:0};
  project.review.notes||=[];
  project.review.versions||={};
  project.review.currentVersions||={};
  project.review.baseScenes||={};
  return project.review;
 }
 sanitizeReviewShapes(input:any){
  const clamp01=(value:any)=>Math.max(0,Math.min(1,Number(value)));
  if(!Array.isArray(input))return [];
  return input.slice(0,200).flatMap((shape:any)=>{
   const type=shape?.type==='free'?'pen':String(shape?.type||'');
   if(!['ellipse','arrow','rect','pen'].includes(type))return [];
   const points=Array.isArray(shape?.points)?shape.points.slice(0,4000).map((point:any)=>({x:clamp01(point?.x),y:clamp01(point?.y)})).filter((point:any)=>Number.isFinite(point.x)&&Number.isFinite(point.y)):[];
   if(!points.length)return [];
   return [{type,points}];
  });
 }
 async createReviewNote(id:string,input:any={}){
  const project=this.store.get(id),review=this.initReview(project);
  const stage=input.stage||(project.revisions.production&&!project.revisions.storyboard?'production':project.revisions.production?'production':project.revisions.storyboard?'storyboard':'keyframes');
  const revision=project.revisions[stage];
  assert(revision?.artifact?.scenes,'当前阶段没有可审片产物');
  const sceneId=String(input.sceneId||'');
  const scene=revision.artifact.scenes.find((item:any)=>item.id===sceneId);
  assert(scene,'所选镜头不存在');
  const text=String(input.text||'').trim();
  const decodeReviewImage=(value:any,label:string)=>{
   if(typeof value!=='string'||!value)return null;
   const match=value.match(/^data:image\/(png|jpeg|jpg);base64,([A-Za-z0-9+/=]+)$/);
   assert(match,`${label}必须是 PNG 或 JPEG`);
   const buffer=Buffer.from(match[2],'base64');
   assert(buffer.length>0&&buffer.length<=20*1024*1024,`${label}为空或超过 20MB`);
   const magic=buffer.subarray(0,8).toString('hex');
   let ext='png';
   if(match[1]==='png'){assert(magic==='89504e470d0a1a0a',`PNG ${label}格式无效`)}
   else{assert(magic.startsWith('ffd8ff'),`JPEG ${label}格式无效`);ext='jpg'}
   return {buffer,ext};
  };
  const markedData=decodeReviewImage(input.markedImage,'审片标注图');
  const originalData=decodeReviewImage(input.frameImage??input.originalImage??input.rawImage,'审片原图');
  const resolvedCard=await resolveReviewMotionCard(project,this.skills,input.motionCard);
  const motionCard=resolvedCard?{skill:resolvedCard.skill,id:resolvedCard.id,name:resolvedCard.name,category:resolvedCard.category,description:resolvedCard.description,source:resolvedCard.source}:null;
  const requestedAssets=Array.isArray(input.assets)?input.assets:[];
  assert(requestedAssets.length<=30,'单条意见最多选择 30 个素材');
  const knownAssets=new Map((project.assets||[]).map((asset:any)=>[relativeAssetPath(asset),asset]));
  const noteAssets:any[]=[];
  const assetRoles=['visual','background','overlay','audio','reference'];
  for(const item of requestedAssets){
   const raw=typeof item==='string'?item:String(item?.relativePath||item?.path||'');
   if(!raw)continue;
   let relativePath:string;
   try{relativePath=relativeAssetPath({relativePath:raw})}catch{throw new Error('所选素材路径无效：'+raw)}
   assert(knownAssets.has(relativePath),'所选素材不存在于当前项目：'+relativePath);
   if(noteAssets.some(asset=>asset.relativePath===relativePath))continue;
   const source:any=knownAssets.get(relativePath);
   const manifestAsset=(project.assetManifest?.assets||[]).find((asset:any)=>relativeAssetPath(asset)===relativePath);
   const type=manifestAsset?.type||'';
   const defaultRole=type==='audio'?'audio':type==='image'||type==='video'?'visual':'reference';
   const role=item&&assetRoles.includes(item.role)?item.role:defaultRole;
   let startSeconds:number|null=null,endSeconds:number|null=null;
   if(typeof item==='object'&&item){
    if(item.startSeconds!==undefined&&item.startSeconds!==null&&item.startSeconds!==''){startSeconds=Number(item.startSeconds);assert(Number.isFinite(startSeconds)&&startSeconds>=0,'素材片段起始时间无效：'+relativePath)}
    if(item.endSeconds!==undefined&&item.endSeconds!==null&&item.endSeconds!==''){endSeconds=Number(item.endSeconds);assert(Number.isFinite(endSeconds)&&endSeconds>=0,'素材片段结束时间无效：'+relativePath)}
    if(startSeconds!==null&&endSeconds!==null)assert(endSeconds>startSeconds,'素材片段结束时间必须晚于起始时间：'+relativePath);
    const duration=Number(manifestAsset?.duration??source?.duration);
    if(Number.isFinite(duration)&&duration>0&&endSeconds!==null)assert(endSeconds<=duration+1,'素材片段超出素材时长：'+relativePath);
   }
   noteAssets.push({relativePath,name:source?.name||manifestAsset?.name||path.basename(relativePath),type,duration:manifestAsset?.duration??source?.duration??null,role,startSeconds,endSeconds});
  }
  const fallbackParts=[];
  if(motionCard)fallbackParts.push(`套用动效卡「${motionCard.name}」`);
  if(noteAssets.length)fallbackParts.push(`使用素材：${noteAssets.map(asset=>asset.name||asset.relativePath).join('、')}`);
  const noteText=text||fallbackParts.join('；');
  assert(noteText||markedData||originalData,'请填写审片意见、画圈注、选择动效卡或素材');
  const fps=revision.artifact.fps||30;
  const numericFrame=Number.isFinite(Number(input.frame))?Math.max(0,Math.round(Number(input.frame))):Number.isFinite(Number(input.timeSeconds))?Math.max(0,Math.round(Number(input.timeSeconds)*fps)):scene.startFrame;
  const timeSeconds=Number.isFinite(Number(input.timeSeconds))?Math.max(0,Number(input.timeSeconds)):numericFrame/fps;
  const noteId=`N${String((review.noteSeq||0)+1).padStart(3,'0')}`;
  review.noteSeq=(review.noteSeq||0)+1;
  let markedImage=null,originalImage=null;
  if(markedData){
   markedImage=`review/notes/${noteId}/marked.${markedData.ext}`;
   const file=path.join(this.projectDirFor(project),markedImage);
   await mkdir(path.dirname(file),{recursive:true});await writeFile(file,markedData.buffer);
  }
  if(originalData){
   originalImage=`review/notes/${noteId}/frame.${originalData.ext}`;
   const file=path.join(this.projectDirFor(project),originalImage);
   await mkdir(path.dirname(file),{recursive:true});await writeFile(file,originalData.buffer);
  }
  const now=new Date().toISOString();
  const shapes=this.sanitizeReviewShapes(input.shapes);
  const scope=input.scope==='global'?'global':'shot';
  const status=input.status==='再改'?'再改':'待处理';
  const requestedAssignee=String(input.assignee??input.agent??input.to??'manual');
  const assignee=['codex','claude'].includes(requestedAssignee)?requestedAssignee:'manual';
  const note={id:noteId,sceneId,stage,text:noteText,motionCard,assets:noteAssets,frame:numericFrame,timeSeconds,markedImage,originalImage,shapes,scope,status,assignee,owner:null,progressStage:null,stageAt:now,claimedAt:null,doneAt:null,eta:null,createdAt:now,updatedAt:now,versions:[],replies:[],log:[{at:now,stage:status==='再改'?'人工要求再改':'已创建审片意见',owner:'用户'}]};
  review.notes.push(note);
  this.store.save(project);
  return note;
 }
 dispatchReviewNote(id:string,noteId:string,agentId?:string){
  return this.store.transaction(()=>{
   const project=this.store.get(id),review=this.initReview(project);
   const note=review.notes.find((item:any)=>item.id===noteId);
   assert(note,'审片意见不存在');
   const config=project.config[note.stage]||project.config.production||project.config.storyboard||{};
   const requested=typeof agentId==='string'&&agentId.trim()?agentId.trim():(['codex','claude'].includes(note.assignee)?note.assignee:config.reviewAgent||'codex');
   const reviewAgentId=requested==='manual'?(config.reviewAgent||'codex'):requested;
   const agentLabel=reviewAgentLabel(reviewAgentId);
   assert(note.status!=='改中',`这条意见正在由 ${note.owner||agentLabel} 修改`);
   assert(!this.store.jobs(id).some((job:any)=>['queued','running'].includes(job.status)),`已有任务正在执行，请等待完成后再交给 ${agentLabel}`);
   const stage=note.stage,revision=project.revisions[stage];
   assert(revision?.artifact?.scenes?.some((item:any)=>item.id===note.sceneId),'对应镜头产物已变化，请刷新页面');
   const previousStatus=project.status;
   delete project.outputJob;
   if(revision.artifact?.renderEngine==='comp'){
    // A continuous comp film cannot be re-rendered per beat: the note becomes
    // a whole-film production revision that the platform renders again.
    const noteText=[String(note.text||'').trim(),note.timeSeconds!==undefined?`（约 ${Number(note.timeSeconds).toFixed(2)} 秒 / 节拍 ${note.sceneId}）`:''].filter(Boolean).join(' ');
    project.feedback.push({stage:'production',text:noteText||'按审片意见修改整片',sceneId:null,visualNotes:'',assets:[],at:new Date().toISOString()});
    this.invalidate(project,'production');
    if(['COMPLETED','DELIVERY_REVIEW','PRODUCTION','DELIVERING'].includes(project.status))project.status='REVISION_REQUIRED';
    const job=this.enqueue(project,'production',{noteId:note.id,previousStatus,repairOnly:false});
    const now=new Date().toISOString();
    note.status='改中';note.assignee=reviewAgentId;note.owner=agentLabel;note.updatedAt=now;note.jobId=job.id;
    note.progressStage='排队等待整片返修';note.stageAt=now;note.claimedAt=now;note.doneAt=null;note.eta=null;
    note.log.push({at:now,stage:`交给本机 ${agentLabel}，整片返修排队等待`,owner:agentLabel});
    this.store.save(project);
    return note;
   }
   if(stage==='storyboard'){
    if(project.revisions.production){project.revisionHistory||=[];project.revisionHistory.push({stage:'production',revision:project.revisions.production});delete project.revisions.production}
    this.invalidate(project,'storyboard');
   }else this.invalidate(project,stage);
   if(['COMPLETED','DELIVERY_REVIEW','PRODUCTION'].includes(project.status))project.status='REVISION_REQUIRED';
   const job=this.enqueue(project,'review-repair',{noteId:note.id,sceneId:note.sceneId,reviewStage:stage,previousStatus,reviewAgent:reviewAgentId});
   const now=new Date().toISOString();
   note.status='改中';note.assignee=reviewAgentId;note.owner=agentLabel;note.updatedAt=now;note.jobId=job.id;
   note.progressStage='排队等待';note.stageAt=now;note.claimedAt=now;note.doneAt=null;note.eta=null;
   note.log.push({at:now,stage:`交给本机 ${agentLabel}，排队等待`,owner:agentLabel});
   this.store.save(project);
   return note;
  });
 }
 respondReviewNote(id:string,noteId:string,action:string,text=''){
  return this.store.transaction(()=>{
   const project=this.store.get(id),review=this.initReview(project),note=review.notes.find((item:any)=>item.id===noteId);
   assert(note,'审片意见不存在');
   assert(!this.store.jobs(id).some((job:any)=>['queued','running'].includes(job.status)),'有任务正在执行，请等待完成后再处理意见');
   const now=new Date().toISOString();
   const reply=String(text||'').trim();
   if(reply)note.replies.push({from:'user',text:reply,at:now});
   if(action==='approve'){
    assert(['待看','待处理','再改'].includes(note.status),'当前意见状态不可通过');
    note.status='通过';note.owner=null;note.eta=null;note.progressStage='人工复核通过';note.stageAt=now;note.doneAt||=now;
    note.log.push({at:now,stage:'人工复核通过',owner:'用户'});
    for(const version of review.versions[note.sceneId]||[])if(note.versions.includes(version.id)&&version.status==='待看')version.status='通过';
   }else if(action==='reopen'){
    assert(note.status!=='改中','正在修改中');
    note.status='再改';note.progressStage='人工要求再改';note.stageAt=now;note.eta=null;note.doneAt=null;
    note.log.push({at:now,stage:'人工要求再改',owner:'用户'});
    review.shotStatus||={};review.shotStatus[note.sceneId]={status:'待改',at:now};
   }else throw new Error('未知审片意见操作');
   if(action==='approve'){
    const unresolved=review.notes.some((item:any)=>item.sceneId===note.sceneId&&item.status!=='通过');
    if(!unresolved){review.shotStatus||={};review.shotStatus[note.sceneId]={status:'通过',at:now}}
   }
   note.updatedAt=now;this.store.save(project);
   return note;
  });
 }
 setReviewShotStatus(id:string,sceneId:string,input:any={}){
  return this.store.transaction(()=>{
   const project=this.store.get(id),review=this.initReview(project);
   assert(!this.store.jobs(id).some((job:any)=>['queued','running'].includes(job.status)),'有任务正在执行，请等待完成后再处理镜头状态');
   const stage=input.stage||(project.revisions.production&&!project.revisions.storyboard?'production':project.revisions.production?'production':project.revisions.storyboard?'storyboard':'keyframes');
   const revision=project.revisions[stage];
   const scene=revision?.artifact?.scenes?.find((item:any)=>item.id===sceneId);
   assert(scene,'所选镜头不存在');
   const status=String(input.status||'');
   assert(['通过','再改'].includes(status),'镜头审核状态只能为 通过 或 再改');
   const now=new Date().toISOString();
   review.shotStatus||={};
   if(status==='通过'){
    for(const note of review.notes){
     if(note.sceneId!==sceneId||note.status==='改中')continue;
     note.status='通过';note.updatedAt=now;note.log.push({at:now,stage:'镜头审核通过',owner:'用户'});
    }
    for(const version of review.versions[sceneId]||[])if(version.status==='待看')version.status='通过';
    review.shotStatus[sceneId]={status:'通过',at:now};
   }else{
    const text=String(input.text||'').trim();
    if(text){
     const noteId=`N${String((review.noteSeq||0)+1).padStart(3,'0')}`;
     review.noteSeq=(review.noteSeq||0)+1;
     const fps=revision.artifact.fps||30;
     const frame=Number.isFinite(Number(input.frame))?Math.max(0,Math.round(Number(input.frame))):scene.startFrame;
     const timeSeconds=Number.isFinite(Number(input.timeSeconds))?Math.max(0,Number(input.timeSeconds)):frame/fps;
     review.notes.push({id:noteId,sceneId,stage,text,frame,timeSeconds,markedImage:null,originalImage:null,shapes:[],scope:'shot',status:'再改',assignee:['codex','claude'].includes(String(input.assignee||''))?String(input.assignee):'manual',owner:null,progressStage:'人工要求再改',stageAt:now,claimedAt:null,doneAt:null,eta:null,createdAt:now,updatedAt:now,versions:[],replies:[],log:[{at:now,stage:'人工要求再改',owner:'用户'}]});
    }else{
     for(const note of review.notes)if(note.sceneId===sceneId&&note.status==='待看')note.status='再改';
    }
    review.shotStatus[sceneId]={status:'待改',at:now};
   }
   this.store.save(project);
   return {shotStatus:review.shotStatus,notes:review.notes};
  });
 }
 refreshPreview(id:string,input:any={}){
  return this.store.transaction(()=>{
   const project=this.store.get(id);
   const stage=input.stage||(project.revisions.production?'production':project.revisions.storyboard?'storyboard':'');
   const revision=project.revisions[stage];
   assert(revision?.artifact,'当前没有可刷新整片预览的版本');
   assert(!this.store.jobs(id).some((job:any)=>['queued','running'].includes(job.status)),'已有任务正在执行，请等待完成后再刷新预览');
   return this.enqueue(project,'preview-refresh',{reviewStage:stage,previousStatus:project.status});
  });
 }
 rollbackReviewVersion(id:string,sceneId:string,versionId:string){
  return this.store.transaction(()=>{
   const project=this.store.get(id),review=this.initReview(project);
   assert(!this.store.jobs(id).some((job:any)=>['queued','running'].includes(job.status)),'已有任务正在执行，请等待完成后再回退版本');
   const stage=project.revisions.production?'production':project.revisions.storyboard?'storyboard':'';
   const revision=project.revisions[stage];
   assert(revision,'当前没有可回退的版本');
   const versions=review.versions?.[sceneId]||[];
   const version=versions.find((item:any)=>item.id===versionId);
   assert(version,'镜头版本不存在');
   assert(versions.filter((item:any)=>item.status!=='已回退').at(-1)?.id===versionId,'只能回退当前最新的镜头版本');
   assert(version.revisionJobId===revision.jobId,'当前工程已变化，只能回退当前最新版本对应的镜头版本');
   assert(Array.isArray(version.backups)&&version.backups.length,'该版本没有可用的源码备份，无法自动回退');
   const base=path.resolve(this.projectDirFor(project));
   for(const item of version.backups){
    const backupFile=path.resolve(base,item.backup),targetFile=path.resolve(base,item.target);
    assert(backupFile.startsWith(base+path.sep)&&targetFile.startsWith(base+path.sep),'回退备份路径越界');
    assert(existsSync(backupFile),'回退备份文件不存在：'+item.backup);
    mkdirSync(path.dirname(targetFile),{recursive:true});
    writeFileSync(targetFile,readFileSync(backupFile));
    rmSync(backupFile,{force:true});
   }
   const history=project.revisionHistory||[];
   let index=-1;
   for(let i=history.length-1;i>=0;i--)if(history[i].stage===stage&&history[i].revision?.jobId===version.previousJobId){index=i;break}
   assert(index>=0,'找不到返修前的整片版本');
   project.revisions[stage]=history[index].revision;
   history.splice(index,1);
   const now=new Date().toISOString();
   version.status='已回退';version.rolledBackAt=now;
   const note=review.notes.find((item:any)=>item.id===version.noteId);
   if(note){note.status='再改';note.updatedAt=now;note.log.push({at:now,stage:`已回退镜头版本 ${versionId} 到返修前`,owner:'用户'})}
   review.shotStatus||={};review.shotStatus[sceneId]={status:'待改',at:now};
   review.currentVersions||={};review.currentVersions[sceneId]='base';
   delete project.outputJob;
   this.invalidate(project,stage);
   if(stage==='storyboard'){this.openCheckpoint(project,'storyboard');setState(project,'PRODUCTION',x=>this.store.save(x))}
   else{this.openCheckpoint(project,'delivery');setState(project,'DELIVERY_REVIEW',x=>this.store.save(x))}
   this.store.save(project);
   return {versions,notes:review.notes,revision:project.revisions[stage]};
  });
 }
 // Snapshot text/code/data files that a targeted repair can change. Media and
 // generated render outputs are excluded; scene data and source files are
 // enough to reconstruct or switch a per-shot version later.
 reviewMutableFiles(cwd:string){
  const skip=new Set(['node_modules','.git','public','previews','output','workspace','player','.studio','.studio-render','review','.runtime','.studio-tmp','.studio-home']);
  const injected=new Set(['asset-manifest.json','agent-transcript.log','approved-plan.json','approved-storyboard.json','creative-plan.json','creative-script.json','plan.json','motion-registry.json','asset-finder.mjs','.asset-finder.json','found-assets.json','page-capture.mjs','sfx-source.py','manifest.json','render-manifest.json']);
  const exts=new Set(['.ts','.tsx','.js','.jsx','.cjs','.mjs','.json','.md','.css','.html','.txt']);
  const files=new Map<string,string>();
  const walk=(relative:string)=>{
   let entries:any[]=[];try{entries=readdirSync(path.join(cwd,relative),{withFileTypes:true})}catch{return}
   for(const entry of entries){
    if(skip.has(entry.name))continue;
    const child=relative?path.join(relative,entry.name):entry.name;
    if(entry.isDirectory()){walk(child);continue}
    if(!entry.isFile())continue;
    if(entry.name.includes('.bak-'))continue;
    if(!relative&&injected.has(entry.name))continue;
    if(!exts.has(path.extname(entry.name).toLowerCase()))continue;
    try{files.set(child.replace(/\\/g,'/'),readFileSync(path.join(cwd,child),'utf8'))}catch{}
   }
  };
  walk('');
  return files;
 }
 saveVersionChanges(projectDir:string,sceneId:string,versionId:string,pre:Map<string,string>,post:Map<string,string>){
  const safeScene=sceneId.replace(/[^a-zA-Z0-9._-]/g,'_');
  const changes:any[]=[];
  const paths=new Set([...pre.keys(),...post.keys()]);
  for(const relative of [...paths].sort()){
   const before=pre.get(relative),after=post.get(relative);
   if(before===after)continue;
   const beforeRelative=before!==undefined?`review/versions/${safeScene}/${versionId}/before/${relative}`:null;
   const afterRelative=after!==undefined?`review/versions/${safeScene}/${versionId}/after/${relative}`:null;
   if(beforeRelative){const file=path.join(projectDir,...beforeRelative.split('/'));mkdirSync(path.dirname(file),{recursive:true});writeFileSync(file,before as string)}
   if(afterRelative){const file=path.join(projectDir,...afterRelative.split('/'));mkdirSync(path.dirname(file),{recursive:true});writeFileSync(file,after as string)}
   changes.push({path:relative,before:beforeRelative,after:afterRelative});
  }
  return changes;
 }
 restoreSceneVersionFiles(projectDir:string,cwd:string,sceneId:string,targetId:string,versions:any[],skipPaths:Set<string>){
  const allChanges=versions.map((version:any,index:number)=>({index:index+1,changes:version.changes||[]})).filter(item=>item.changes.length);
  if(!allChanges.length)return false;
  const targetIndex=targetId==='base'?0:(versions.findIndex((version:any)=>version.id===targetId)+1);
  assert(targetIndex>=0,'镜头版本不存在');
  const paths=new Set<string>();
  for(const entry of allChanges)for(const change of entry.changes)paths.add(change.path);
  for(const relative of paths){
   if(skipPaths.has(relative))continue;
   const entries:any[]=[];
   for(const entry of allChanges)for(const change of entry.changes)if(change.path===relative)entries.push({index:entry.index,before:change.before,after:change.after});
   entries.sort((a,b)=>a.index-b.index);
   const last=entries.filter(item=>item.index<=targetIndex).at(-1);
   let snapshotRelative:string|null=null;
   if(last)snapshotRelative=last.after;
   else if(entries.length)snapshotRelative=entries[0].before;
   const target=path.resolve(cwd,relative);
   assert(target.startsWith(path.resolve(cwd)+path.sep),'版本快照路径越界：'+relative);
   if(snapshotRelative){
    const snapshotFile=path.join(projectDir,...snapshotRelative.split('/'));
    if(!existsSync(snapshotFile))throw new Error('镜头版本快照文件不存在：'+snapshotRelative);
    mkdirSync(path.dirname(target),{recursive:true});writeFileSync(target,readFileSync(snapshotFile));
   }else rmSync(target,{force:true});
  }
  return true;
 }
 // Per-shot version switching (NMT review-desk style): pick any recorded
 // version (or the original "base") as current at any time, and switch back and
 // forth without deleting older versions.
 async setReviewVersion(id:string,sceneId:string,versionId:string){
  const project=this.store.get(id),review=this.initReview(project);
  assert(!this.store.jobs(id).some((job:any)=>['queued','running'].includes(job.status)),'已有任务正在执行，请等待完成后再切换镜头版本');
  const stage=project.revisions.production?'production':project.revisions.storyboard?'storyboard':'';
  const revision=project.revisions[stage];
  assert(revision?.artifact?.scenes,'当前没有可切换的镜头版本');
  const versions=review.versions?.[sceneId]||[];
  const version=versionId==='base'?null:versions.find((item:any)=>item.id===versionId);
  assert(versionId==='base'||version,'镜头版本不存在');
  const base=review.baseScenes?.[sceneId];
  const targetScene=version?.sceneSnapshot||base?.scene;
  assert(targetScene,'该版本没有可用的镜头快照（旧版本需重新生成后才能切换）');
  const targetTimelineScene=version?version.timelineScene:(base?.timelineScene||null);
  const baseScenes:Record<string,any>|null=versionId==='base'&&review.baseScenes?review.baseScenes:null;
  const cwd=revision.cwd||this.projectDirFor(project),projectDir=this.projectDirFor(project);
  const storyboardFile=await this.storyboardFilePath(cwd);
  const storyboardRelative=path.relative(cwd,storyboardFile).replace(/\\/g,'/');
  const timelineRelative=existsSync(path.join(cwd,'timeline.json'))?'timeline.json':null;
  const skipPaths=new Set([storyboardRelative,...(timelineRelative?[timelineRelative]:[])].filter(Boolean));
  this.restoreSceneVersionFiles(projectDir,cwd,sceneId,versionId,versions,skipPaths);
  const nextArtifact=JSON.parse(JSON.stringify(revision.artifact));
  const globalScenes:Record<string,any>|null=version?.globalScenes||null;
  if(globalScenes){
   for(const [id,snapshot] of Object.entries(globalScenes)){
    const index=nextArtifact.scenes.findIndex((item:any)=>item.id===id);
    if(index>=0&&snapshot)nextArtifact.scenes[index]=JSON.parse(JSON.stringify(snapshot));
   }
  }else if(baseScenes){
   for(const [id,entry] of Object.entries(baseScenes)){
    const index=nextArtifact.scenes.findIndex((item:any)=>item.id===id);
    if(index>=0&&(entry as any)?.scene)nextArtifact.scenes[index]=JSON.parse(JSON.stringify((entry as any).scene));
   }
   const sceneIndex=nextArtifact.scenes.findIndex((item:any)=>item.id===sceneId);
   if(sceneIndex>=0)nextArtifact.scenes[sceneIndex]=JSON.parse(JSON.stringify(targetScene));
  }else{
   const sceneIndex=nextArtifact.scenes.findIndex((item:any)=>item.id===sceneId);
   assert(sceneIndex>=0,'镜头已不存在：'+sceneId);
   nextArtifact.scenes[sceneIndex]=JSON.parse(JSON.stringify(targetScene));
  }
  const globalTimelineScenes:Record<string,any>|null=version?.globalTimelineScenes||null;
  const baseTimelineScenes:Record<string,any>|null=baseScenes?Object.fromEntries(Object.entries(baseScenes).filter(([,entry]:any)=>entry?.timelineScene).map(([id,entry]:any)=>[id,entry.timelineScene])):null;
  if(nextArtifact.timeline?.scenes){
   const applyTimelineScene=(id:string,snapshot:any)=>{
    const index=nextArtifact.timeline.scenes.findIndex((item:any)=>item.id===id);
    if(index>=0)nextArtifact.timeline.scenes[index]=JSON.parse(JSON.stringify(snapshot));
   };
   if(globalTimelineScenes){for(const [id,snapshot] of Object.entries(globalTimelineScenes))if(snapshot)applyTimelineScene(id,snapshot);}
   else if(baseTimelineScenes){for(const [id,snapshot] of Object.entries(baseTimelineScenes))if(snapshot)applyTimelineScene(id,snapshot);}
   else if(targetTimelineScene)applyTimelineScene(sceneId,targetTimelineScene);
  }
  const {timeline:_timeline,renderEngine:_renderEngine,timelineWarnings:_timelineWarnings,placeholderScenes:_placeholderScenes,previewPath:_previewPath,source:_source,requireAudio:_requireAudio,reviewWarnings:_reviewWarnings,...storyboardPayload}=nextArtifact as any;
  await writeFile(storyboardFile,JSON.stringify(storyboardPayload,null,2));
  if(timelineRelative&&(targetTimelineScene||globalTimelineScenes||baseTimelineScenes)){
   const timelineFile=path.join(cwd,timelineRelative);
   const timelineJson=JSON.parse(await readFile(timelineFile,'utf8'));
   if(Array.isArray(timelineJson.scenes)){
    const upsert=(id:string,snapshot:any)=>{
     if(!snapshot)return;
     const at=timelineJson.scenes.findIndex((item:any)=>item.id===id);
     if(at>=0)timelineJson.scenes[at]=JSON.parse(JSON.stringify(snapshot));
     else timelineJson.scenes.push(JSON.parse(JSON.stringify(snapshot)));
    };
    if(globalTimelineScenes){for(const [id,snapshot] of Object.entries(globalTimelineScenes))upsert(id,snapshot);}
    else if(baseTimelineScenes){for(const [id,snapshot] of Object.entries(baseTimelineScenes))upsert(id,snapshot);}
    else if(targetTimelineScene)upsert(sceneId,targetTimelineScene);
    await writeFile(timelineFile,JSON.stringify(timelineJson,null,2));
   }
  }
  const config=project.config[stage]||project.config.production||project.config.storyboard;
  await ensureNativePublicAssets(cwd);
  const collector=this.artifacts[config.artifact];
  const manifest=await collector.collect(cwd,stage).catch((error:any)=>{throw new Error('切换版本后产物无法读取：'+error.message)});
  manifest.adapterId=config.artifact;
  const artifact=manifest.storyboard;
  if(!artifact.narrationAsset&&project.revisions.plan?.plan?.understanding?.narrationAsset)artifact.narrationAsset=project.revisions.plan.plan.understanding.narrationAsset;
  if(manifest.engine==='timeline'||revision.artifact.timeline){
   const timelineProject=await buildTimelineProject({cwd,storyboard:artifact,assetManifest:project.assetManifest}).catch((error:any)=>{throw new Error('切换版本后时间轴编译失败：'+error.message)});
   artifact.timeline=timelineProject.timeline;artifact.renderEngine='timeline';artifact.timelineWarnings=timelineProject.warnings;artifact.placeholderScenes=timelineProject.placeholderScenes;
  }else artifact.renderEngine='native';
  artifact.source=manifest.source;artifact.previewPath=manifest.preview;artifact.requireAudio=Boolean(artifact.narrationAsset);
  const skill=this.skills[config.skill];
  if(typeof skill?.validateOutput==='function')skill.validateOutput(artifact,stage);
  const newRevision={...revision,artifactManifest:manifest,artifact,hash:await this.fingerprint(cwd,artifact,manifest),previewStale:true,reviewRepair:{...(revision.reviewRepair||{}),sceneId,selectedVersionId:versionId,selectedAt:new Date().toISOString()}};
  project.revisions[stage]=newRevision;
  review.currentVersions[sceneId]=versionId;
  project.review=review;
  this.invalidate(project,stage);
  delete project.outputJob;
  if(stage==='storyboard'){this.openCheckpoint(project,'storyboard');setState(project,'PRODUCTION',x=>this.store.save(x))}
  else{this.openCheckpoint(project,'delivery');setState(project,'DELIVERY_REVIEW',x=>this.store.save(x))}
  await writeFile(path.join(projectDir,'.studio',stage==='storyboard'?'storyboard.json':'render-manifest.json'),JSON.stringify(newRevision,null,2));
  await this.syncWorkspace(projectDir,project,()=>{});
  this.store.save(project);
  return {currentVersions:review.currentVersions,versions,notes:review.notes,revision:newRevision};
 }
 syncWorkbench(id:string){
  return this.store.transaction(()=>{
   const project=this.store.get(id);
   assert(project.status==='DELIVERY_REVIEW','只有成片审核阶段可以同步原生工作台修改');
   assert(this.editorFor(project),'当前项目没有原生工作台');
   assert(project.revisions.production?.artifact,'成片尚未生成');
   assert(!this.store.jobs(id).some((job:any)=>['queued','running'].includes(job.status)),'已有任务正在执行，请等待完成后再同步工作台修改');
   return this.enqueue(project,'workbench-preview',{previousStatus:project.status});
  });
 }
 reviewCodeFiles(cwd:string,sceneId:string){
  const escaped=sceneId.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
  const re=new RegExp(`['"\`]${escaped}['"\`]|//\\s*${escaped}\\b|\\b${escaped}\\b`);
  const skip=new Set(['node_modules','.git','public','previews','output','workspace','player','.studio','.studio-render','review','.runtime']);
  const always=new Set(['storyboard.json','timeline.json','studio-artifacts.json']);
  const out:any[]=[];
  const walk=(relative:string)=>{
   let entries:any[]=[];try{entries=readdirSync(path.join(cwd,relative),{withFileTypes:true})}catch{return}
   for(const entry of entries){
    if(skip.has(entry.name))continue;
    const child=relative?path.join(relative,entry.name):entry.name;
    if(entry.isDirectory()){walk(child);if(out.length>=40)return;continue}
    if(!entry.isFile())continue;
    const ext=path.extname(entry.name).toLowerCase();
    if(!['.ts','.tsx','.js','.jsx','.cjs','.mjs','.json'].includes(ext))continue;
    if(entry.name.includes('.bak-'))continue;
    const full=path.join(cwd,child);
    let text='';try{text=readFileSync(full,'utf8')}catch{continue}
    if(always.has(entry.name)||re.test(text))out.push({path:child,absolute:full});
    if(out.length>=40)return;
   }
  };
  walk('');
  return out;
 }
 // NMT-style read-only pipeline derivation: per-shot review status plus whether
 // its current clip is newer than the source files that define that shot, and
 // whether the clip file is missing. Never mutates state or triggers renders.
 reviewPipeline(project:any){
  const review=this.initReview({...project,review:project.review?JSON.parse(JSON.stringify(project.review)):undefined});
  const stage=project.revisions?.production?'production':project.revisions?.storyboard?'storyboard':'';
  const revision=stage?project.revisions[stage]:null;
  const scenes=revision?.artifact?.scenes||[];
  const cwd=revision?.cwd||this.projectDirFor(project),projectDir=this.projectDirFor(project);
  const notes=review.notes||[];
  const statusOf=(sceneId:string)=>{
   const scoped=notes.filter((note:any)=>note.sceneId===sceneId);
   if(scoped.some((note:any)=>note.status==='改中'))return '改中';
   if(scoped.some((note:any)=>note.status==='待看'))return '待看';
   if(scoped.some((note:any)=>['待处理','再改','失败'].includes(note.status)))return '待改';
   if(scoped.length&&scoped.every((note:any)=>note.status==='通过'))return '通过';
   const explicit=project.review?.shotStatus?.[sceneId]?.status;
   return explicit==='通过'?'通过':explicit==='待改'?'待改':'none';
  };
  const shots=scenes.map((scene:any)=>{
   const allVersions=review.versions?.[scene.id]||[];
   const activeVersions=allVersions.filter((version:any)=>version.status!=='已回退');
   const current=review.currentVersions?.[scene.id]||activeVersions.at(-1)?.id||'base';
   const version=current!=='base'?allVersions.find((item:any)=>item.id===current)||null:null;
   const renderedAt=version?.createdAt||revision.createdAt||null;
   const clipFile=version?path.join(projectDir,...String(version.file||'').split('/')):path.join(projectDir,'previews',revision.jobId+'.mp4');
   let missing=false;
   try{const stat=statSync(clipFile);missing=!stat.isFile()||stat.size===0}catch{missing=true}
   const sources=this.reviewCodeFiles(cwd,scene.id).map((file:any)=>{
    try{const stat=statSync(file.absolute);return {file:file.path,mtimeMs:stat.mtimeMs}}
    catch{return null}
   }).filter(Boolean) as {file:string;mtimeMs:number}[];
   const renderedMs=renderedAt?Date.parse(renderedAt):NaN;
   const changedSources=Number.isFinite(renderedMs)?sources.filter(item=>item.mtimeMs>renderedMs+1000).map(item=>({file:item.file,mtime:new Date(item.mtimeMs).toISOString()})):[];
   return {
    id:scene.id,status:statusOf(scene.id),current,versions:activeVersions.length,
    renderedAt,
    sourceAt:sources.length?new Date(Math.max(...sources.map(item=>item.mtimeMs))).toISOString():null,
    stale:Boolean(changedSources.length),
    changedSources,
    missing,
    openNotes:notes.filter((note:any)=>note.sceneId===scene.id&&note.status!=='通过').length,
   };
  });
  const count=(fn:(shot:any)=>boolean)=>shots.filter(fn).length;
  const counts={
   total:shots.length,
   none:count(shot=>shot.status==='none'),
   待改:count(shot=>shot.status==='待改'),
   改中:count(shot=>shot.status==='改中'),
   待看:count(shot=>shot.status==='待看'),
   通过:count(shot=>shot.status==='通过'),
   stale:count(shot=>shot.stale),
   missing:count(shot=>shot.missing),
  };
  return {shots,counts,generatedAt:new Date().toISOString()};
 }
 // A workbench that exports its edit state instead of rendering (Shotcraft):
 // the saved timeline project is a declared override. An Agent applies only
 // those changes to the approved Remotion source, then the platform re-collects
 // the artifact, re-renders the preview and invalidates the delivery approval.
 async runWorkbenchApply(project:any,job:any,projectDir:string,onLog:(text:string)=>void){
  const draft=project.editorDraft,editor=this.editors[draft?.editorId];
  assert(draft&&editor&&hash(draft.project)===draft.snapshotHash,'工作台工程版本无效');
  const base=project.revisions.production;
  assert(base?.artifact,'成片版本不存在');
  assert(isApproved(project,'storyboard'),'分镜尚未批准');
  const config=project.config.production||project.config.storyboard;
  const agentId=config.agent||'codex',agent=this.agents[agentId];
  assert(agent,'未配置执行器，无法应用工作台修改');
  await agent.check();
  const skill=this.skills[config.skill];
  const cwd=projectDir;
  const override={...(base.workbenchOverrides||{}),at:new Date().toISOString(),sourceHash:draft.sourceHash,project:draft.project};
  // A compact, reviewable diff of what the user changed against the manifest
  // import, so the Agent knows exactly which clip/time/prop moved.
  const manifestData=await readManifestData(cwd).catch(()=>null);
  const changes=diffWorkbenchProject(manifestData,draft.project);
  await writeFile(path.join(projectDir,'wb-overrides.json'),JSON.stringify({project:draft.project,changes},null,2));
  await writeFile(contextPath(cwd,'workbench-changes.json'),JSON.stringify({summary:changes,project:draft.project},null,2));
  await writeFile(contextPath(cwd,'approved-storyboard.json'),JSON.stringify(project.revisions.storyboard?.artifact||project.revisions.keyframes?.artifact||base.artifact,null,2));
  if(project.revisions.plan)await writeFile(path.join(cwd,'creative-plan.json'),JSON.stringify(project.revisions.plan.plan,null,2));
  const agentLabel=reviewAgentLabel(agentId);
  onLog(`\n[工作台修改] 交给 ${agentLabel} 把动效工作台的修改应用到工程源码…\n`);
  const prompt=`你在把动效工作台里的手动修改应用回工程源码。工作目录 skills_producer/context/workbench-changes.json 是本轮修改的摘要（changes：用户相对成片清单改了哪些 clip 的时间/时长/属性/增删），同文件的 project 是工作台保存的完整时间线工程；skills_producer/context/approved-storyboard.json 是已批准的整片结构。
## 要求
1. 只按 workbench-changes.json 里的修改改动原生 Remotion 工程源码（组件 props 默认值/文案、Main 或镜头表里的时间与时长、顺序、增删的镜头/叠加层、主题配色、音效/BGM 的钉帧与音量等）。没有变化的镜头与内容保持原样；不要重新设计或调整镜头结构。
2. 如果修改涉及项目里由组件默认值或常量驱动的参数，改对应源码里的那个值（或传入的 props），不要只改 workbench.ts 清单。
3. 工作台里被删除/隐藏的 clip 要从成片里移除或设为不可见；新增的 clip 按工作台的卡片 id 与 props 用工程已有组件实现。
4. 保留 storyboard.json 的镜头 id、时间轴与已批准结构（时长变化时同步更新对应镜头的 durationFrames/startFrame）；输出仍是可渲染的整片工程与 studio-artifacts.json。
5. 禁止修改平台控制代码、数据库、审批记录；禁止写工作目录之外的文件；不要运行最终导出，平台会统一收集产物并渲染预览交给用户重新审核。
最后只回复一两句中文：改了什么（文件与数值），哪些修改做不到以及原因。`;
  const outcome=await agent.execute({id:job.id,stage:'production',brief:project.brief,model:config.model} as any,{cwd,prompt,onLog,signal:this.abort.signal,readDirs:[...(typeof skill?.readDirs==='function'?await skill.readDirs():[])]});
  if(this.abort.signal.aborted)throw new Error('用户取消');
  if(outcome?.interaction){this.pauseForInteraction(project,job,outcome.interaction,outcome.sessionId);return}
  if(outcome?.summary)this.store.message({id:randomUUID(),projectId:project.id,taskId:job.id,role:'agent',text:outcome.summary,createdAt:new Date().toISOString()});
  const collector=this.artifacts[config.artifact];
  await ensureNativePublicAssets(cwd);
  const artifactManifest=await collector.collect(cwd,'production').catch((error:any)=>{throw new Error('工作台修改应用后产物无法读取：'+error.message)});
  artifactManifest.adapterId=config.artifact;
  const artifact=artifactManifest.storyboard;
  if(!artifact.narrationAsset&&project.revisions.plan?.plan?.understanding?.narrationAsset)artifact.narrationAsset=project.revisions.plan.plan.understanding.narrationAsset;
  if(artifactManifest.engine==='timeline'){
   const timelineProject=await buildTimelineProject({cwd,storyboard:artifact,assetManifest:project.assetManifest}).catch((error:any)=>{throw new Error('工作台修改应用后时间轴编译失败：'+error.message)});
   artifact.timeline=timelineProject.timeline;artifact.renderEngine='timeline';artifact.timelineWarnings=timelineProject.warnings;artifact.placeholderScenes=timelineProject.placeholderScenes;
  }else artifact.renderEngine='native';
  if(typeof skill?.validateOutput==='function')skill.validateOutput(artifact,'production');
  artifact.source=artifactManifest.source;artifact.previewPath=artifactManifest.preview;artifact.requireAudio=Boolean(artifact.narrationAsset);
  await mkdir(path.join(cwd,'.studio-render'),{recursive:true});
  onLog('[工作台修改] 重新渲染整片预览…\n');
  await this.renderer.render(cwd,artifact,path.join(cwd,'.studio-render/preview.mp4'),'preview');
  if(this.abort.signal.aborted)throw new Error('用户取消');
  await cp(path.join(cwd,'.studio-render/preview.mp4'),path.join(projectDir,'previews',job.id+'.mp4'));
  const newRevision={...base,artifactManifest,artifactAdapterId:config.artifact,artifact,cwd,jobId:job.id,hash:await this.fingerprint(cwd,artifact,artifactManifest),createdAt:new Date().toISOString(),previewStale:false,workbenchSyncAt:new Date().toISOString(),workbenchOverrides:override,workbenchSummary:outcome?.summary||null};
  project.revisionHistory||=[];project.revisionHistory.push({stage:'production',revision:base});
  project.revisions.production=newRevision;
  await writeFile(path.join(projectDir,'.studio/render-manifest.json'),JSON.stringify(newRevision,null,2));
  this.invalidate(project,'production');
  delete project.outputJob;
  this.openCheckpoint(project,'delivery');
  setState(project,'DELIVERY_REVIEW',x=>this.store.save(x));
  await this.syncWorkspace(projectDir,project,onLog);
  job.status='completed';this.store.job(job);this.store.save(project);
 }
 async runReviewRepair(project:any,job:any,onLog:(text:string)=>void,projectDir:string){
  const review=this.initReview(project);
  const note=review.notes.find((item:any)=>item.id===job.noteId);
  assert(note,'审片意见不存在');
  const stage=job.reviewStage||note.stage;
  const revision=project.revisions[stage];
  assert(revision?.artifact?.scenes,'对应阶段产物已不存在');
  const priorArtifact=revision.artifact;
  const scene=priorArtifact.scenes.find((item:any)=>item.id===note.sceneId);
  assert(scene,'审片镜头不存在');
  const config=project.config[stage]||project.config.production||project.config.storyboard;
  // The repair uses a locally configured coding agent adapter (Codex or
  // Claude). The adapter is selected per note/job, not hardcoded.
  const reviewAgentId=job.reviewAgent||(['codex','claude'].includes(note.assignee)?note.assignee:'')||config.reviewAgent||'codex';
  const agentLabel=reviewAgentLabel(reviewAgentId);
  const agent=this.agents[reviewAgentId];
  assert(agent,reviewAgentId==='codex'?'未配置 Codex 执行器，无法把审片意见交给本机 Codex':`未配置审片返修执行器：${reviewAgentId}`);
  await agent.check();
  const skill=this.skills[config.skill];
  const cwd=projectDir;
  const files=this.reviewCodeFiles(cwd,scene.id);
  const images:string[]=[];
  let originalFramePath='';
  if(note.markedImage){const file=path.join(projectDir,note.markedImage);if(existsSync(file))images.push(file)}
  if(note.originalImage){const file=path.join(projectDir,note.originalImage);if(existsSync(file)){images.push(file);originalFramePath=file}}
  const timing=`${(scene.startFrame/(priorArtifact.fps||30)).toFixed(2)}–${((scene.startFrame+scene.durationFrames)/(priorArtifact.fps||30)).toFixed(2)} 秒`;
  const isTimeline=Boolean(priorArtifact.timeline);
  const scope=note.scope==='global'?'global':'shot';
  const globalScope=scope==='global';
  const nowText=note.timeSeconds!==undefined?Number(note.timeSeconds).toFixed(2):'';
  const replyAuthor=(from:string)=>reviewAgentLabels[from]||(from==='user'?'用户补充':from);
  const replies=(note.replies||[]).map((reply:any)=>`- ${replyAuthor(reply.from)}：${reply.text}`).join('\n');
  const compact=(value:any,max:number)=>{const text=String(value||'').replace(/\s+/g,' ').trim();return text.length>max?text.slice(0,max)+'…':text};
  const motionCard=note.motionCard||null;
  const noteAssets=Array.isArray(note.assets)?note.assets:[];
  let assetSection='';
  if(noteAssets.length){
   const workspacePathFor=(relative:string)=>{
    const candidates=[path.posix.join('public/assets',relative),relative.startsWith('assets/')?path.posix.join('public',relative):null].filter(Boolean) as string[];
    for(const candidate of candidates){if(existsSync(path.join(cwd,...candidate.split('/'))))return candidate}
    return candidates[0]||path.posix.join('public/assets',relative);
   };
   assetSection=`\n## 指定使用素材
- 用户要求这一镜必须使用以下真实项目素材（工作目录内实际位置 / 原始相对路径）：
${noteAssets.map((asset:any)=>{
    const roleLabels:Record<string,string>={visual:'主视觉',background:'背景',overlay:'叠加层',audio:'音频',reference:'参考'};
    const extras=[asset.type?`${asset.type}${asset.duration?`，${Number(asset.duration).toFixed(1)}s`:''}`:'',asset.role?`用途：${roleLabels[asset.role]||asset.role}`:'',asset.startSeconds!==null&&asset.startSeconds!==undefined||asset.endSeconds!==null&&asset.endSeconds!==undefined?`片段：${asset.startSeconds??0}s–${asset.endSeconds??'素材结尾'}s`:''].filter(Boolean).join('；');
    return `- ${workspacePathFor(asset.relativePath)}（${asset.relativePath}${extras?`，${extras}`:''}）${asset.name&&asset.name!==path.basename(asset.relativePath)?` · ${asset.name}`:''}`;
   }).join('\n')}
- 必须在本镜实际画面中引用/展示这些素材：先核对素材与其真实元数据/关键帧，按镜头内容选择画面或片段；禁止只在 design 里写素材名、用占位图替代或忽略其中任何一项。视频/音频可按镜头时长截取真实片段；文件引用保持可构建/可渲染，并在 scenes[].assets 与实现代码中保留这些素材路径，回复中说明每个素材用在了哪里。其他镜头保持原样。\n`;
  }
  let motionCardSection='';
  if(motionCard){
   const motionSkill=this.skills?.[motionCard.skill];
   let cardRoot='';
   if(typeof motionSkill?.locate==='function'){try{cardRoot=await motionSkill.locate()}catch{}}
   else if(typeof motionSkill?.root==='string')cardRoot=motionSkill.root;
   const cardSource=motionCard.source?(cardRoot?path.resolve(cardRoot,motionCard.source):motionCard.source):'';
   motionCardSection=`\n## 指定套用动效卡
- 用户要求这一镜套用 Skill 动效卡：${motionCard.name||motionCard.id}（${motionCard.skill} / ${motionCard.id}）
- 分类：${motionCard.category||'未分类'}
- 卡片说明：${compact(motionCard.description,240)||'（无）'}
- 卡片源码：${cardSource||'（Skill 未提供源码路径，请按 Skill 文档查找该卡）'}（只读参考，禁止修改 Skill 目录）
- 必须真实套用这张卡：先读卡片源码/说明，理解其动效结构与可用参数，再修改本镜工程代码，把卡片效果落到镜头 ${scene.id} 的实际画面中（用本镜口播、画面与素材填充参数）。禁止只在 design 里写卡名或口头声称已复用；如果当前渲染路径不能直接引用该卡片源码，就在工程内按卡片源码等价实现其效果，并在回复里说明套用位置。同时在本镜 scene.motionRefs 中记录卡片 ID「${motionCard.id}」作为来源声明。其他镜头保持原样。\n`;
  }
  const pictureLines=[];
  if(images.length){
   const markedPath=note.markedImage?path.join(projectDir,note.markedImage):'';
   pictureLines.push(`- 附图：${images.join('、')}${note.markedImage&&existsSync(markedPath)?'（第一张是用户画了红圈/箭头的标注图，红圈箭头不是画面内容）':''}${originalFramePath?`；其中 ${originalFramePath} 是同一帧未画圈的原图`:''}`);
  }else pictureLines.push('- 附图：（无）');
  const scopeLine=globalScope
   ? `- 范围：用户勾选了「全片同类都改」：其他镜头如果有同样问题也要一起修改，并在回复里列出改了哪些镜头；但不得新增、删除、重排镜头，也不得改变任何镜头的起止时间与时长。`
   : `- 范围：只修改镜头 ${scene.id} 相关的源码或数据；其他镜头的内容、顺序、时长与素材保持原样。`;
  const prompt=`你在修改一期视频的镜头。用户在审片台提交了一条审片意见，你只按这条意见修改工程代码/数据。
## 审片意见
- 编号 ${note.id}，镜头 ${scene.id}（${timing}），用户停在成片 ${nowText} 秒（第 ${note.frame??'?'} 帧）。
${scopeLine}
- 意见原话：${note.text||'（用户只画了圈注，没有写字，请打开标注图判断哪里要改）'}
${replies?`- 往返记录：\n${replies}\n`:''}- 这一镜的口播：${scene.narration||'（无口播）'}
- 这一镜的画面设计：${scene.design||'（无）'}
${pictureLines.join('\n')}
- 项目要求：${project.brief||''}
- 当前渲染路径：${isTimeline?'共享时间轴引擎（数据来自 storyboard.json / timeline.json）':'Skill 原生 Remotion 工程'}
${motionCardSection}${assetSection}## 相关工程文件
- 项目工作目录：${cwd}
- 检测到的相关文件：${files.length?files.map((file:any)=>file.path).join('、'):'（未自动找到，请只在这些数据文件中定位该镜：storyboard.json / timeline.json 或源码目录）'}
## 要求
1. ${globalScope?`修改镜头 ${scene.id} 及全片存在同类问题的镜头；不得改变任何镜头的顺序、起止时间与时长。`:`只修改镜头 ${scene.id} 相关的源码或数据；其他镜头的内容、顺序、时长与素材保持原样，不要改该镜的起止时间与时长。`}
2. 禁止修改平台控制代码、数据库、审批记录、review/ 目录、预观看板与任务状态；只能写当前项目工作目录内的工程文件。
3. 改之前把要动的文件复制一份成 <原文件名>.bak-${note.id}。
4. 先看标注图/原图（若有），按画面和意见定位问题；改完后不需要自己启动整片渲染，平台会自动只重渲这一镜交给用户复核。
5. 如果工程是共享时间轴数据，保持 storyboard.json/timeline.json 的 schema 与镜头 id 一致；如果是 Remotion 源码，保持可构建。
最后只回复一两句中文：改了什么（具体到文件或数值），有没有没做到的地方。`;
  const task={id:job.id,stage:'review-repair',sceneId:scene.id,brief:project.brief,model:config.model,projectTitle:project.title,engine:isTimeline?'timeline':'native',note:{id:note.id,text:note.text,timeSeconds:note.timeSeconds,frame:note.frame,scope,agent:reviewAgentId,markedImage:note.markedImage||null,originalImage:note.originalImage||null,assets:noteAssets},motionCard,scene:{id:scene.id,narration:scene.narration,design:scene.design},images,script:this.scriptFor(project)};
  const stageAtNow=new Date().toISOString();
  note.assignee=reviewAgentId;note.owner=agentLabel;note.progressStage=`${agentLabel} 改代码中`;note.stageAt=stageAtNow;note.claimedAt||=stageAtNow;note.eta=new Date(Date.now()+15*60000).toISOString();
  note.log.push({at:stageAtNow,stage:`${agentLabel} 改代码中`,owner:agentLabel});
  note.updatedAt=stageAtNow;
  this.store.save(project);
  onLog(`[审片返修] 交给本机审片执行器（${reviewAgentId}）：${note.id} · 镜头 ${scene.id} · ${note.text||'圈注'}${globalScope?' · 全片同类':''}${motionCard?` · 动效卡 ${motionCard.name||motionCard.id}`:''}${noteAssets.length?` · 素材 ${noteAssets.map((asset:any)=>asset.name||asset.relativePath).join('、')}`:''}\n`);
  const reviewReadDirs:string[]=[];
  for(const skillId of new Set([config.skill,motionCard?.skill].filter(Boolean))){
   const adapter=this.skills?.[skillId as string];
   if(typeof adapter?.readDirs==='function'){try{reviewReadDirs.push(...await adapter.readDirs())}catch{}}
  }
  const preReviewFiles=this.reviewMutableFiles(cwd);
  review.baseScenes||={};
  const snapshotBaseScene=(targetScene:any)=>{
   if(review.baseScenes[targetScene.id])return;
   const priorTimelineScene=priorArtifact.timeline?.scenes?.find((item:any)=>item.id===targetScene.id)||null;
   review.baseScenes[targetScene.id]={scene:JSON.parse(JSON.stringify(targetScene)),timelineScene:priorTimelineScene?JSON.parse(JSON.stringify(priorTimelineScene)):null};
  };
  if(globalScope)for(const item of priorArtifact.scenes)snapshotBaseScene(item);
  else snapshotBaseScene(scene);
  let agentResult;
  try{agentResult=await agent.execute(task,{cwd,prompt,onLog,signal:this.abort.signal,readDirs:reviewReadDirs.length?reviewReadDirs:undefined})}
  catch(error:any){throw new Error(`${agentLabel} 执行失败：${error.message}`)}
  const summary=String(agentResult?.summary||'').trim();
  if(summary){note.replies.push({from:reviewAgentId,text:summary,at:new Date().toISOString()});onLog(`[审片返修] ${agentLabel}：${summary}\n`)}
  if(agentResult?.interaction){
   const asked=this.pauseForInteraction(project,job,agentResult.interaction,agentResult.sessionId);
   if(asked){
    const at=new Date().toISOString();
    note.progressStage=`${agentLabel} 有问题需要你确认`;note.stageAt=at;note.eta=null;note.doneAt=null;note.updatedAt=at;
    note.log.push({at,stage:`${agentLabel} 提交了需要你确认的问题`,owner:agentLabel});
    this.store.save(project);
    onLog(`[审片返修] ${agentLabel} 请求用户确认，已暂停等待回答\n`);
    return;
   }
  }
  const renderStartAt=new Date().toISOString();
  note.progressStage='重渲中';note.stageAt=renderStartAt;note.eta=null;note.updatedAt=renderStartAt;
  note.log.push({at:renderStartAt,stage:'重渲中',owner:agentLabel});
  this.store.save(project);
  const collector=this.artifacts[config.artifact];
  await ensureNativePublicAssets(cwd);
  const manifest=await collector.collect(cwd,stage).catch((error:any)=> {throw new Error(`${agentLabel} 修改后产物无法读取：${error.message}`)});
  manifest.adapterId=config.artifact;
  const artifact=manifest.storyboard;
  if(!artifact.narrationAsset&&project.revisions.plan?.plan?.understanding?.narrationAsset)artifact.narrationAsset=project.revisions.plan.plan.understanding.narrationAsset;
  if(manifest.engine==='timeline'){
   const timelineProject=await buildTimelineProject({cwd,storyboard:artifact,assetManifest:project.assetManifest}).catch((error:any)=>{throw new Error(`${agentLabel} 修改后的时间轴编译失败：${error.message}`)});
   artifact.timeline=timelineProject.timeline;artifact.renderEngine='timeline';artifact.timelineWarnings=timelineProject.warnings;artifact.placeholderScenes=timelineProject.placeholderScenes;
  }else artifact.renderEngine='native';
  artifact.source=manifest.source;artifact.previewPath=manifest.preview;artifact.requireAudio=Boolean(artifact.narrationAsset);
  if(typeof skill?.validateOutput==='function')skill.validateOutput(artifact,stage);
  if(globalScope){
   const structureOf=(value:any)=>(value.scenes||[]).map((item:any)=>({id:item.id,startFrame:item.startFrame,durationFrames:item.durationFrames}));
   assert(hash(structureOf(artifact))===hash(structureOf(priorArtifact)),'全片同类返修不得改变镜头顺序、起止时间与时长');
  }else{
   try{sameOtherScenes(artifact,priorArtifact,scene.id)}
   catch(error:any){throw new Error(error.message+'。单镜返修只能修改指定镜头，其他已批准镜头必须保持原样')}
  }
  const afterScene=artifact.scenes.find((item:any)=>item.id===scene.id);
  assert(afterScene,'单镜返修后镜头消失：'+scene.id);
  assert(afterScene.startFrame===scene.startFrame&&afterScene.durationFrames===scene.durationFrames,globalScope?'返修不得修改镜头的起止时间与时长':'单镜返修不得修改该镜的起止时间与时长');
  // Verify that user-requested assets and motion card actually landed in this
  // shot instead of only being mentioned in the summary.
  if(noteAssets.length||motionCard){
   const normalizedAsset=(value:any)=>String(value||'').replace(/^public\/assets\//,'').replace(/^assets\//,'').replace(/^\/+/, '');
   let targetContext=JSON.stringify(afterScene);
   const targetTimeline=artifact.timeline?.scenes?.find((item:any)=>item.id===scene.id);
   if(targetTimeline)targetContext+='\n'+JSON.stringify(targetTimeline);
   const skipped=new Set(['asset-manifest.json','approved-storyboard.json','approved-plan.json','creative-plan.json','creative-script.json','motion-registry.json','studio-artifacts.json','render-manifest.json']);
   for(const file of this.reviewCodeFiles(cwd,scene.id)){
    if(skipped.has(path.basename(file.path)))continue;
    try{const content=readFileSync(file.absolute,'utf8');if(content.length<400000)targetContext+='\n'+content}catch{}
   }
   const unusedAssets=noteAssets.filter((asset:any)=>{const rel=normalizedAsset(asset.relativePath),base=path.basename(asset.relativePath);return !targetContext.includes(asset.relativePath)&&!targetContext.includes(rel)&&!(base.length>=5&&targetContext.includes(base))});
   if(unusedAssets.length)throw new Error('返修产物没有使用所选素材：'+unusedAssets.map((asset:any)=>asset.relativePath).join('、'));
   if(motionCard){
    const refs=(afterScene.motionRefs||[]).map((ref:any)=>typeof ref==='string'?ref:ref?.id);
    const used=refs.includes(motionCard.id)||targetContext.includes(motionCard.id)||(motionCard.name&&targetContext.includes(motionCard.name));
    if(!used)throw new Error('返修产物没有套用所选动效卡：'+(motionCard.name||motionCard.id));
   }
  }
  if(priorArtifact.timeline){
   assert(artifact.timeline,'单镜返修后时间轴产物缺失');
   const beforeScenes=priorArtifact.timeline.scenes,afterScenes=artifact.timeline.scenes;
   assert(beforeScenes.length===afterScenes.length&&beforeScenes.every((item:any,index:number)=>item.id===afterScenes[index]?.id),'单镜返修不得新增、删除或重排时间轴镜头');
   if(!globalScope)for(const item of beforeScenes)if(item.id!==scene.id){const changed=afterScenes.find((next:any)=>next.id===item.id);assert(changed&&hash(item)===hash(changed),'单镜返修意外修改了其他镜头的画面数据：'+item.id)}
  }
  const versions=review.versions[scene.id]||(review.versions[scene.id]=[]);
  const versionNumber=versions.length+1;
  const versionId=`V${String(versionNumber).padStart(3,'0')}`;
  const safeScene=scene.id.replace(/[^a-zA-Z0-9._-]/g,'_');
  const clipRelative=`review/versions/${safeScene}/${versionId}.mp4`;
  const clipFile=path.join(projectDir,clipRelative);
  await mkdir(path.dirname(clipFile),{recursive:true});
  assert(typeof this.renderer.renderScene==='function','当前渲染器不支持单镜重渲');
  onLog(`[审片返修] 只重渲镜头 ${scene.id} → ${clipRelative}\n`);
  await this.renderer.renderScene(cwd,artifact,clipFile,{sceneId:scene.id,quality:'preview'});
  if(this.abort.signal.aborted)throw new Error('用户取消');
  const newJobId=`${revision.jobId}-${versionId}`;
  const oldPreview=path.join(projectDir,'previews',revision.jobId+'.mp4');
  await cp(oldPreview,path.join(projectDir,'previews',newJobId+'.mp4')).catch(()=>{});
  const newRevision={...revision,artifactManifest:manifest,artifact,cwd,jobId:newJobId,hash:await this.fingerprint(cwd,artifact,manifest),createdAt:new Date().toISOString(),previewStale:true,reviewRepair:{noteId:note.id,sceneId:scene.id,versionId,clipFile:clipRelative,at:new Date().toISOString()}};
  project.revisionHistory||=[];project.revisionHistory.push({stage,revision});
  project.revisions[stage]=newRevision;
  await writeFile(path.join(projectDir,'.studio',`review-repair-${note.id}-${versionId}.json`),JSON.stringify({note,versionId,clipFile:clipRelative,revisionHash:newRevision.hash},null,2));
  const backups:any[]=[];
  const scanBackups=(relative='')=>{
   let entries:any[]=[];try{entries=readdirSync(path.join(cwd,relative),{withFileTypes:true})}catch{return}
   for(const entry of entries){
    if(['node_modules','.git','public','previews','output','review','.studio','.studio-render','.runtime','.studio-tmp','.studio-home'].includes(entry.name))continue;
    const child=relative?path.join(relative,entry.name):entry.name;
    if(entry.isDirectory()){scanBackups(child);continue}
    if(!entry.isFile())continue;
    const marker=`.bak-${note.id}`,at=entry.name.lastIndexOf(marker);
    if(at<0)continue;
    const backup=child,target=path.join(relative,entry.name.slice(0,at));
    if(target)backups.push({backup,target});
   }
  };
  scanBackups();
  const postReviewFiles=this.reviewMutableFiles(cwd);
  const changes=this.saveVersionChanges(projectDir,scene.id,versionId,preReviewFiles,postReviewFiles);
  const afterTimelineScene=artifact.timeline?.scenes?.find((item:any)=>item.id===scene.id)||null;
  const globalScenes:Record<string,any>|null=globalScope?Object.fromEntries(artifact.scenes.map((item:any)=>[item.id,JSON.parse(JSON.stringify(item))])):null;
  const globalTimelineScenes:Record<string,any>|null=globalScope&&artifact.timeline?.scenes?Object.fromEntries(artifact.timeline.scenes.map((item:any)=>[item.id,JSON.parse(JSON.stringify(item))])):null;
  const versionRecord={id:versionId,version:versionNumber,noteId:note.id,sceneId:scene.id,file:clipRelative,revisionJobId:newJobId,previousJobId:revision.jobId,jobId:job.id,agent:reviewAgentId,scope,assignee:reviewAgentId,backups,artifactHash:newRevision.hash,sceneHash:hash(afterScene),startFrame:afterScene.startFrame,durationFrames:afterScene.durationFrames,fps:artifact.fps,width:artifact.width,height:artifact.height,createdAt:new Date().toISOString(),status:'待看',noteText:note.text,motionCard:note.motionCard||null,assets:note.assets||[],timeSeconds:note.timeSeconds,frame:note.frame,markedImage:note.markedImage||null,originalImage:note.originalImage||null,summary,sceneSnapshot:JSON.parse(JSON.stringify(afterScene)),timelineScene:afterTimelineScene?JSON.parse(JSON.stringify(afterTimelineScene)):null,...(globalScenes?{globalScenes}:{}),...(globalTimelineScenes?{globalTimelineScenes}:{}),changes};
  versions.push(versionRecord);
  review.currentVersions||={};review.currentVersions[scene.id]=versionId;
  const doneAt=new Date().toISOString();
  note.status='待看';note.updatedAt=doneAt;note.progressStage=`已只重渲该镜 ${versionId}，等待人工复核`;note.stageAt=doneAt;note.eta=null;note.doneAt=doneAt;note.owner=agentLabel;note.assignee=reviewAgentId;note.versions.push(versionId);
  note.log.push({at:doneAt,stage:`已只重渲该镜 ${versionId}，等待人工复核`,owner:agentLabel});
  this.invalidate(project,stage);
  delete project.outputJob;
  if(stage==='storyboard'){this.openCheckpoint(project,'storyboard');setState(project,'PRODUCTION',x=>this.store.save(x))}
  else{this.openCheckpoint(project,'delivery');setState(project,'DELIVERY_REVIEW',x=>this.store.save(x))}
  await this.syncWorkspace(projectDir,project,onLog);
  job.reviewResult={noteId:note.id,sceneId:scene.id,versionId,clipFile:clipRelative,revisionJobId:newJobId,agent:reviewAgentId};
 }
 async tick(){return runJob(this)}
 normalizeAgentInteraction(input:any){
  if(typeof input==='string')return {type:'question',question:input.trim()};
  if(input&&typeof input==='object'&&!Array.isArray(input))return input;
  return null;
 }
 pauseForInteraction(project:any,job:any,input:any,sessionId?:string){
  const raw=this.normalizeAgentInteraction(input);
  if(!raw)return false;
  const type=['question','choice','approval','revision_request','clarification'].includes(raw.type)?raw.type:(Array.isArray(raw.questions)&&raw.questions.length?'clarification':'question');
  const providedId=typeof raw.interactionId==='string'?raw.interactionId.trim():'';
  // Multi-round dialogue: a model may reuse an ID or omit it entirely; keep the question visible instead of failing the task.
  const interactionId=providedId&&!this.store.getInteraction(providedId)?providedId:randomUUID();
  const batch=normalizeInteractionQuestions({...raw,type});
  const question=String(raw.question||'').trim()||batch.map((q:any)=>q.question).filter(Boolean).join('；');
  if(!question&&!batch.length&&type!=='approval'&&type!=='revision_request')return false;
  const options=(type==='choice'||type==='clarification')?batch.flatMap((q:any)=>q.options||[]):[];
  const now=new Date().toISOString();
  const item={projectId:project.id,taskId:job.id,interactionId,stage:job.stage,type,question:question||'请审核关联产物',options,multiple:Boolean(raw.multiple),...(batch.length?{questions:batch}:{}),...(Array.isArray(raw.artifactRefs)?{artifactRefs:raw.artifactRefs.slice(0,12).map((ref:any)=>String(ref))}:{}),...(raw.source==='platform'?{source:'platform'}:{}),...(raw.platform?{platform:raw.platform}:{}),status:'pending',version:randomUUID(),createdAt:now,updatedAt:now};
  this.store.interaction(item);this.store.message({id:randomUUID(),projectId:project.id,taskId:job.id,interactionId:item.interactionId,role:'agent',text:item.question,createdAt:now});
  job.status='waiting';job.sessionId=sessionId;job.previousStatus=project.status;this.store.job(job);project.status='WAITING_INPUT';this.store.save(project);
  return true;
 }
 pauseForPlatformInteraction(project:any,job:any,input:any){
  const now=new Date().toISOString(),interactionId=randomUUID();
  const question=String(input.question||'').trim();assert(question,'平台确认缺少问题');
  const options=input.type==='choice'?(input.options||[]):[];
  if(input.type==='choice')assert(Array.isArray(options)&&options.length>0&&options.every((option:any)=>typeof option?.label==='string'&&typeof option?.value==='string'),'平台交互选项无效');
  const item={projectId:project.id,taskId:job.id,interactionId,stage:job.stage,type:input.type||'question',question,options,artifactRefs:[],multiple:Boolean(input.multiple),source:'platform',...(input.platform?{platform:input.platform}:{}),status:'pending',version:randomUUID(),createdAt:now,updatedAt:now};
  this.store.interaction(item);
  this.store.message({id:randomUUID(),projectId:project.id,taskId:job.id,interactionId,role:'agent',text:question,createdAt:now});
  job.status='waiting';job.previousStatus=project.status;this.store.job(job);
  project.status='WAITING_INPUT';this.store.save(project);
 }
 async addStyleReference(id:string,image:any){
  const project=this.store.get(id);
  assert(project.status==='PLAN_REVIEW','只有创作方案待审核阶段可以添加参考图；如已批准或开始制作，请重新规划');
  assert(project.checkpoints?.plan?.status==='pending','创作方案检查点不在待审核状态');
  assert(!this.store.jobs(id).some((job:any)=>['queued','running','waiting'].includes(job.status)),'已有任务正在执行');
  assert(image&&typeof image.name==='string'&&path.basename(image.name)===image.name&&typeof image.path==='string'&&typeof image.relativePath==='string','参考图片格式错误');
  assert(/\.(png|jpe?g|webp|gif)$/i.test(image.name),'参考图片只支持 png、jpg、webp、gif 图片文件');
  const relativePath=relativeAssetPath(image);
  assert(realpathSync(image.path).startsWith(realpathSync(this.uploadsRoot)+path.sep)&&statSync(image.path).isFile(),'参考图片必须通过工作台上传');
  project.styleReferences||=[];
  if(!project.styleReferences.some((reference:any)=>reference.relativePath===relativePath))project.styleReferences.push({name:image.name,relativePath,path:image.path,origin:'style_reference',addedAt:new Date().toISOString()});
  const option=await referenceStyleFromImage({name:image.name,relativePath,path:image.path});
  project.customStyles||=[];
  const index=project.customStyles.findIndex((item:any)=>item.id===option.id);
  if(index>=0)project.customStyles[index]=option;else project.customStyles.push(option);
  this.store.save(project);
  await this.syncWorkspace(this.projectDirFor(project),project,()=>{});
  return project;
 }
 async storyboardFilePath(cwd:string){
  let relative:any=null;
  try{const index=JSON.parse(await readFile(path.join(cwd,'studio-artifacts.json'),'utf8'));if(typeof index?.storyboard==='string')relative=index.storyboard}catch{}
  if(!relative&&existsSync(path.join(cwd,'storyboard.json')))relative='storyboard.json';
  if(!relative&&existsSync(path.join(cwd,'artifact.json')))relative='artifact.json';
  assert(relative,'未找到 storyboard.json 或产物索引中的 storyboard');
  return safeFile(cwd,relative);
 }
 async readPlanFile(cwd:string){
  try{return JSON.parse(await readFile(path.join(cwd,'creative-plan.json'),'utf8'))}
  catch{return JSON.parse(await readFile(path.join(cwd,'plan.json'),'utf8'))}
 }
 // Analyze every uploaded file, extract real frames, keep the manifest at the
 // project root, and keep the agent-visible copy free of controller paths.
 async refreshAssetManifest(project:any,projectDir:string){
  const manifest=await analyzeAssets(project.assets,{keyframeDir:contextPath(projectDir,'keyframes')});
  await this.refreshAssetManifestFile(project,projectDir,manifest);
  return project.assetManifest;
 }
 async refreshAssetManifestFile(project:any,projectDir:string,manifest=project.assetManifest){
  project.assetManifest=manifest;project.analysis=manifest;
  await ensureContextDir(projectDir);
  await writeFile(contextPath(projectDir,'asset-manifest.json'),JSON.stringify(manifest,null,2));
  return manifest;
 }
 async writeAgentManifest(cwd:string,manifest:any){
  await ensureContextDir(cwd);
  await mkdir(contextPath(cwd,'keyframes'),{recursive:true});
  const copy={...manifest,agentView:true,assets:[] as any[]};
  for(const asset of manifest.assets){
   const keyframes:string[]=[];
   for(const frame of asset.keyframes||[]){
    const name=path.basename(frame),source=path.resolve(frame),target=contextPath(cwd,path.join('keyframes',name));
    if(source!==target)await cp(source,target).catch(()=>{});keyframes.push(contextRel('keyframes/'+name));
   }
   copy.assets.push(compactAgentAsset(asset,keyframes));
  }
  await ensureContextDir(cwd);
  await writeFile(contextPath(cwd,'asset-manifest.json'),JSON.stringify(copy,null,2));
 }
 // The checkpoint title/description come from the Skill manifest the preset
 // detected; the platform never invents a vendor-specific step name.
 openCheckpoint(project:any,stage:string){
  project.checkpoints||={};
  const report=project.capabilityReport;
  const manifests=[report?.manifest,report?.motionSkill].filter(Boolean) as any[];
  const declared=manifests.flatMap(manifest=>manifest.checkpoints||[]).find((checkpoint:any)=>checkpoint.stage===stage);
  const owner=declared?manifests.find(manifest=>(manifest.checkpoints||[]).includes(declared)):null;
  project.checkpoints[stage]={
   id:stage,
   title:declared?.title||(stage==='plan'?'创作方案审核':stage==='keyframes'?'关键帧与分镜确认':stage==='storyboard'?'分镜与首镜确认':'成片交付审核'),
   description:declared?.description||'由平台记录审批版本，批准前不得进入下一阶段',
   sourceSkill:owner?.id||project.config?.plan?.skill,
   stage,status:'pending',at:new Date().toISOString(),
  };
  return project.checkpoints[stage];
 }
 requireCheckpoint(project:any,stage:string){
  const checkpoint=project.checkpoints?.[stage];
  assert(checkpoint&&checkpoint.status==='approved',(checkpoint?.title||stage)+' 尚未批准');
  const revision=stage==='delivery'?project.revisions.production:project.revisions[stage];
  assert(revision&&checkpoint.approvedHash===revision.hash,'批准后产物已变化，必须重新审核');
  return revision;
 }
 async fingerprint(cwd:string,artifact:any,manifest:any){const collector=this.artifacts[manifest.adapterId];await collector.verify(manifest);return hash({a:artifact,files:manifest.artifacts})}
}

export const __test={validatePlan};
