import {randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {mkdir,cp,writeFile,readFile,rm} from 'node:fs/promises';
import path from 'node:path';
import {existsSync,realpathSync,statSync} from 'node:fs';
import {fileHash,safeFile} from '../artifacts/collector.ts';
import {run} from '../agents/process.ts';
import {relativeAssetPath} from '../../../../packages/shared/src/assets.ts';
import {assert,hash,validateCreativePlan,validatePlan,verifySkillSources} from '../../../../packages/shared/src/contracts.ts';
import {observedReads} from '../agents/reads.ts';
import {assetCoverageWarnings,motionCoverage,planCoverageWarnings,sameOtherScenes,isApproved} from './guards.ts';
import {setState,statusForStage} from './transitions.ts';
import {validateMediaPlan} from '../media/quality.ts';
import {buildTimelineProject} from '../artifacts/timeline.ts';
import {preparePlanStyleFrames,ensureStoryboardKeyframes} from '../artifacts/style-frames.ts';
import {watchQaImages} from '../artifacts/qa-images.ts';
import {findStyleOption,referenceStyleFromImage} from '../artifacts/style-options.ts';
import {syncProjectWorkspace} from '../artifacts/workspace.ts';
import {writeMotionRegistry} from '../artifacts/motion-registry.ts';
import {analyzeAssets,mergePlanInferences} from '../assets/analyzer.ts';
import {planCapabilities} from '../skills/capability-planner.ts';
import {assertPreset} from '../skills/presets.ts';
import {materialStrategyConfirmation} from './material-strategy.ts';
import {ingestFoundAssets} from './found-assets.ts';

// Creative stage → public state and checkpoint. The platform only knows three
// user gates (plan, storyboard/first-shot, delivery). Every Skill-specific
// step (SHOTBOOK, pilot sample, DESIGN still…) is folded into the manifest's
// checkpoints, not hardcoded here.
const creativeStages=['plan','keyframes','storyboard','production'];
const qaHelperPath=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../../../../scripts/qa-image-thumb.mjs');
const assetFinderPath=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../../../../scripts/asset-finder.mjs');
const presetNeedsMotion=(presetId:string)=>{try{return Boolean(assertPreset(presetId).motionSkillId)}catch{return false}};
const customReport=(skill:any)=>({presetId:'custom',skillId:skill?.id||'custom',available:true,checks:[{id:'custom-config',ok:true,detail:'项目使用自定义 Skill 配置，不套用内置制作预设'}],generatedAt:new Date().toISOString()});

export class Workflow {
 store:any;root:string;uploadsRoot:string;providers:any;agents:any;skills:any;editors:any;renderer:any;prepareWorkspace:any;defaults:any;artifacts:any;library:any;busy=false;current:any;abort:any;
 constructor({store,root,agents,skills,editors={},renderer,artifacts={},prepareWorkspace=async(cwd:string)=>{},defaults=null,uploadsRoot=path.resolve(root,'../data/uploads'),providers=null,library=null}){
  Object.assign(this,{store,root,uploadsRoot,agents,skills,editors,renderer,artifacts,prepareWorkspace,defaults,providers,library});
  this.busy=false;
 }
 create(input){
  assert(typeof input.title==='string'&&input.title.trim(),'请填写项目名称');
  assert(typeof input.brief==='string'&&input.brief.trim(),'请填写制作要求');
  if(input.sourceFolder){const folder=relativeAssetPath({relativePath:input.sourceFolder});assert(!folder.includes('/'),'上传目录名必须是单个文件夹');assert((input.assets||[]).every((asset:any)=>relativeAssetPath(asset).startsWith(folder+'/')),'项目素材必须来自所选上传目录')}
  // An explicit per-stage config is the plugin path (tests, custom Skills).
  // The UI always sends a preset, which is what enables the capability gate.
  const presetId=input.preset||input.config?.preset||this.defaults?.preset||(input.config?'custom':null);
  assert(presetId,'缺少制作预设');
  const preset=presetId==='custom'?null:assertPreset(presetId);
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
  if(input.template){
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
   template,
   assets:(input.assets||[]).map(asset=>({...asset,origin:'user_initial'})),
   styleReferences,
   sourceFolder:input.sourceFolder||null,config,
   status:'CREATED',revisions:{},approvals:[],feedback:[],assetNeeds:[],checkpoints:{},
   createdAt:new Date().toISOString(),
  });
 }
 enqueue(project,stage,extra:any={}){
  assert(!this.store.jobs(project.id).some((job:any)=>['queued','running'].includes(job.status)),'已有任务正在执行');
  const job=this.store.job({id:randomUUID(),project:project.id,stage,...extra,status:'queued',createdAt:new Date().toISOString()});
  project.status=statusForStage[stage]||project.status;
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
   const revision=project.revisions[stage];
   assert(revision&&revision.hash===expectedHash,'产物版本已变化，请刷新后重新审核');
   const checkpointId=stage==='production'?'delivery':stage;
   const checkpoint=project.checkpoints?.[checkpointId];
   assert(checkpoint,'当前没有可审批的检查点：'+checkpointId);
   if(checkpoint.status==='approved'&&checkpoint.approvedHash===expectedHash&&project.approvals.some((entry:any)=>entry.stage===stage&&entry.hash===expectedHash))return project;
   assert(checkpoint.status==='pending','当前检查点不在待审核状态：'+checkpoint.title);
   project.approvals.push({stage,hash:revision.hash,checkpointId,at:new Date().toISOString()});
   checkpoint.status='approved';checkpoint.approvedHash=revision.hash;checkpoint.approvedAt=new Date().toISOString();
   if(stage==='plan'){
    const job=this.enqueue(project,'keyframes',{});
    const confirmation=materialStrategyConfirmation(project);
    if(confirmation)this.pauseForPlatformInteraction(project,job,confirmation);
   }
   else if(stage==='keyframes')this.enqueue(project,'storyboard',{})
   else if(stage==='storyboard')this.enqueue(project,'production',{});
   else if(stage==='production')this.enqueue(project,'export',{});
   return project;
  });
 }
 // Editing material or direction invalidates every downstream approval and the
 // plan itself when material changes. Approval is never granted on the user's
 // behalf here.
 revise(id,stage,feedback,details:any={}){
  return this.store.transaction(()=>{
   const project=this.store.get(id);
   assert(creativeStages.includes(stage)&&['PLAN_REVIEW','PRODUCTION','DELIVERY_REVIEW','COMPLETED','FAILED'].includes(project.status),'当前不可返修');
   const sceneId=details.sceneId||null,visualNotes=String(details.visualNotes||'').trim();
   const assets=details.assets||[];
   assert(Array.isArray(assets),'新增素材格式错误');
   assert((typeof feedback==='string'&&feedback.trim())||visualNotes||assets.length,'请填写修改意见或添加素材');
   // Changing what must appear on screen or adding material changes the
   // storyboard, not just the final render: never let a production-stage
   // revision silently bypass a fresh storyboard approval.
   if((stage==='storyboard'||stage==='production')&&(visualNotes||assets.length))stage='keyframes';
   if(sceneId)assert(stage!=='plan'&&project.revisions[stage]?.artifact?.scenes.some((scene:any)=>scene.id===sceneId),'所选镜头不存在');
   const known=new Set((project.assets||[]).map(relativeAssetPath));
   for(const asset of assets){
    const rel=relativeAssetPath(asset);
    assert(typeof asset.name==='string'&&path.basename(asset.name)===asset.name&&typeof asset.path==='string','新增素材格式错误');
    assert(!known.has(rel),'重复素材路径：'+rel);known.add(rel);
    assert(realpathSync(asset.path).startsWith(realpathSync(this.uploadsRoot)+path.sep)&&statSync(asset.path).isFile(),'素材必须通过工作台上传');
   }
   if(stage==='plan')delete project.materialStrategy;
   setState(project,'REVISION_REQUIRED',x=>this.store.save(x));
   delete project.outputJob;
   project.feedback.push({stage,text:feedback||'',sceneId,visualNotes,assets:assets.map(relativeAssetPath),at:new Date().toISOString()});
   project.assets.push(...assets.map(asset=>({...asset,origin:'user_revision',sceneId,addedAt:new Date().toISOString()})));
   if(assets.length)project.assetsDirty=true;
   if(stage!=='production')project.assetsDirty=true;
   this.invalidate(project,stage);
   const downstreamToDrop=stage==='plan'?['keyframes','storyboard','production']:stage==='keyframes'?['storyboard','production']:stage==='storyboard'?['production']:[];
   for(const downstream of downstreamToDrop)if(project.revisions[downstream]){project.revisionHistory||=[];project.revisionHistory.push({stage:downstream,revision:project.revisions[downstream]});delete project.revisions[downstream]}
   // Production is one whole-film job. A revision that names one scene is a
   // targeted repair of only that scene; otherwise the whole film is revised.
   return this.enqueue(project,stage,stage==='production'?(sceneId?{sceneId,repairOnly:true}:{}):(stage==='keyframes'||stage==='storyboard')&&sceneId?{targetSceneId:sceneId}:{});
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
   for(const downstream of ['keyframes','storyboard','production'])if(project.revisions[downstream]){project.revisionHistory||=[];project.revisionHistory.push({stage:downstream,revision:project.revisions[downstream]});delete project.revisions[downstream]}
   project.status='PLANNING';project.error=null;this.store.save(project);
   return this.enqueue(project,'plan');
  });
 }
 invalidate(project,stage){
  project.approvals=(project.approvals||[]).filter((entry:any)=>creativeStages.indexOf(entry.stage)<creativeStages.indexOf(stage));
  const order=stage==='plan'?['plan','keyframes','storyboard','delivery']:stage==='keyframes'?['keyframes','storyboard','delivery']:stage==='storyboard'?['storyboard','delivery']:['delivery'];
  for(const id of order)if(project.checkpoints?.[id])project.checkpoints[id]={...project.checkpoints[id],status:'pending',approvedHash:undefined,invalidatedAt:new Date().toISOString()};
 }
 retry(id){return this.store.transaction(()=>{const project=this.store.get(id);assert(project.status==='FAILED','只有失败任务可以重试');const failed=this.store.jobs(id).filter((job:any)=>job.status==='failed').at(-1);assert(this.store.jobs(id).filter((job:any)=>job.stage===project.failedStage&&job.resumeFromJobId).length<2,'同一阶段已达到重试上限');const extra={...(failed?.sceneId?{sceneId:failed.sceneId,repairOnly:failed.repairOnly}:failed?.targetSceneId?{targetSceneId:failed.targetSceneId}:{}),...(failed?.clarifyDone?{clarifyDone:true}:{})};return this.enqueue(project,project.failedStage,{...extra,...(failed?{resumeFromJobId:failed.id,resumeError:failed.error}:{})})})}
 postMessage(id,text){return this.store.transaction(()=>{const project=this.store.get(id);assert(typeof text==='string'&&text.trim(),'消息不能为空');const value=this.store.message({id:randomUUID(),projectId:id,taskId:this.current?.project===id?this.current.id:null,role:'user',text:text.trim(),status:'queued',createdAt:new Date().toISOString()});if(!this.store.jobs(id).some((job:any)=>['queued','running','waiting'].includes(job.status)))this.enqueue(project,'conversation',{previousStatus:project.status});return value})}
 answerInteraction(id,interactionId,version,answer){return this.store.transaction(()=>{const project=this.store.get(id),item=this.store.getInteraction(interactionId);assert(item&&item.projectId===id,'交互请求不存在');assert(item.status==='pending'&&item.version===version,'问题已回答或版本已变化，请刷新页面');const job=this.store.jobs(id).find((entry:any)=>entry.id===item.taskId);assert(job?.status==='waiting'&&project.status==='WAITING_INPUT','对应任务已失效，请刷新页面');assert(typeof answer==='string'||Array.isArray(answer),'回答格式无效');const values=Array.isArray(answer)?answer:[answer];assert(values.length>0&&values.every(v=>typeof v==='string'&&v.trim()),'回答不能为空');if(item.type==='choice')assert(values.every(v=>item.options?.some((option:any)=>option.value===v))&&(!item.multiple||values.length>0)&&(item.multiple||values.length===1),'选项无效');if(item.type==='approval')assert(values.length===1&&['approve','reject'].includes(values[0]),'审核回答必须为 approve 或 reject');item.status='answered';item.answer=answer;item.updatedAt=new Date().toISOString();this.store.interaction(item);const answerText=item.platform==='material-strategy'?values.map(value=>item.options?.find((option:any)=>option.value===value)?.label||value).join('；'):values.join('、');this.store.message({id:randomUUID(),projectId:id,taskId:job.id,interactionId,role:'user',text:answerText,createdAt:item.updatedAt});if(item.platform==='material-strategy'){const mode=values[0];project.materialStrategy={mode,label:item.options?.find((option:any)=>option.value===mode)?.label||mode,answer:mode,interactionId,at:item.updatedAt}}job.status='completed';this.store.job(job);project.status=job.previousStatus||project.status;this.store.save(project);return this.enqueue(project,job.stage,{sceneId:job.sceneId,targetSceneId:job.targetSceneId,repairOnly:job.repairOnly,clarifyDone:job.clarifyDone,previousStatus:job.previousStatus,resumeFromJobId:job.id,interactionAnswer:{interactionId,answer},sessionId:job.sessionId})})}
 editorFor(project:any){return Object.values(this.editors).find((editor:any)=>editor.forSkills?.includes(project.config?.production?.skill)) as any}
 saveEditor(id:string,editor:any,token:string,project:any){
  return this.store.transaction(()=>{
   const current=this.store.get(id);
   assert(current.status==='DELIVERY_REVIEW','只有成片审核阶段可以保存编辑器修改');
   assert(!this.store.jobs(id).some((job:any)=>['queued','running'].includes(job.status)),'已有任务正在执行');
   editor.verify(id,token,project);
   const prior=current.revisions.production;assert(prior,'成片尚未生成');
   assert(editor.session.sourceHash===prior.hash,'编辑期间主平台版本已变化，请重新打开编辑器');
   assert(project.width===prior.artifact.width&&project.height===prior.artifact.height&&project.fps===prior.artifact.fps,'Workbench 画幅或帧率与已审核工程不一致');
   const snapshotHash=hash(project);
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
  if(job?.project===id)this.abort?.abort();
  else this.store.transaction(()=>{
   for(const queued of this.store.jobs(id).filter((entry:any)=>['queued','waiting'].includes(entry.status))){queued.status='cancelled';this.store.job(queued);const project=this.store.get(id);project.status='FAILED';project.failedStage=queued.stage;project.error='用户取消';this.store.save(project);for(const item of this.store.interactions(id).filter((item:any)=>item.taskId===queued.id&&item.status==='pending'))this.store.interaction({...item,status:'invalidated',updatedAt:new Date().toISOString()})}
  });
 }
 async remove(id:string){
  const project=this.store.get(id);
  const editor=this.editorFor(project);
  if(editor?.close)await editor.close(id);
  this.store.delete(id);
  const directory=path.resolve(this.root,id),root=path.resolve(this.root);
  assert(directory.startsWith(root+path.sep),'项目目录越界');
  await rm(directory,{recursive:true,force:true});
  return {ok:true,id};
 }
 async syncWorkspace(projectDir:string,project:any,onLog=(text:string)=>{}){
  try{
   const info=await syncProjectWorkspace({projectDir,project});
   project.workspace={folder:info.folder,path:info.relativePath,updatedAt:info.updatedAt};
   this.store.save(project);
   return info;
  }catch(error:any){onLog(`\n[工作区] 同步失败（不影响项目）：${error.message}\n`);return null}
 }
 async tick(){
  if(this.busy)return;
  const job=this.store.next();if(!job)return;
  this.busy=true;this.current=job;this.abort=new AbortController();
  let log='';const onLog=(text:string)=>{log=(log+text).slice(-30000);job.log=log;this.store.job(job)};
  try{
   job.status='running';this.store.job(job);
   const project=this.store.get(job.project);
   const projectDir=path.join(this.root,project.id);
   for(const dir of ['assets','scenes','previews','output','keyframes'])await mkdir(path.join(projectDir,dir),{recursive:true});
   const cwd=path.join(projectDir,'scenes',job.id);
   await rm(cwd,{recursive:true,force:true});await mkdir(cwd,{recursive:true});
   const resumeDir=job.resumeFromJobId?path.join(projectDir,'scenes',job.resumeFromJobId):null;

   if(job.stage==='analysis'){
    project.assetManifest=await this.refreshAssetManifest(project,projectDir);
    delete project.assetsDirty;
    await this.syncWorkspace(projectDir,project,onLog);
    job.status='completed';this.store.job(job);
    this.enqueue(project,'plan');
    return;
   }

   if(job.stage==='editor-preview'){
    const draft=project.editorDraft,editor=this.editors[draft?.editorId];
    assert(draft&&editor&&hash(draft.project)===draft.snapshotHash,'编辑器工程版本无效');
    assert(isApproved(project,'storyboard'),'分镜尚未批准');
    const rendered=await editor.renderPreview(draft.project);
    const info=JSON.parse(await run('ffprobe',['-v','error','-select_streams','v:0','-show_entries','stream=width,height,r_frame_rate','-of','json',rendered]));
    const stream=info.streams?.[0],base=project.revisions.production;
    assert(base&&stream?.width===base.artifact.width&&stream?.height===base.artifact.height,'Workbench 预览画幅与项目不一致');
    const [num,den]=stream.r_frame_rate.split('/').map(Number);
    assert(Math.abs(num/den-base.artifact.fps)<.01,'Workbench 预览帧率与项目不一致');
    await mkdir(path.join(projectDir,'editor'),{recursive:true});
    const editorFile=path.join(projectDir,'editor',job.id+'.json'),preview=path.join(projectDir,'previews',job.id+'.mp4');
    await writeFile(editorFile,JSON.stringify(draft.project));await cp(rendered,preview);
    const videoHash=await fileHash(preview);
    project.revisionHistory||=[];project.revisionHistory.push({stage:'production',revision:base});
    project.revisions.production={...base,jobId:job.id,hash:hash({editor:draft.snapshotHash,video:videoHash}),editorPreview:true,editorFile,editorJsonHash:draft.snapshotHash,editorVideoHash:videoHash,createdAt:new Date().toISOString()};
    delete project.editorDraft;
    this.openCheckpoint(project,'delivery');
    setState(project,'DELIVERY_REVIEW',x=>this.store.save(x));
    job.status='completed';return;
   }

   if(job.stage==='export'){
    const revision=this.requireCheckpoint(project,'delivery');
    if(revision.editorPreview){
     const editorJsonHash=hash(JSON.parse(await readFile(revision.editorFile,'utf8'))),videoHash=await fileHash(path.join(projectDir,'previews',revision.jobId+'.mp4'));
     assert(editorJsonHash===revision.editorJsonHash&&videoHash===revision.editorVideoHash&&hash({editor:editorJsonHash,video:videoHash})===revision.hash,'Workbench 审批后产物发生变化，必须重新审核');
     await cp(path.join(projectDir,'previews',revision.jobId+'.mp4'),path.join(cwd,'final.mp4'));
    }else{
     assert(await this.fingerprint(revision.cwd,revision.artifact,revision.artifactManifest)===revision.hash,'批准后的文件发生变化，必须返修并重新审批');
     await this.renderer.render(revision.cwd,revision.artifact,path.join(cwd,'final.mp4'),'final');
    }
    if(this.abort.signal.aborted)throw new Error('用户取消');
    project.outputJob=job.id;
    await cp(path.join(cwd,'final.mp4'),path.join(projectDir,'output/final.mp4'));
    await this.syncWorkspace(projectDir,project,onLog);
    setState(project,'COMPLETED',x=>this.store.save(x));
    job.status='completed';this.store.job(job);this.store.save(project);return;
   }

   if(job.stage==='conversation'){
    const config=project.config.plan,agent=this.agents[config.agent];
    const messages=this.store.messages(project.id);
    const prompt=`你正在与视频项目用户对话。项目：${project.title}。当前状态：${project.status}。历史对话：${JSON.stringify(messages)}。请回复用户最新消息。需要用户进一步决定时，按统一交互协议输出请求。`;
    if(resumeDir&&existsSync(resumeDir))await cp(resumeDir,cwd,{recursive:true,force:true});
    const result=await agent.execute({id:job.id,stage:'conversation',brief:project.brief,model:config.model,sessionId:job.sessionId,interactionAnswer:job.interactionAnswer},{cwd,prompt,onLog,signal:this.abort.signal});
    for(const message of messages.filter((entry:any)=>entry.status==='queued'))this.store.updateMessage({...message,status:'delivered',taskId:job.id});
    if(result?.interaction){this.pauseForInteraction(project,job,result.interaction,result.sessionId);return}
    this.store.message({id:randomUUID(),projectId:project.id,taskId:job.id,role:'agent',text:result?.summary||log||'已收到消息',createdAt:new Date().toISOString()});
    project.status=job.previousStatus||project.status;this.store.save(project);
    job.status='completed';return;
   }

   // —— creative stages ——
   // The plan gates storyboard and production; the storyboard checkpoint gates
   // production. Both approvals are bound to the exact revision hash.
   if(job.stage!=='plan'&&project.checkpoints?.plan){
    assert(project.checkpoints.plan.status==='approved','创作方案尚未批准，不能开始关键帧、分镜或制作');
    assert(project.checkpoints.plan.approvedHash===project.revisions.plan?.hash,'创作方案已变化，必须重新审核');
   }
   // Legacy projects that still expose an independent keyframes checkpoint keep
   // its approval gate; the new flow reviews keyframes together with the pilot.
   if(job.stage==='storyboard'&&project.checkpoints?.keyframes){
    assert(project.checkpoints.keyframes.status==='approved','关键帧与分镜尚未批准，不能开始首镜制作');
    assert(project.checkpoints.keyframes.approvedHash===project.revisions.keyframes?.hash,'关键帧与分镜已变化，必须重新审核');
   }
   if(job.stage==='storyboard'&&project.revisions?.keyframes){
    assert(await this.fingerprint(project.revisions.keyframes.cwd,project.revisions.keyframes.artifact,project.revisions.keyframes.artifactManifest)===project.revisions.keyframes.hash,'关键帧与分镜已发生变化，请重新生成');
   }
   if(job.stage==='production'){
    assert(project.checkpoints?.storyboard?.status==='approved','首镜样片尚未批准，不能开始制作');
    assert(project.checkpoints.storyboard.approvedHash===project.revisions.storyboard?.hash,'首镜样片已变化，必须重新审核');
    assert(await this.fingerprint(project.revisions.storyboard.cwd,project.revisions.storyboard.artifact,project.revisions.storyboard.artifactManifest)===project.revisions.storyboard.hash,'已批准首镜发生变化，必须重新审核');
   }

   const config=project.config[job.stage]||project.config.storyboard;
   const agent=this.agents[config.agent],skill=this.skills[config.skill];
   await agent.check();
   // Capability gate: a preset is only runnable when the real Skill files and
   // tools back every required capability. Custom per-stage configs skip the
   // preset contract but still get a manifest for the planner.
   let report=project.capabilityReport;
   if(project.preset!=='custom'&&project.preset){
    report=await planCapabilities({presetId:project.preset,skills:this.skills,editors:this.editors});
    assert(report.available,`制作预设「${project.preset}」所需能力不完整：${report.checks.filter((check:any)=>!check.ok).map((check:any)=>check.id+' '+check.detail).join('；')}`);
   }else if(typeof skill.describe==='function'){
    try{const manifest=await skill.describe();report={...customReport(skill),manifest}}catch(e:any){throw new Error('Skill 能力检测失败：'+e.message)}
   }else report=report||customReport(skill);
   project.capabilityReport=report;
   if(job.stage!=='plan'&&job.stage!=='keyframes')await this.renderer.check();

   if(project.assetsDirty){project.assetManifest=await this.refreshAssetManifest(project,projectDir);delete project.assetsDirty}

   // Continue from the previous version of this same stage (a revision reuses
   // the files the agent already wrote). The approved keyframe/storyboard
   // revision is also copied for the first-shot and production stages.
   const approvedBoard=project.revisions.keyframes?.artifact||project.revisions.storyboard?.artifact;
   const prior=project.revisions[job.stage]||(job.stage==='storyboard'?project.revisions.keyframes:job.stage==='production'?project.revisions.storyboard:null);
   if(job.stage!=='plan'&&job.stage!=='keyframes'&&project.revisions.keyframes?.artifactManifest){
    for(const item of project.revisions.keyframes.artifactManifest.artifacts){const target=path.join(cwd,item.path);await mkdir(path.dirname(target),{recursive:true});await cp(path.join(project.revisions.keyframes.cwd,item.path),target)}
   }
   if(prior?.artifactManifest){
    for(const item of prior.artifactManifest.artifacts){const target=path.join(cwd,item.path);await mkdir(path.dirname(target),{recursive:true});await cp(path.join(prior.cwd,item.path),target)}
   }
   if(approvedBoard&&job.stage!=='keyframes')await writeFile(path.join(cwd,'approved-storyboard.json'),JSON.stringify(approvedBoard,null,2));
   if(resumeDir&&existsSync(resumeDir))await cp(resumeDir,cwd,{recursive:true,force:true});
   if(project.revisions.plan){await writeFile(path.join(cwd,'approved-plan.json'),JSON.stringify(project.revisions.plan.plan,null,2));if(!resumeDir||!existsSync(path.join(cwd,'creative-plan.json')))await writeFile(path.join(cwd,'creative-plan.json'),JSON.stringify(project.revisions.plan.plan,null,2))}
   await mkdir(path.join(cwd,'public/assets'),{recursive:true});
   for(const asset of project.assets){const target=path.join(cwd,'public/assets',relativeAssetPath(asset));await mkdir(path.dirname(target),{recursive:true});await cp(asset.path,target)}
   for(const reference of project.styleReferences||[]){const target=path.join(cwd,'public/assets',reference.relativePath);await mkdir(path.dirname(target),{recursive:true});await cp(reference.path,target)}
   await this.prepareWorkspace(cwd);
   if(job.stage==='plan'||job.stage==='keyframes'){
    await cp(assetFinderPath,path.join(cwd,'asset-finder.mjs')).catch(()=>{});
    await writeFile(path.join(cwd,'.asset-finder.json'),JSON.stringify({prefix:project.sourceFolder||''},null,2));
   }
   if(project.assetManifest)await this.writeAgentManifest(cwd,project.assetManifest);
   // Existing effects are chosen by name + props; generating a new component is
   // the exception, not the default. The registry is data the agent can read.
   await writeMotionRegistry(cwd);
   const focus=job.stage==='production'&&job.sceneId?approvedBoard?.scenes.find((scene:any)=>scene.id===job.sceneId):null;
   if(job.stage==='production'&&job.sceneId)assert(focus,'制作任务缺少有效镜头');
   const focusedPlan=focus&&project.revisions.plan?.plan?{...project.revisions.plan.plan,scenes:project.revisions.plan.plan.scenes.filter((scene:any)=>scene.id===focus.id)}:project.revisions.plan?.plan;
   const targetSceneId=(job.stage==='keyframes'||job.stage==='storyboard')?job.targetSceneId:null;
   const task={
    id:job.id,stage:job.stage,sceneId:focus?.id,targetSceneId,focusScene:focus,repairOnly:Boolean(job.repairOnly),skillId:config.skill,brief:project.brief,
    mode:project.mode,aspect:project.aspect,preset:project.preset,
    analysis:undefined,
    assetManifest:project.assetManifest,skillManifest:report?.manifest?{id:report.manifest.id,version:report.manifest.version,root:report.manifest.root}:undefined,
    assets:focus?[...new Set([...focus.assets,...(project.feedback||[]).filter((entry:any)=>entry.sceneId===focus.id).flatMap((entry:any)=>entry.assets||[]),project.revisions.plan?.plan.understanding?.narrationAsset].filter(Boolean))]:project.assets.map(relativeAssetPath),
    styleReferences:(project.styleReferences||[]).map((reference:any)=>({name:reference.name,path:'public/assets/'+reference.relativePath})),
    template:project.template||null,
    sourceFolder:project.sourceFolder,approvedPlan:focusedPlan,
    approvedStoryboard:focus?{...approvedBoard,scenes:[focus]}:approvedBoard,
    feedback:focus?project.feedback.filter((entry:any)=>entry.sceneId===focus.id):job.stage==='production'?project.feedback.filter((entry:any)=>entry.stage==='production'&&!entry.sceneId):project.feedback,
    model:config.model,conversation:this.store.messages(project.id),interactionAnswer:job.interactionAnswer,materialStrategy:project.materialStrategy||null,sessionId:job.sessionId,
   };
   const strategy=project.materialStrategy;
   const materialStrategyNote=strategy?`\n【平台弹窗确认的素材策略 · 优先级高于方案的素材白名单】${strategy.mode==='search'?`用户已确认允许并要求主动检索外部真实素材：优先用工作目录提供的 asset-finder.mjs，按方案 assets.needs（to_retrieve/to_generate）和镜头缺口真实检索开放授权图片/视频/品牌图标/公开网页截图，或下载公开直链媒体，保存到项目上传目录下的 public/assets/<上传目录>/found/ 并写入 found-assets.json（工具返回的 relativePath 已包含上传目录前缀，例如 video-001/found/... 或 assets/found/...）；在方案/分镜中直接引用该 relativePath，平台会在本阶段结束后自动收录到当前项目独立的素材库与上传目录。检索无结果、来源受限或工具不可用时如实记录，再降级现有素材/动效，禁止伪造素材；若原方案是纯 MG/排除录屏，仍优先用真实图片、图标、静帧或网页长截图补齐，不要擅自使用 mp4 动态录屏。`:strategy.mode==='video'?`用户已确认允许并使用素材库中的视频录屏（包括方案原本因纯 MG 路线未采用的 mp4；原方案中禁止录屏的文字已被本次平台弹窗确认覆盖）：必须结合 asset-manifest.json 的视频关键帧，为适合的镜头安排真实录屏/视频画面，并在分镜与实现中体现；同时从完整素材库为每镜匹配专属素材，避免整套装饰复用。`:strategy.mode==='explore'?`用户选择充分探索素材库：本阶段必须从 asset-manifest.json 的全部真实素材中为每镜匹配专属素材，避免同一套背景/胶带/印章/贴纸/字体原样复用；若已批准方案为纯 MG 或明确排除录屏，继续不使用 mp4 动态录屏。`:`用户选择保持已批准方案素材：只使用方案列出的素材，不额外探索。`}（用户确认：${strategy.label||strategy.mode}）`:'';
   const canFindMaterials=job.stage==='plan'||job.stage==='keyframes';
   const assetToolNote=canFindMaterials?`\n素材检索工具：工作目录提供 asset-finder.mjs（先运行 node asset-finder.mjs --help 查看用法）。当方案存在 to_retrieve/to_generate 缺口、镜头缺少真实画面，或用户确认的素材策略要求主动检索时，必须先尝试用该工具真实检索并下载可用素材到 public/assets/found/，同时写入 found-assets.json（记录 provider/url/pageUrl/query/needId/license）。支持：openverse（开放授权图片/音频，免 key）、iconify（品牌图标/logo）、pexels/pixabay（配置 API key 时）、capture（本机有 Chrome/Chromium 时截公开网页）、fetch（下载公开直链媒体）。检索前把中文需求转成 2-3 个英文视觉概念词；每个缺口最多尝试 1-2 次检索。下载后在方案或 storyboard.json 中直接用工具返回的 relativePath（位于当前项目上传目录的 found/... 下，每个项目独立存放）引用，平台会在本阶段结束后自动收录到当前项目素材库并复制给后续阶段。没有结果、授权不合适或工具不可用时如实记录并降级现有素材/动效，禁止伪造截图或把占位图当真实素材。\n`:'';
   let planGuidance='';
   if(job.stage==='plan')planGuidance=`\n预创作阶段要求（Skill 负责创作，平台只做规范化与治理）：由所选 Skill 按其自身规则完成素材整理、口播稿/字幕/文稿梳理、镜头草案、素材需求与视觉方向，输出 creative-plan.json（静态预览帧默认由平台自动合成，无需手工绘制）；用户输入仅作为补充约束，不替代 Skill 的创作规范。必须遵守 Skill 流程中的用户确认/选择节点：开工前先核对所选 Skill 与素材是否要求用户拍板；如规划过程中 Skill 提出需要用户确认、选择或补充的问题，或存在会改变方案的关键歧义，立刻结束本轮并按统一交互协议提问（优先 choice，一次 1-3 个最关键问题），等用户回答后再继续；不要自行替用户决定，也不要一股脑把方案跑到最后，更不要把必须由用户拍板的问题只写进 openQuestions 后继续产出。openQuestions 只记录不阻塞的备注。素材整理直接依据 asset-manifest.json 的客观信息按镜头用途归组，不需要逐文件写识别声明或 assetNotes；至少给出：口播/字幕整理（creative-plan.script；确无口播时说明原因，不得编造）、逐镜草案（scenes，含时长与真实素材引用）、静态预览帧（可选：默认由平台依据 creative-plan 的镜头素材与真实上传文件自动合成；不要把时间花在手工绘制、嵌入大字体/整图 base64 或用 rsvg-convert 转码静态帧上，优先尽快产出 creative-plan.json）。本阶段是快速草稿而非详细分镜：不写最终动画源码，只做口播稿、简短风格方向、粗粒度镜头与素材用途；详细的每镜设计、动效卡调研和关键帧设计移到确认后的 keyframes 阶段。效率要求：目标是让用户尽快看到并确认预演——优先用 grep/head/sed 只读必要段落，不要通读长文档或全量卡片库；不要逐个查看所有素材/关键帧图片（最多看 2-3 张关键参考图），不要运行渲染、测试、lint 或创建 Remotion 工程；不要手工生成/转码 style-frames 预览帧（平台会自动用真实素材合成）；每镜 visual 写 1 句话即可，常规读取/写入工具调用尽量不超过 5 次；如方案存在素材缺口需要调用 asset-finder.mjs，可额外使用最多 4 次检索/获取调用；写出 creative-plan.json 后立即结束。`;
   else if(job.stage==='keyframes')planGuidance=`\n关键帧确认阶段效率要求：这是让用户最快确认关键帧的阶段。只产出 storyboard.json 与每镜 2–3 张 design-keyframes/<sceneId>/... 静态关键帧（轻量 SVG 或小尺寸 PNG 均可）；严禁触碰 Remotion：不要写任何 TSX/Remotion 动画源码，不要创建 Remotion 工程、package.json、studio-artifacts.json 或 timeline.json，不要运行渲染、Remotion CLI、tsc、lint、测试或安装依赖。使用 grep/head/sed 只读必要规则，不要通读卡片库；不需要逐个打开全部原始素材，但必须核对 asset-manifest.json 的未使用素材与视频关键帧，每镜最多打开 2–3 张候选素材确认；产物齐全（storyboard.json + 关键帧图片）后立即结束并回复摘要。`;
   else if(job.stage==='storyboard')planGuidance=`\n首镜样片阶段效率要求：关键帧与分镜已确认，本轮只依据 approved-storyboard.json 实现首镜最小可渲染动画（Skill 原生 Remotion 或共享引擎）并输出产物索引；不修改已批准分镜结构、不重新生成关键帧、不为其余镜头写完整动画、不跑完整 Skill 质检循环或重复渲染；抽帧检查只 Read 平台自动生成的 *.thumb.jpg 缩略图，产物齐全立即结束。`;
   else if(job.stage==='production')planGuidance=focus?`\n制作阶段要求：本轮只返修镜头 ${focus.id}，只修改这一镜所需的源码与素材引用，其他镜头的内容、实现、顺序、时长与素材保持原样，不要重做整片。输出仍保留完整分镜与产物索引。产物齐全后立即结束，由平台验证并渲染整片预览。`:`\n制作阶段要求：用户已确认分镜，本轮一次完成整片所有镜头的正式制作，不要逐镜分批、不要只处理首镜、不要把其余镜头留在待制作/占位状态。沿用已批准分镜的工程结构、首镜视觉语言、关键帧设计与素材，复用已有动效组件/配方，一次补齐所有镜头的真实可渲染实现；保留已批准分镜的镜头 id、时间轴、口播与叙事设计，不重新设计已批准结构。完成后立即结束，由平台统一验证并渲染整片预览；不要逐镜单独渲染或做全量 lint/抽帧检查。`;
   const qaGuidance=`\nQA 图片：平台会自动压缩 out/qa、out/stills 下超过阈值的 QA 大图，并在同目录生成去掉原扩展名的同名 .thumb.jpg（例如 s01_f0.png → s01_f0.thumb.jpg，宽度≤360px）；查看抽帧时只 Read *.thumb.jpg，不要直接 Read 原始大图。需要立即生成缩略图时可运行 node ${qaHelperPath} <图片...>。`;
   const readDirs=typeof skill.readDirs==='function'?await skill.readDirs():undefined;
   const transcriptPath=path.join(cwd,'agent-transcript.log');let transcript='';
   const appendLog=(text:string)=>{transcript=(transcript+text).slice(-2_000_000);onLog(text)};
   const resumeNote=(job.resumeFromJobId?`\n这是当前任务的继续执行。工作目录保留了上次运行的文件，请在现有进度上完成当前阶段。${job.resumeError?'上次错误：'+job.resumeError+'。':''}`:'');
   const conversationNote=`\n平台对话历史与用户回答：${JSON.stringify(task.conversation)}。若执行中 Skill 流程需要用户确认（如路线、风格、分段、素材取舍）或存在必须由用户拍板的歧义，请结束本轮并按统一交互协议提出交互请求（question/choice/approval/revision_request），平台会保存工作目录并暂停当前阶段，收到用户回答后再继续；不要自行替用户决定，也不要为平台已有的方案/分镜/成片审核重复请求批准。`;
   // Planning starts with a cheap Skill clarification turn. Skill-mandated
   // questions must reach the user as a popup before a full plan is generated;
   // a silent "openQuestions" note at the end is not collaboration.
   if(job.stage==='plan'&&!job.clarifyDone){
    const clarifyTask={...task,planPhase:'clarify'};
    const clarifyGuidance=`\n【规划前澄清 · 本轮唯一任务】当前只做“读取 Skill 要求并向用户澄清”，忽略前文规划阶段关于立刻产出 creative-plan.json / 静态帧的要求，不要写任何方案文件，不要开始完整规划、渲染或安装。
先读取当前 Skill 的 SKILL.md 及入口/准备/规划相关规则，找出 Skill 明确要求用户确认、选择或补充的关键事项（路线/模式/风格方向/分段/受众与平台/时长/配音/素材取舍/缺失素材等）；再对照用户已填写的创作要求、模式、画幅、所选模板或参考图、素材清单、历史对话与已有回答。已经明确的内容不要重复问；平台已有的方案/分镜/成片审批由工作台按钮负责，不要重复请求。
如果存在尚未回答且会影响规划的问题：立即结束本轮，只输出统一交互协议 JSON（优先 choice，一次 1-3 个最关键问题，可合并问题文本；选项给 label/value），不要替用户决定，不要产出方案。用户回答后平台会再次调用你继续澄清或规划。
如果没有必须由用户回答的问题：立即结束本轮，只输出 {"ready":true,"summary":"无待确认问题"}，不要产出其他文件。`;
    const clarifyPrompt=(await skill.prepareTask(clarifyTask))+resumeNote+conversationNote+clarifyGuidance;
    const clarifyResult=await agent.execute(clarifyTask,{cwd,prompt:clarifyPrompt,onLog:appendLog,signal:this.abort.signal,readDirs});
    job.usage=clarifyResult?.usage||job.usage;this.store.job(job);
    for(const message of task.conversation.filter((entry:any)=>entry.status==='queued'))this.store.updateMessage({...message,status:'delivered',taskId:job.id});
    if(transcript&&!transcript.endsWith('\n'))appendLog('\n');
    await writeFile(transcriptPath,transcript);
    if(clarifyResult?.interaction){this.pauseForInteraction(project,job,clarifyResult.interaction,clarifyResult.sessionId);return}
    job.clarifyDone=true;
    if(clarifyResult?.sessionId){job.sessionId=clarifyResult.sessionId;task.sessionId=job.sessionId}
    this.store.job(job);
    onLog('\n[规划前澄清] Skill 未提出必须由用户回答的问题，继续生成创作方案。\n');
   }
   const runtimeNote=`\n依赖约定：平台已在工作目录根链接共享运行时 node_modules（Node 会向上解析到它）。不要在每个 remotion/ 子目录初始化或复制 node_modules，不要运行 link-runtime.sh / check-runtime.sh / npm install，也不要把 166 个包逐个软链；直接使用工作目录已提供的依赖。`;
   const prompt=(await skill.prepareTask(task))+resumeNote+conversationNote+materialStrategyNote+assetToolNote+planGuidance+qaGuidance+runtimeNote;
   const qaWatcher=watchQaImages(cwd,{onLog:appendLog});
   let agentResult;
   try{agentResult=await agent.execute(task,{cwd,prompt,onLog:appendLog,signal:this.abort.signal,readDirs})}
   finally{await qaWatcher.close()}
   job.usage=agentResult?.usage||null;this.store.job(job);
   for(const message of task.conversation.filter((entry:any)=>entry.status==='queued'))this.store.updateMessage({...message,status:'delivered',taskId:job.id});
   await writeFile(transcriptPath,transcript);
   if(agentResult?.summary)this.store.message({id:randomUUID(),projectId:project.id,taskId:job.id,role:'agent',text:agentResult.summary,createdAt:new Date().toISOString()});
   if(agentResult?.interaction){this.pauseForInteraction(project,job,agentResult.interaction,agentResult.sessionId);return}
   let foundAssets:any[]=[];
   if(['plan','keyframes','storyboard','production'].includes(job.stage)){
    try{foundAssets=await ingestFoundAssets({project,cwd,projectDir,uploadsRoot:this.uploadsRoot,onLog});if(foundAssets.length)await this.refreshAssetManifestFile(project,projectDir)}catch(error:any){onLog(`\n[素材检索] 自动收录失败（不影响当前阶段）：${error.message}\n`)}
   }

   if(job.stage==='plan'){
    const raw=await this.readPlanFile(cwd);
    if(foundAssets.length&&raw&&typeof raw==='object'&&raw.assets){
     const byNeed=new Map(foundAssets.filter((record:any)=>record.needId).map((record:any)=>[record.needId,record]));
     raw.assets.existing=Array.isArray(raw.assets.existing)?raw.assets.existing:[];
     for(const need of raw.assets.needs||[]){const record=byNeed.get(need?.id);if(!record)continue;need.status='existing';need.assetId=record.id;if(!raw.assets.existing.includes(record.id))raw.assets.existing.push(record.id)}
    }
    let plan:any;
    try{plan=validateCreativePlan(raw)}
    catch(e:any){
     if(raw?.schemaVersion!==2)throw new Error('创作方案必须是 schemaVersion 2 的 creative-plan.json：必须区分已有素材、待检索素材、待生成素材、待制作动效与无法满足的需求');
     throw e;
    }
    if(typeof skill.validatePlan==='function')plan=skill.validatePlan(plan);
    // Motion suggestions in the plan must point at recipes that really exist in
    // the detected family (or its declared motion companion). This is the same
    // index used later to validate the storyboard, so the plan cannot promise a
    // card the Skill does not ship.
    const motionFamilies=[config.skill,...(presetNeedsMotion(project.preset)?[report?.motionSkill?.id].filter(Boolean):[])] as string[];
    const knownRecipes=new Set<string>();
    for(const family of motionFamilies){const adapter=this.skills[family];if(adapter&&typeof adapter.motionLibrary==='function'){try{for(const recipe of await adapter.motionLibrary())knownRecipes.add(recipe.id)}catch{}}}
    // Unknown recipe IDs are removed from the plan and reported, not used to
    // abort planning: the user reviews the plan and can ask for a revision.
    const fakeCards:string[]=[];
    for(const scene of plan.scenes)for(const motion of scene.motion||[])if(motion.kind==='motion_recipe'){
     const id=typeof motion.id==='string'?motion.id:null;
     if(!id||!knownRecipes.has(id))fakeCards.push(`${scene.id}: ${id||'（未写 ID）'}`);
    }
    if(fakeCards.length){
     for(const scene of plan.scenes)if(scene.motion)scene.motion=scene.motion.filter((motion:any)=>motion.kind!=='motion_recipe'||knownRecipes.has(String(motion.id)));
     plan.warnings=[...(plan.warnings||[]),`以下动效配方不存在（${motionFamilies.join('+')}），已从方案移除，不计为复用：${fakeCards.join('、')}`];
    }
    const reads=observedReads(transcript,cwd);
    const roots=[...(typeof skill.readDirs==='function'?await skill.readDirs():[]),cwd];
    // 区分已观察到的读取、未观察到读取和执行器没有可解析记录。
    // 日志不完整时只标注未核实，不能据此断定 Agent 没有读取文件。
    const observed=reads.paths.length?reads.paths:reads.toolEvents>0?[]:undefined;
    const evidence=verifySkillSources({claimed:plan.skillSources,observed,roots});
    project.assetManifest=mergePlanInferences(project.assetManifest,plan,{transcript,planHash:hash(plan)});
    await this.refreshAssetManifestFile(project,projectDir);
    const styleFrames=await preparePlanStyleFrames({cwd,plan,project,jobId:job.id,previewsDir:path.join(projectDir,'previews'),assetManifest:project.assetManifest,forcePlatform:true}).catch((error:any)=>{onLog(`\n[静态预览帧] 生成失败：${error.message}\n`);return []});
    project.revisions.plan={plan,evidence,styleFrames,transcript:transcript.slice(-40_000),cwd,jobId:job.id,hash:hash(plan),provenance:{agentId:agent.id,skillId:skill.id},assetManifestHash:hash(project.assetManifest),createdAt:new Date().toISOString()};
    // Record which Skill version produced the plan; an upgrade later is
    // flagged for compatibility re-validation instead of silently assumed.
    project.skillVersions||={};
    for(const manifest of [report?.manifest,report?.motionSkill].filter(Boolean))project.skillVersions[manifest.id]={version:manifest.version,fingerprint:manifest.fingerprint,at:new Date().toISOString()};
    project.assetNeeds=plan.assets?.needs||[];
    await writeFile(path.join(projectDir,'creative-plan.json'),JSON.stringify(plan,null,2));
    await writeFile(path.join(projectDir,'plan.json'),JSON.stringify(plan,null,2));
    await this.syncWorkspace(projectDir,project,onLog);
    this.openCheckpoint(project,'plan');
    setState(project,'PLAN_REVIEW',x=>this.store.save(x));
   }else if(job.stage==='keyframes'){
    const collector=this.artifacts[config.artifact];
    const collectKeyframes=()=>collector.collect(cwd,'storyboard').catch((error:any)=>{
     throw new Error(`Agent 没有产出可确认的关键帧与分镜：${error.message}`);
    });
    let artifactManifest=await collectKeyframes();
    artifactManifest.adapterId=config.artifact;
    let artifact=artifactManifest.storyboard;
    if(!artifact.narrationAsset&&project.revisions.plan?.plan?.understanding?.narrationAsset)artifact.narrationAsset=project.revisions.plan.plan.understanding.narrationAsset;
    const keyframeResult=await ensureStoryboardKeyframes({cwd,artifact,project,assetManifest:project.assetManifest});
    if(keyframeResult.changed){
     const storyboardFile=await this.storyboardFilePath(cwd);
     await writeFile(storyboardFile,JSON.stringify(artifact,null,2));
     artifactManifest=await collectKeyframes();
     artifactManifest.adapterId=config.artifact;
     artifact=artifactManifest.storyboard;
     if(!artifact.narrationAsset&&project.revisions.plan?.plan?.understanding?.narrationAsset)artifact.narrationAsset=project.revisions.plan.plan.understanding.narrationAsset;
    }
    skill.validateOutput(artifact,'storyboard');
    const reviewWarnings:string[]=[...keyframeResult.warnings];
    if(artifact.scenes.some((scene:any)=>scene.motionRefs?.length)){
     const families=[config.skill,...(presetNeedsMotion(project.preset)?[report?.motionSkill?.id].filter(Boolean):[])];
     const known=new Set<string>();
     for(const family of families){const adapter=this.skills[family];if(adapter&&typeof adapter.motionLibrary==='function'){try{for(const recipe of await adapter.motionLibrary())known.add(recipe.id)}catch{}}}
     reviewWarnings.push(...motionCoverage(artifact,known,families.join('+')));
    }
    artifact.source=artifactManifest.source;artifact.previewPath=artifactManifest.preview;artifact.requireAudio=Boolean(artifact.narrationAsset);
    if(project.revisions.plan){
     reviewWarnings.push(...planCoverageWarnings(artifact,project.revisions.plan.plan));
     reviewWarnings.push(...assetCoverageWarnings(artifact,project.revisions.plan.plan,(project.assetManifest?.assets||[]).map((asset:any)=>asset.relativePath)));
    }
    if(prior?.artifact&&targetSceneId){
     try{sameOtherScenes(artifact,prior.artifact,targetSceneId)}
     catch(error:any){throw new Error(error.message+'。如确需改动其他镜头，请返修整个分镜而不是单镜返修')}
    }
    artifact.reviewWarnings=[...new Set(reviewWarnings)];
    const keyframesHash=await this.fingerprint(cwd,artifact,artifactManifest);
    if(project.revisions.keyframes){project.revisionHistory||=[];project.revisionHistory.push({stage:'keyframes',revision:project.revisions.keyframes})}
    project.revisions.keyframes={artifactManifest,artifactAdapterId:config.artifact,artifact,cwd,jobId:job.id,hash:keyframesHash,provenance:{agentId:agent.id,skillId:skill.id},createdAt:new Date().toISOString()};
    await writeFile(path.join(projectDir,'storyboard.json'),JSON.stringify(project.revisions.keyframes,null,2));
    await this.syncWorkspace(projectDir,project,onLog);
    // Keyframes are an internal fast stage: continue straight into the first-shot
    // pilot and let the user review keyframes + pilot together in one checkpoint.
    job.status='completed';this.store.job(job);
    this.enqueue(project,'storyboard',{});
    return;
   }else{
    const collector=this.artifacts[config.artifact];
    const artifactManifest=await collector.collect(cwd,job.stage).catch((error:any)=>{
     // A missing index/storyboard is the agent's output problem, not a platform
     // fault: keep the raw reason so the summary asks for a concrete fix.
     throw new Error(`Agent 没有产出可渲染的产物：${error.message}`);
    });
    await writeFile(path.join(projectDir,'manifest.json'),JSON.stringify(artifactManifest,null,2));
    artifactManifest.adapterId=config.artifact;
    const artifact=artifactManifest.storyboard;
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
    }else{
     artifact.renderEngine='native';
    }
    skill.validateOutput(artifact,job.stage);
    const reviewWarnings:string[]=[...(artifact.timelineWarnings||[])];
    if(artifact.scenes.some((scene:any)=>scene.motionRefs?.length)){
     const families=[config.skill,...(presetNeedsMotion(project.preset)?[report?.motionSkill?.id].filter(Boolean):[])];
     const known=new Set<string>();
     for(const family of families){const adapter=this.skills[family];if(adapter&&typeof adapter.motionLibrary==='function'){try{for(const recipe of await adapter.motionLibrary())known.add(recipe.id)}catch{}}}
     reviewWarnings.push(...motionCoverage(artifact,known,families.join('+')));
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
     catch(error:any){throw new Error(error.message+'。如确需改动其他镜头，请返修整个分镜而不是单镜返修')}
    }
    // A targeted production repair may not silently rewrite other scenes.
    if(job.stage==='production'&&job.repairOnly&&job.sceneId&&prior?.artifact){
     try{sameOtherScenes(artifact,prior.artifact,job.sceneId)}
     catch(error:any){throw new Error(error.message+'。单镜返修只能修改指定镜头；如确需改动其他镜头，请提交整片返修')}
    }
    if(job.stage==='production'){
     const unfinished=artifact.scenes.filter((scene:any)=>/待制作|占位|placeholder/i.test(scene.design||'')||/placeholder/i.test(scene.implementation?.componentId||'')).map((scene:any)=>scene.id);
     if(unfinished.length)reviewWarnings.push(`以下镜头仍留有待制作或占位标记：${unfinished.join('、')}`);
    }
    await mkdir(path.join(cwd,'.studio-render'),{recursive:true});
    const quality=await validateMediaPlan(cwd,artifact,project.assetManifest,artifactManifest);
    if(quality?.warnings?.length)reviewWarnings.push(...quality.warnings);
    artifact.reviewWarnings=[...new Set(reviewWarnings)];
    await this.fingerprint(cwd,artifact,artifactManifest);
    setState(project,'PRODUCTION',x=>this.store.save(x));
    await this.renderer.render(cwd,artifact,path.join(cwd,'.studio-render/preview.mp4'),job.stage==='storyboard'?'pilot':'preview');
    if(this.abort.signal.aborted)throw new Error('用户取消');
    const styleFrames=job.stage==='storyboard'&&this.renderer.styleFrames?await this.renderer.styleFrames(path.join(cwd,'.studio-render/preview.mp4'),artifact.scenes[0].durationFrames,artifact.fps,path.join(cwd,'.studio-render/style-frames')):[];
    if(project.revisions[job.stage]?.quality){project.revisionHistory||=[];project.revisionHistory.push({stage:job.stage,revision:project.revisions[job.stage]})}
    project.revisions[job.stage]={artifactManifest,artifactAdapterId:config.artifact,quality,pilot:job.stage==='storyboard',styleFrames:styleFrames.map((_,i)=>`style-${i+1}.jpg`),artifact,cwd,jobId:job.id,hash:await this.fingerprint(cwd,artifact,artifactManifest),provenance:{agentId:agent.id,skillId:skill.id},createdAt:new Date().toISOString()};
    await writeFile(path.join(projectDir,job.stage==='storyboard'?'storyboard.json':'render-manifest.json'),JSON.stringify(project.revisions[job.stage],null,2));
    await this.syncWorkspace(projectDir,project,onLog);
    if(this.library){
     try{
      const ingested=await this.library.ingestWorkspace({cwd,project,job,artifactManifest});
      job.libraryIngest={added:ingested.added.length,deduplicated:ingested.deduplicated.length,scanned:ingested.scanned,errors:ingested.errors.length};
      if(ingested.added.length||ingested.deduplicated.length)onLog(`\n[素材库] 新增 ${ingested.added.length} 个候选素材，去重 ${ingested.deduplicated.length} 个\n`);
     }catch(error:any){job.libraryIngest={error:error.message};onLog(`\n[素材库] 入库失败（不影响项目）：${error.message}\n`)}
    }
    await cp(path.join(cwd,'.studio-render/preview.mp4'),path.join(projectDir,'previews',job.id+'.mp4'));
    for(const [i,file] of styleFrames.entries())await cp(file,path.join(projectDir,'previews',`${job.id}-style-${i+1}.jpg`));
    await this.syncWorkspace(projectDir,project,onLog);
    if(job.stage==='storyboard'){
     this.openCheckpoint(project,'storyboard');
     setState(project,'PRODUCTION',x=>this.store.save(x));
    }else{
     this.openCheckpoint(project,'delivery');
     setState(project,'DELIVERY_REVIEW',x=>this.store.save(x));
    }
   }
   this.store.save(project);job.status='completed';
  }catch(e:any){
   const project=this.store.get(job.project);
   project.status='FAILED';project.failedStage=job.stage;project.error=e.message;this.store.save(project);
   job.status='failed';job.error=e.message;
  }finally{job.log=log;job.finishedAt=new Date().toISOString();this.store.job(job);this.current=null;this.busy=false;
   if(job.status!=='waiting'&&this.store.messages(job.project).some((message:any)=>message.role==='user'&&message.status==='queued')&&!this.store.jobs(job.project).some((entry:any)=>['queued','running','waiting'].includes(entry.status))){const current=this.store.get(job.project);this.enqueue(current,'conversation',{previousStatus:current.status})}
  }
 }
 pauseForInteraction(project:any,job:any,input:any,sessionId?:string){
  assert(['question','choice','approval','revision_request'].includes(input?.type),'Agent 交互类型无效');
  const providedId=typeof input.interactionId==='string'?input.interactionId.trim():'';
  assert(providedId,'Agent 交互缺少 interactionId');
  // Multi-round dialogue: a model may reuse an ID it used in an earlier round.
  // Keep the new question visible instead of failing the whole task.
  const interactionId=this.store.getInteraction(providedId)?randomUUID():providedId;
  const question=String(input.question||'').trim();assert(question||['approval','revision_request'].includes(input.type),'Agent 交互缺少问题');
  const options=input.type==='choice'?input.options:[];if(input.type==='choice')assert(Array.isArray(options)&&options.length>0&&options.every((v:any)=>typeof v.label==='string'&&typeof v.value==='string'),'交互选项无效');
  const now=new Date().toISOString();const item={projectId:project.id,taskId:job.id,interactionId,stage:job.stage,type:input.type,question,options,artifactRefs:Array.isArray(input.artifactRefs)?input.artifactRefs:[],multiple:Boolean(input.multiple),...(input.source?{source:input.source}:{}),...(input.platform?{platform:input.platform}:{}),status:'pending',version:randomUUID(),createdAt:now,updatedAt:now};
  this.store.interaction(item);this.store.message({id:randomUUID(),projectId:project.id,taskId:job.id,interactionId:item.interactionId,role:'agent',text:question||'请审核关联产物',createdAt:now});
  job.status='waiting';job.sessionId=sessionId;job.previousStatus=project.status;this.store.job(job);project.status='WAITING_INPUT';this.store.save(project);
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
  await this.syncWorkspace(path.join(this.root,project.id),project,()=>{});
  return project;
 }
 async applyPlanStyle(id:string,styleId:string){
  const project=this.store.get(id);
  const option=findStyleOption(project,styleId);assert(option,'未知的风格选项');
  assert(project.status==='PLAN_REVIEW','只有创作方案待审核阶段可以切换风格；如已批准或开始制作，请重新规划');
  assert(project.checkpoints?.plan?.status==='pending','创作方案检查点不在待审核状态');
  assert(!this.store.jobs(id).some((job:any)=>['queued','running','waiting'].includes(job.status)),'已有任务正在执行');
  const prior=project.revisions.plan;assert(prior?.cwd,'还没有可应用风格的创作方案');
  const plan=JSON.parse(JSON.stringify(prior.plan));
  plan.style={...plan.style,selectedStyleId:option.id,selectedStyleName:option.name,tokens:{...(plan.style?.tokens||{}),theme:option.themeId,colors:option.colors}};
  if(plan.style.frames)delete plan.style.frames;
  const projectDir=path.join(this.root,project.id);
  const styleJobId=`${prior.jobId}-style-${randomUUID().slice(0,8)}`;
  const styleFrames=await preparePlanStyleFrames({cwd:prior.cwd,plan,project,jobId:styleJobId,previewsDir:path.join(projectDir,'previews'),assetManifest:project.assetManifest,forcePlatform:true}).catch(()=>[]);
  await writeFile(path.join(projectDir,'creative-plan.json'),JSON.stringify(plan,null,2));
  await writeFile(path.join(projectDir,'plan.json'),JSON.stringify(plan,null,2));
  await writeFile(path.join(prior.cwd,'creative-plan.json'),JSON.stringify(plan,null,2));
  await writeFile(path.join(prior.cwd,'plan.json'),JSON.stringify(plan,null,2));
  project.revisionHistory||=[];project.revisionHistory.push({stage:'plan',revision:prior});
  project.revisions.plan={...prior,plan,styleFrames,hash:hash(plan),jobId:styleJobId,createdAt:new Date().toISOString(),styleApplied:{id:option.id,name:option.name,at:new Date().toISOString()}};
  this.store.save(project);
  await this.syncWorkspace(projectDir,project,()=>{});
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
  const manifest=await analyzeAssets(project.assets,{keyframeDir:path.join(projectDir,'keyframes')});
  await this.refreshAssetManifestFile(project,projectDir,manifest);
  return project.assetManifest;
 }
 async refreshAssetManifestFile(project:any,projectDir:string,manifest=project.assetManifest){
  project.assetManifest=manifest;project.analysis=manifest;
  await writeFile(path.join(projectDir,'asset-manifest.json'),JSON.stringify(manifest,null,2));
  return manifest;
 }
 async writeAgentManifest(cwd:string,manifest:any){
  await mkdir(path.join(cwd,'keyframes'),{recursive:true});
  const copy={...manifest,assets:[] as any[]};
  for(const asset of manifest.assets){
   const keyframes:string[]=[];
   for(const frame of asset.keyframes||[]){
    const name=path.basename(frame);await cp(frame,path.join(cwd,'keyframes',name)).catch(()=>{});keyframes.push('keyframes/'+name);
   }
   const {path:_controllerPath,...rest}=asset;
   copy.assets.push({...rest,keyframes});
  }
  await writeFile(path.join(cwd,'asset-manifest.json'),JSON.stringify(copy,null,2));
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
