import {randomUUID} from 'node:crypto';
import {mkdir,cp,writeFile,readFile,rm} from 'node:fs/promises';
import path from 'node:path';
import {existsSync,realpathSync,statSync} from 'node:fs';
import {fileHash} from '../artifacts/collector.ts';
import {run} from '../agents/process.ts';
import {relativeAssetPath} from '../../../../packages/shared/src/assets.ts';
import {assert,hash,validateCreativePlan,validatePlan,verifySkillSources} from '../../../../packages/shared/src/contracts.ts';
import {observedReads} from '../agents/reads.ts';
import {assetCoverageWarnings,motionCoverage,planCoverageWarnings,sameOtherScenes,isApproved} from './guards.ts';
import {setState,statusForStage} from './transitions.ts';
import {validateMediaPlan} from '../media/quality.ts';
import {buildTimelineProject} from '../artifacts/timeline.ts';
import {writeMotionRegistry} from '../artifacts/motion-registry.ts';
import {analyzeAssets,mergePlanInferences} from '../assets/analyzer.ts';
import {planCapabilities} from '../skills/capability-planner.ts';
import {assertPreset} from '../skills/presets.ts';

// Creative stage → public state and checkpoint. The platform only knows three
// user gates (plan, storyboard/first-shot, delivery). Every Skill-specific
// step (SHOTBOOK, pilot sample, DESIGN still…) is folded into the manifest's
// checkpoints, not hardcoded here.
const creativeStages=['plan','storyboard','production'];
const presetNeedsMotion=(presetId:string)=>{try{return Boolean(assertPreset(presetId).motionSkillId)}catch{return false}};
const customReport=(skill:any)=>({presetId:'custom',skillId:skill?.id||'custom',available:true,checks:[{id:'custom-config',ok:true,detail:'项目使用自定义 Skill 配置，不套用内置制作预设'}],generatedAt:new Date().toISOString()});

export class Workflow {
 store:any;root:string;uploadsRoot:string;providers:any;agents:any;skills:any;editors:any;renderer:any;prepareWorkspace:any;defaults:any;artifacts:any;busy=false;current:any;abort:any;
 constructor({store,root,agents,skills,editors={},renderer,artifacts={},prepareWorkspace=async(cwd:string)=>{},defaults=null,uploadsRoot=path.resolve(root,'../data/uploads'),providers=null}){
  Object.assign(this,{store,root,uploadsRoot,agents,skills,editors,renderer,artifacts,prepareWorkspace,defaults,providers});
  this.busy=false;
 }
 create(input){
  assert(typeof input.title==='string'&&input.title.trim(),'请填写项目名称');
  assert(typeof input.brief==='string'&&input.brief.trim(),'请填写制作要求');
  if(input.sourceFolder){const folder=relativeAssetPath({relativePath:input.sourceFolder});assert(!folder.includes('/'),'上传目录名必须是单个文件夹');assert((input.assets||[]).every((asset:any)=>relativeAssetPath(asset).startsWith(folder+'/')),'项目素材必须来自所选上传目录')}
  // An explicit per-stage config is the plugin path (tests, custom Skills).
  // The UI always sends a preset, which is what enables the capability gate.
  const presetId=input.preset||input.config?.preset||this.defaults?.preset||(input.config?'custom':'talkcraft-complete');
  const preset=presetId==='custom'?null:assertPreset(presetId);
  const mode=input.mode||this.defaults?.mode||'voice';
  const aspect=input.aspect||this.defaults?.aspect||'16:9';
  const config=input.config||this.defaults||{};
  config.plan||=config.storyboard||this.defaults?.storyboard||{};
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
  return this.store.save({
   id:randomUUID(),title:input.title,brief:input.brief,
   mode,aspect,preset:presetId,autoProduce:input.autoProduce===true,
   assets:(input.assets||[]).map(asset=>({...asset,origin:'user_initial'})),
   sourceFolder:input.sourceFolder||null,config,
   status:'CREATED',revisions:{},approvals:[],feedback:[],assetNeeds:[],checkpoints:{},
   createdAt:new Date().toISOString(),
  });
 }
 enqueue(project,stage,extra:any={}){
  assert(!this.store.jobs(project.id).some((job:any)=>['queued','running'].includes(job.status)),'已有任务正在执行');
  if(project.autoProduce&&['plan','storyboard','production'].includes(stage)){
   const calls=this.store.jobs(project.id).filter((job:any)=>['plan','storyboard','production'].includes(job.stage)).length;
   assert(calls<5,'自动制作已达到 5 次 Agent 调用上限；现有产物已保留');
  }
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
   if(stage==='plan'){this.enqueue(project,'storyboard',{})}
   else if(stage==='storyboard'){
    const scenes=project.revisions.storyboard.artifact.scenes;
    this.enqueue(project,'production',{sceneId:scenes[0].id});
   }else if(stage==='production')this.enqueue(project,'export',{});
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
   if(sceneId)assert(stage!=='plan'&&project.revisions[stage]?.artifact?.scenes.some((scene:any)=>scene.id===sceneId),'所选镜头不存在');
   const known=new Set((project.assets||[]).map(relativeAssetPath));
   for(const asset of assets){
    const rel=relativeAssetPath(asset);
    assert(typeof asset.name==='string'&&path.basename(asset.name)===asset.name&&typeof asset.path==='string','新增素材格式错误');
    assert(!known.has(rel),'重复素材路径：'+rel);known.add(rel);
    assert(realpathSync(asset.path).startsWith(realpathSync(this.uploadsRoot)+path.sep)&&statSync(asset.path).isFile(),'素材必须通过工作台上传');
   }
   setState(project,'REVISION_REQUIRED',x=>this.store.save(x));
   delete project.outputJob;
   project.feedback.push({stage,text:feedback||'',sceneId,visualNotes,assets:assets.map(relativeAssetPath),at:new Date().toISOString()});
   project.assets.push(...assets.map(asset=>({...asset,origin:'user_revision',sceneId,addedAt:new Date().toISOString()})));
   if(assets.length)project.assetsDirty=true;
   if(stage!=='production')project.assetsDirty=true;
   this.invalidate(project,stage);
   if(stage==='plan'){
    for(const downstream of ['storyboard','production'])if(project.revisions[downstream]){project.revisionHistory||=[];project.revisionHistory.push({stage:downstream,revision:project.revisions[downstream]});delete project.revisions[downstream]}
   }
   if(stage==='storyboard'&&project.revisions.production){project.revisionHistory||=[];project.revisionHistory.push({stage:'production',revision:project.revisions.production});delete project.revisions.production}
   return this.enqueue(project,stage,stage==='production'?{sceneId:sceneId||project.revisions.storyboard.artifact.scenes[0].id,repairOnly:Boolean(sceneId)}:stage==='storyboard'&&sceneId?{targetSceneId:sceneId}:{});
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
   delete project.outputJob;
   this.invalidate(project,'plan');
   for(const downstream of ['storyboard','production'])if(project.revisions[downstream]){project.revisionHistory||=[];project.revisionHistory.push({stage:downstream,revision:project.revisions[downstream]});delete project.revisions[downstream]}
   project.status='PLANNING';project.error=null;this.store.save(project);
   return this.enqueue(project,'plan');
  });
 }
 invalidate(project,stage){
  project.approvals=(project.approvals||[]).filter((entry:any)=>creativeStages.indexOf(entry.stage)<creativeStages.indexOf(stage));
  const order=stage==='plan'?['plan','storyboard','delivery']:stage==='storyboard'?['storyboard','delivery']:['delivery'];
  for(const id of order)if(project.checkpoints?.[id])project.checkpoints[id]={...project.checkpoints[id],status:'pending',approvedHash:undefined,invalidatedAt:new Date().toISOString()};
 }
 retry(id){return this.store.transaction(()=>{const project=this.store.get(id);assert(project.status==='FAILED','只有失败任务可以重试');const failed=this.store.jobs(id).filter((job:any)=>job.status==='failed').at(-1);assert(this.store.jobs(id).filter((job:any)=>job.stage===project.failedStage&&job.resumeFromJobId).length<2,'同一阶段已达到重试上限');const extra=failed?.sceneId?{sceneId:failed.sceneId,repairOnly:failed.repairOnly}:failed?.targetSceneId?{targetSceneId:failed.targetSceneId}:{};return this.enqueue(project,project.failedStage,{...extra,...(failed?{resumeFromJobId:failed.id,resumeError:failed.error}:{})})})}
 postMessage(id,text){return this.store.transaction(()=>{const project=this.store.get(id);assert(typeof text==='string'&&text.trim(),'消息不能为空');const value=this.store.message({id:randomUUID(),projectId:id,taskId:this.current?.project===id?this.current.id:null,role:'user',text:text.trim(),status:'queued',createdAt:new Date().toISOString()});if(!this.store.jobs(id).some((job:any)=>['queued','running','waiting'].includes(job.status)))this.enqueue(project,'conversation',{previousStatus:project.status});return value})}
 answerInteraction(id,interactionId,version,answer){return this.store.transaction(()=>{const project=this.store.get(id),item=this.store.getInteraction(interactionId);assert(item&&item.projectId===id,'交互请求不存在');assert(item.status==='pending'&&item.version===version,'问题已回答或版本已变化，请刷新页面');const job=this.store.jobs(id).find((entry:any)=>entry.id===item.taskId);assert(job?.status==='waiting'&&project.status==='WAITING_INPUT','对应任务已失效，请刷新页面');assert(typeof answer==='string'||Array.isArray(answer),'回答格式无效');const values=Array.isArray(answer)?answer:[answer];assert(values.length>0&&values.every(v=>typeof v==='string'&&v.trim()),'回答不能为空');if(item.type==='choice')assert(values.every(v=>item.options?.some((option:any)=>option.value===v))&&(!item.multiple||values.length>0)&&(item.multiple||values.length===1),'选项无效');if(item.type==='approval')assert(values.length===1&&['approve','reject'].includes(values[0]),'审核回答必须为 approve 或 reject');item.status='answered';item.answer=answer;item.updatedAt=new Date().toISOString();this.store.interaction(item);this.store.message({id:randomUUID(),projectId:id,taskId:job.id,interactionId,role:'user',text:values.join('、'),createdAt:item.updatedAt});job.status='completed';this.store.job(job);project.status=job.previousStatus||project.status;this.store.save(project);return this.enqueue(project,job.stage,{sceneId:job.sceneId,targetSceneId:job.targetSceneId,repairOnly:job.repairOnly,previousStatus:job.previousStatus,resumeFromJobId:job.id,interactionAnswer:{interactionId,answer},sessionId:job.sessionId})})}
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
    assert(project.autoProduce||project.checkpoints.plan.status==='approved','创作方案尚未批准，不能开始分镜或制作');
    assert(project.autoProduce||project.checkpoints.plan.approvedHash===project.revisions.plan?.hash,'创作方案已变化，必须重新审核');
   }
   if(job.stage==='production'){
    assert(project.autoProduce||project.checkpoints?.storyboard?.status==='approved','分镜与首镜尚未批准，不能开始制作');
    assert(project.autoProduce||project.checkpoints.storyboard.approvedHash===project.revisions.storyboard?.hash,'分镜已变化，必须重新审核');
    assert(await this.fingerprint(project.revisions.storyboard.cwd,project.revisions.storyboard.artifact,project.revisions.storyboard.artifactManifest)===project.revisions.storyboard.hash,'已批准分镜发生变化，必须重新审核');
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
   if(job.stage!=='plan')await this.renderer.check();

   if(project.assetsDirty){project.assetManifest=await this.refreshAssetManifest(project,projectDir);delete project.assetsDirty}

   // Continue from the previous version of this same stage (a revision reuses
   // the files the agent already wrote).
   const prior=project.revisions[job.stage]||(job.stage==='production'?project.revisions.storyboard:null);
   if(prior?.artifactManifest){
    for(const item of prior.artifactManifest.artifacts){const target=path.join(cwd,item.path);await mkdir(path.dirname(target),{recursive:true});await cp(path.join(prior.cwd,item.path),target)}
    await writeFile(path.join(cwd,'approved-storyboard.json'),JSON.stringify(project.revisions.storyboard?.artifact||prior.artifact,null,2));
   }
   if(resumeDir&&existsSync(resumeDir))await cp(resumeDir,cwd,{recursive:true,force:true});
   if(project.revisions.plan){await writeFile(path.join(cwd,'approved-plan.json'),JSON.stringify(project.revisions.plan.plan,null,2));if(!resumeDir||!existsSync(path.join(cwd,'creative-plan.json')))await writeFile(path.join(cwd,'creative-plan.json'),JSON.stringify(project.revisions.plan.plan,null,2))}
   await mkdir(path.join(cwd,'public/assets'),{recursive:true});
   for(const asset of project.assets){const target=path.join(cwd,'public/assets',relativeAssetPath(asset));await mkdir(path.dirname(target),{recursive:true});await cp(asset.path,target)}
   await this.prepareWorkspace(cwd);
   if(project.assetManifest)await this.writeAgentManifest(cwd,project.assetManifest);
   // Existing effects are chosen by name + props; generating a new component is
   // the exception, not the default. The registry is data the agent can read.
   await writeMotionRegistry(cwd);
   if(job.stage==='production'&&!job.sceneId&&!project.autoProduce){job.sceneId=project.revisions.storyboard.artifact.scenes[0].id;this.store.job(job)}
   const focus=job.stage==='production'&&job.sceneId?project.revisions.storyboard.artifact.scenes.find((scene:any)=>scene.id===job.sceneId):null;
   const focusedPlan=focus&&project.revisions.plan?.plan?{...project.revisions.plan.plan,scenes:project.revisions.plan.plan.scenes.filter((scene:any)=>scene.id===focus.id)}:project.revisions.plan?.plan;
   const targetSceneId=job.stage==='storyboard'?job.targetSceneId:null;
   const task={
    id:job.id,stage:job.stage,sceneId:focus?.id,targetSceneId,focusScene:focus,skillId:config.skill,brief:project.brief,
    mode:project.mode,aspect:project.aspect,preset:project.preset,
    analysis:job.stage==='production'?undefined:project.assetManifest,
    assetManifest:project.assetManifest,skillManifest:report?.manifest?{id:report.manifest.id,version:report.manifest.version,root:report.manifest.root}:undefined,
    assets:focus?[...new Set([...focus.assets,...(project.feedback||[]).filter((entry:any)=>entry.sceneId===focus.id).flatMap((entry:any)=>entry.assets||[]),project.revisions.plan?.plan.understanding?.narrationAsset].filter(Boolean))]:project.assets.map(relativeAssetPath),
    sourceFolder:project.sourceFolder,approvedPlan:focusedPlan,
    approvedStoryboard:focus?{...project.revisions.storyboard.artifact,scenes:[focus]}:project.revisions.storyboard?.artifact,
    feedback:focus?project.feedback.filter((entry:any)=>entry.sceneId===focus.id):project.feedback,
    model:config.model,conversation:this.store.messages(project.id),interactionAnswer:job.interactionAnswer,sessionId:job.sessionId,autoProduce:project.autoProduce,
   };
   const prompt=(await skill.prepareTask(task))+(job.resumeFromJobId?`\n这是当前任务的继续执行。工作目录保留了上次运行的文件，请在现有进度上完成当前阶段。${job.resumeError?'上次错误：'+job.resumeError+'。':''}`:'')+`\n平台对话历史与用户回答：${JSON.stringify(task.conversation)}。如需用户输入，按统一交互协议提出问题，不要自行越过审核。`;
   const readDirs=typeof skill.readDirs==='function'?await skill.readDirs():undefined;
   const transcriptPath=path.join(cwd,'agent-transcript.log');let transcript='';
   const appendLog=(text:string)=>{transcript=(transcript+text).slice(-2_000_000);onLog(text)};
   const agentResult=await agent.execute(task,{cwd,prompt,onLog:appendLog,signal:this.abort.signal,readDirs});
   job.usage=agentResult?.usage||null;this.store.job(job);
   for(const message of task.conversation.filter((entry:any)=>entry.status==='queued'))this.store.updateMessage({...message,status:'delivered',taskId:job.id});
   await writeFile(transcriptPath,transcript);
   if(agentResult?.summary)this.store.message({id:randomUUID(),projectId:project.id,taskId:job.id,role:'agent',text:agentResult.summary,createdAt:new Date().toISOString()});
   if(agentResult?.interaction){this.pauseForInteraction(project,job,agentResult.interaction,agentResult.sessionId);return}

   if(job.stage==='plan'){
    const raw=await this.readPlanFile(cwd);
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
    project.revisions.plan={plan,evidence,transcript:transcript.slice(-40_000),cwd,jobId:job.id,hash:hash(plan),provenance:{agentId:agent.id,skillId:skill.id},assetManifestHash:hash(project.assetManifest),createdAt:new Date().toISOString()};
    // Record which Skill version produced the plan; an upgrade later is
    // flagged for compatibility re-validation instead of silently assumed.
    project.skillVersions||={};
    for(const manifest of [report?.manifest,report?.motionSkill].filter(Boolean))project.skillVersions[manifest.id]={version:manifest.version,fingerprint:manifest.fingerprint,at:new Date().toISOString()};
    project.assetNeeds=plan.assets?.needs||[];
    await writeFile(path.join(projectDir,'creative-plan.json'),JSON.stringify(plan,null,2));
    await writeFile(path.join(projectDir,'plan.json'),JSON.stringify(plan,null,2));
    this.openCheckpoint(project,'plan');
    setState(project,'PLAN_REVIEW',x=>this.store.save(x));
    if(project.autoProduce){job.status='completed';this.store.job(job);this.enqueue(project,'storyboard')}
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
     const families=[config.skill,...(presetNeedsMotion(project.preset)?[report?.motionSkill?.id||'video-talkcraft']:[])];
     const known=new Set<string>();
     for(const family of families){const adapter=this.skills[family];if(adapter&&typeof adapter.motionLibrary==='function'){try{for(const recipe of await adapter.motionLibrary())known.add(recipe.id)}catch{}}}
     reviewWarnings.push(...motionCoverage(artifact,known,families.join('+')));
    }
    artifact.source=artifactManifest.source;artifact.previewPath=artifactManifest.preview;artifact.requireAudio=Boolean(artifact.narrationAsset);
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
    const scenes=project.revisions.storyboard?.artifact.scenes||[];
    const index=job.stage==='production'?scenes.findIndex((scene:any)=>scene.id===job.sceneId):-1;
    assert(job.stage!=='production'||project.autoProduce||index>=0,'制作任务缺少有效镜头');
    const hasNext=job.stage==='production'&&!project.autoProduce&&!job.repairOnly&&index<scenes.length-1;
    await mkdir(path.join(cwd,'.studio-render'),{recursive:true});
    const quality=hasNext?null:await validateMediaPlan(cwd,artifact,project.assetManifest,artifactManifest);
    if(quality?.warnings?.length)reviewWarnings.push(...quality.warnings);
    artifact.reviewWarnings=[...new Set(reviewWarnings)];
    await this.fingerprint(cwd,artifact,artifactManifest);
    if(!hasNext){
     setState(project,'PRODUCTION',x=>this.store.save(x));
     await this.renderer.render(cwd,artifact,path.join(cwd,'.studio-render/preview.mp4'),job.stage==='storyboard'?'pilot':'preview');
     if(this.abort.signal.aborted)throw new Error('用户取消');
    }
    const styleFrames=job.stage==='storyboard'&&this.renderer.styleFrames?await this.renderer.styleFrames(path.join(cwd,'.studio-render/preview.mp4'),artifact.scenes[0].durationFrames,artifact.fps,path.join(cwd,'.studio-render/style-frames')):[];
    if(project.revisions[job.stage]?.quality&&!hasNext){project.revisionHistory||=[];project.revisionHistory.push({stage:job.stage,revision:project.revisions[job.stage]})}
    project.revisions[job.stage]={artifactManifest,artifactAdapterId:config.artifact,quality,pilot:job.stage==='storyboard',styleFrames:styleFrames.map((_,i)=>`style-${i+1}.jpg`),artifact,cwd,jobId:job.id,hash:await this.fingerprint(cwd,artifact,artifactManifest),provenance:{agentId:agent.id,skillId:skill.id},createdAt:new Date().toISOString()};
    await writeFile(path.join(projectDir,job.stage==='storyboard'?'storyboard.json':'render-manifest.json'),JSON.stringify(project.revisions[job.stage],null,2));
    if(hasNext){job.status='completed';this.store.job(job);this.enqueue(project,'production',{sceneId:scenes[index+1].id});return}
    await cp(path.join(cwd,'.studio-render/preview.mp4'),path.join(projectDir,'previews',job.id+'.mp4'));
    for(const [i,file] of styleFrames.entries())await cp(file,path.join(projectDir,'previews',`${job.id}-style-${i+1}.jpg`));
    if(job.stage==='storyboard'){
     this.openCheckpoint(project,'storyboard');
     setState(project,'PRODUCTION',x=>this.store.save(x));
     if(project.autoProduce){job.status='completed';this.store.job(job);this.enqueue(project,'production')}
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
  assert(typeof input.interactionId==='string'&&input.interactionId.trim(),'Agent 交互缺少 interactionId');
  assert(!this.store.getInteraction(input.interactionId),'交互 ID 重复');
  const question=String(input.question||'').trim();assert(question||['approval','revision_request'].includes(input.type),'Agent 交互缺少问题');
  const options=input.type==='choice'?input.options:[];if(input.type==='choice')assert(Array.isArray(options)&&options.length>0&&options.every((v:any)=>typeof v.label==='string'&&typeof v.value==='string'),'交互选项无效');
  const now=new Date().toISOString();const item={projectId:project.id,taskId:job.id,interactionId:input.interactionId,stage:job.stage,type:input.type,question,options,artifactRefs:Array.isArray(input.artifactRefs)?input.artifactRefs:[],multiple:Boolean(input.multiple),status:'pending',version:randomUUID(),createdAt:now,updatedAt:now};
  this.store.interaction(item);this.store.message({id:randomUUID(),projectId:project.id,taskId:job.id,interactionId:item.interactionId,role:'agent',text:question||'请审核关联产物',createdAt:now});
  job.status='waiting';job.sessionId=sessionId;job.previousStatus=project.status;this.store.job(job);project.status='WAITING_INPUT';this.store.save(project);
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
   title:declared?.title||(stage==='plan'?'创作方案审核':stage==='storyboard'?'分镜与首镜确认':'成片交付审核'),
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
