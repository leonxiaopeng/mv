const creativeStages=['plan','keyframes','storyboard','production'];
import {randomUUID} from 'node:crypto';
import {mkdir,cp,rm,rename,stat} from 'node:fs/promises';
import path from 'node:path';
import {existsSync,realpathSync,statSync} from 'node:fs';
import {relativeAssetPath} from '../../../../packages/shared/src/assets.ts';
import {assert,hash,aspectRatio} from '../../../../packages/shared/src/contracts.ts';
import {setState,statusForStage} from './transitions.ts';
import {projectDirectoryName} from '../artifacts/workspace.ts';
import {assertPreset,isMaterialPreset} from '../skills/presets.ts';
import {hasReferenceBreakdown} from '../breakdown/reference.ts';
import {referenceStyleFromImage} from '../artifacts/style-options.ts';
import {invalidateApprovals,checkpointIdFor} from './domain.ts';
import {validateUploadedMaterials} from './materials.ts';
import {flowFor,nextStage} from './flow.ts';
import {interactionAnswerLabels} from './agent-view.ts';
import {isAllowedDownloadUrl} from '../assets/providers/shared.ts';
import {isCompRenderInterruption} from '../artifacts/comp-resume.ts';

// Project operations: creation, queueing, approvals, revisions, invalidation,
// interactions and editor hand-off. Every function takes the Workflow instance
// as ctx and preserves the original sync/transaction semantics.

export async function migrateProjectDirectories(ctx:any){
  for(const project of ctx.store.list()){
   const target=ctx.projectDirFor(project);
   const legacy=path.join(ctx.root,project.id);
   if(path.resolve(target)!==path.resolve(legacy)&&existsSync(legacy)&&!existsSync(target)){
    await mkdir(path.dirname(target),{recursive:true});
    await rename(legacy,target);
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
  for(const asset of project?.assets||[]){
   if(!asset?.path)continue;
   const relative=relativeAssetPath(asset);
   const target=path.join(assetsDir,...relative.split('/'));
   const source=path.resolve(asset.path);
   if(path.resolve(target)===source)continue;
   // The runner prepares the same project directory before every stage and
   // material/plan prepares it once more. Avoid copying large user videos and
   // recordings when the destination is already the identical upload.
   try{
    const [sourceStat,targetStat]=await Promise.all([stat(source),stat(target)]);
    if(sourceStat.isFile()&&targetStat.isFile()&&sourceStat.size===targetStat.size&&sourceStat.mtimeMs===targetStat.mtimeMs)continue;
   }catch{}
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

/** 素材创作的待处理审稿请求：统一进入 draft-update 队列。 */
function enqueueMaterialDraftUpdate(ctx:any, project:any, extra:any={}){
  assert(!ctx.store.jobs(project.id).some((job:any)=>['queued','running'].includes(job.status)),'已有任务正在执行');
  project.status='PRODUCTION';
  ctx.store.save(project);
  return ctx.enqueue(project,'draft-update',extra);
}

/** 素材创作成片后的可选音频校准（earshot）：由用户在成片审核页选择触发。 */
export function startAudioReview(ctx:any, id:string){
  return ctx.store.transaction(()=>{
   const project=ctx.store.get(id);
   assert(isMaterialPreset(project.preset),'只有素材创作项目支持可选音频校准');
   assert(!ctx.store.jobs(id).some((job:any)=>['queued','running'].includes(job.status)),'已有任务正在执行，请等待完成后再做音频校准');
   assert(project.revisions?.production?.artifact,'当前项目还没有成片，无法做音频校准');
   return ctx.enqueue(project,'audio-review',{previousStatus:project.status});
  });
}

export function submitDraftFeedback(ctx:any, id:string, input:any={}){
  return ctx.store.transaction(()=>{
   const project=ctx.store.get(id);
   assert(isMaterialPreset(project.preset),'当前项目不是素材创作流程');
   assert(project.revisions.plan,'还没有初稿可修改');
   assert(!ctx.store.jobs(id).some((job:any)=>['queued','running'].includes(job.status)),'已有任务正在执行，请等待完成后再提交修改');
   const text=String(input.text||input.feedback||'').trim();
   assert(text,'请填写修改意见');
   const sceneId=input.sceneId?String(input.sceneId):null;
   if(sceneId)assert(project.revisions.plan.artifact?.scenes?.some((scene:any)=>scene.id===sceneId),'所选镜头不存在');
   const item:any={stage:'plan',text,sceneId,visualNotes:'',assets:[],draft:true,...(input.scriptEdited?{scriptEdited:true}:{}),...(input.scriptParagraph?{scriptParagraph:input.scriptParagraph}:{}),at:new Date().toISOString()};
   project.feedback.push(item);
   ctx.store.save(project);
   const job=enqueueMaterialDraftUpdate(ctx,project,{feedbackItem:item,sceneId,...(input.scriptParagraph?{scriptParagraph:input.scriptParagraph}:{})});
   return job;
  });
}

export function create(ctx:any, input){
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
   const used=new Set(ctx.store.list().map((item:any)=>projectDirectoryName(item)));
   workspaceFolder=dirName;
   for(let version=2;used.has(workspaceFolder)||existsSync(path.join(ctx.root,workspaceFolder));version++)workspaceFolder=`${dirName}-${version}`;
  }
  // An explicit per-stage config is the plugin path (tests, custom Skills).
  // The UI always sends a preset, which is what enables the capability gate.
  const presetId=input.preset||input.config?.preset||ctx.defaults?.preset||(input.config?'custom':null);
  assert(presetId,'缺少制作预设');
  const preset=presetId==='custom'?null:assertPreset(presetId);
  // 「拆片复刻」项目必须绑定一次已完成的拆片：快照在创建时冻结并存进项目，
  // 后续拆片记录被删除或修订也不会偷偷改变已批准的参考。
  const referenceBreakdown=input.referenceBreakdown&&typeof input.referenceBreakdown==='object'?input.referenceBreakdown:null;
  if(referenceBreakdown&&!hasReferenceBreakdown(referenceBreakdown))throw new Error('拆片参考快照无效：缺少镜头表');
  if(preset?.requiresReference&&!referenceBreakdown)throw new Error('当前制作预设需要先选择一次已完成的拆片作为复刻参考');
  const rawReferenceSource=input.referenceSource&&typeof input.referenceSource==='object'&&!Array.isArray(input.referenceSource)?input.referenceSource:null;
  if(rawReferenceSource&&(typeof rawReferenceSource.videoFile!=='string'||!rawReferenceSource.videoFile))throw new Error('参考视频来源无效：缺少视频文件');
  const referenceSource=rawReferenceSource?{id:String(rawReferenceSource.id||''),title:String(rawReferenceSource.title||'参考视频'),videoFile:String(rawReferenceSource.videoFile),subtitleFile:rawReferenceSource.subtitleFile?String(rawReferenceSource.subtitleFile):null,videoInfo:rawReferenceSource.videoInfo&&typeof rawReferenceSource.videoInfo==='object'?rawReferenceSource.videoInfo:null}:null;
  const aspect=input.aspect||ctx.defaults?.aspect||'16:9';
  assert(aspectRatio(aspect),'无效画面比例：'+aspect);
  const config=input.config||ctx.defaults||{};
  const flow=flowFor({preset:presetId});
  // Only stages the preset actually runs get config entries. A preset that
  // skips keyframes/storyboard (e.g. onetake: plan → production) does not carry
  // unused stage configs that could look like a configured pipeline.
  config.plan||=config.storyboard||ctx.defaults?.storyboard||{};
  if(flow.includes('keyframes'))config.keyframes||=config.storyboard||ctx.defaults?.storyboard||{};
  if(flow.includes('storyboard'))config.storyboard||=ctx.defaults?.storyboard||{};
  config.production||=ctx.defaults?.production||ctx.defaults?.storyboard||{};
  config.preset=presetId;
  const configStages=Array.from(new Set([...flow,...creativeStages.filter(stage=>config[stage])]));
  for(const stage of configStages){
   config[stage]=config[stage]||{};
   if(!config[stage].skill&&preset&&!preset.builtin)config[stage].skill=preset.skillId;
   if(preset?.builtin)delete config[stage].skill;
   config[stage].artifact||=ctx.defaults?.[stage]?.artifact||ctx.defaults?.storyboard?.artifact;
   if(!config[stage].agent)config[stage].agent=ctx.defaults?.[stage]?.agent||ctx.defaults?.storyboard?.agent;
   assert(ctx.agents[config[stage]?.agent]&&(preset?.builtin||ctx.skills[config[stage]?.skill])&&ctx.artifacts[config[stage]?.artifact],'未知执行器、Skill 或产物适配器');
  }
  // The create form may send one model for the whole project (or leave it
  // empty to use the CLI default). Copy it into every configured stage unless
  // the stage already has its own model override.
  const sharedModel=typeof config.model==='string'?config.model.trim():'';
  if(sharedModel)for(const stage of configStages)if(!config[stage].model)config[stage].model=sharedModel;
  const styleReferences=(input.references||[]).map((reference:any)=>{
   const relativePath=relativeAssetPath(reference);
   assert(typeof reference.name==='string'&&path.basename(reference.name)===reference.name&&typeof reference.path==='string','参考图片格式错误');
   assert(/\.(png|jpe?g|webp|gif|svg)$/i.test(reference.name),'参考图片只支持图片文件');
   assert(realpathSync(reference.path).startsWith(realpathSync(ctx.uploadsRoot)+path.sep)&&statSync(reference.path).isFile(),'参考图片必须通过工作台上传');
   return {name:reference.name,relativePath,path:reference.path,origin:'style_reference',addedAt:new Date().toISOString()};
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
   if(template.skill&&(!config.production.skill||template.skill!==config.production.skill))template.skillNotice='所选模板来自 Skill「'+template.skill+'」，当前制作'+(config.production.skill?' Skill 为「'+config.production.skill+'」':'方式为平台内置流程')+'，由制作流程自行决定如何使用';
   if(!template.card&&!template.theme&&!template.skillNotice)template=null;
  }
  if(input.template?.renderTarget){assert(['nmt','native'].includes(input.template.renderTarget),'未知渲染目标');template={...template,renderTarget:input.template.renderTarget}}
  // 内置预设可固定渲染目标（素材创作固定走 NMT HTML），不需要用户在表单里选。
  if(preset?.renderTarget==='nmt')template={...(template||{}),renderTarget:'nmt'};
  return ctx.store.save({
   id:randomUUID(),title:input.title,brief:input.brief,
   aspect,preset:presetId,
   // The Skill's creative mode (e.g. Shotcraft: template / free / guided). The
   // platform maps its review gates onto the chosen mode; unsupported modes are
   // rejected instead of being silently downgraded.
   creationMode:input.creationMode?String(input.creationMode):null,
   creationModeNotice:input.creationModeNotice?String(input.creationModeNotice):null,
   referenceBreakdown:referenceBreakdown?{...referenceBreakdown,copiedAt:new Date().toISOString()}:null,
   referenceSource,
   template,
   assets:(input.assets||[]).map(asset=>({...asset,origin:'user_initial'})),
   styleReferences,
   sourceFolder:input.sourceFolder||null,workspaceFolder:workspaceFolder||null,config,
   script:null,scriptUpdatedAt:null,
   status:'CREATED',revisions:{},approvals:[],feedback:[],assetNeeds:[],checkpoints:{},
   createdAt:new Date().toISOString(),
  });
}

export function enqueue(ctx:any, project,stage,extra:any={}){
  assert(!ctx.store.jobs(project.id).some((job:any)=>['queued','running'].includes(job.status)),'已有任务正在执行');
  const job=ctx.store.job({id:randomUUID(),project:project.id,stage,...extra,status:'queued',createdAt:new Date().toISOString()});
  if(!['review-repair','preview-refresh','workbench-preview','editor-apply'].includes(stage))project.status=statusForStage[stage]||project.status;
  project.error=null;
  ctx.store.save(project);
  return job;
}

export function start(ctx:any, id){
  return ctx.store.transaction(()=>{
   const project=ctx.store.get(id);
   assert(project.status==='CREATED','项目已经开始');
   // Material creation only needs a deterministic asset manifest before the
   // built-in plan job. Let that job refresh it in the same workspace instead
   // of queueing a visible-but-empty analysis hop first.
   return ctx.enqueue(project,isMaterialPreset(project.preset)?'plan':'analysis');
  });
}

export function approve(ctx:any, id,stage,expectedHash,options:any={}){
  return ctx.store.transaction(()=>{
   const project=ctx.store.get(id);
   const flow=flowFor(project);
   assert(flow.includes(stage),'该阶段不在当前制作流程中：'+stage);
   const revision=project.revisions[stage];
   assert(revision&&revision.hash===expectedHash,'产物版本已变化，请刷新后重新审核');
   const checkpointId=checkpointIdFor(stage);
   const checkpoint=project.checkpoints?.[checkpointId];
   assert(checkpoint,'当前没有可审批的检查点：'+checkpointId);
   if(checkpoint.status==='approved'&&checkpoint.approvedHash===expectedHash&&project.approvals.some((entry:any)=>entry.stage===stage&&entry.hash===expectedHash))return project;
   assert(checkpoint.status==='pending','当前检查点不在待审核状态：'+checkpoint.title);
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
   if(stage==='plan'){
    const openNeedIds=((project.assetNeeds||revision.plan?.assets?.needs||[]).filter((need:any)=>!['existing','supplied'].includes(need?.status))).map((need:any)=>need.id);
    if(openNeedIds.length)checkpoint.approvedWithOpenNeeds=openNeedIds;
   }
   const next=stage==='production'?'export':nextStage(flow,stage);
   if(['keyframes','storyboard','production','export'].includes(String(next)))ctx.enqueue(project,next,{});
   return project;
  });
}

export function revise(ctx:any, id,stage,feedback,details:any={}){
  return ctx.store.transaction(()=>{
   const project=ctx.store.get(id);
   // 素材创作：方案/初稿阶段的所有修改（含整体或单镜反馈、批准后修改）都进入局部更新，
   // 不整片重跑；成片审核阶段的审片意见仍走 review-repair（见 dispatchReviewNote）。
   if(isMaterialPreset(project.preset)&&['PLAN_REVIEW','PRODUCTION','REVISION_REQUIRED'].includes(project.status)&&project.revisions.plan){
    assert(!ctx.store.jobs(id).some((job:any)=>['queued','running'].includes(job.status)),'已有任务正在执行，请等待完成后再提交修改');
    const text=String(feedback||details.visualNotes||'').trim();
    assert(text||(details.assets||[]).length,'请填写修改意见或添加素材');
    const sceneId=details.sceneId||null;
    if(sceneId)assert(project.revisions.plan.artifact?.scenes?.some((scene:any)=>scene.id===sceneId),'所选镜头不存在');
    const item={stage:'plan',text,sceneId,visualNotes:String(details.visualNotes||''),assets:details.assets||[],draft:true,at:new Date().toISOString()};
    project.feedback.push(item);
    delete project.outputJob;
    const job=enqueueMaterialDraftUpdate(ctx,project,{feedbackItem:item,sceneId});
    return job;
   }
   const flow=flowFor(project);
   assert(creativeStages.includes(stage)&&flow.includes(stage)&&['PLAN_REVIEW','PRODUCTION','DELIVERY_REVIEW','COMPLETED','FAILED'].includes(project.status),'当前不可返修');
   const sceneId=details.sceneId||null,visualNotes=String(details.visualNotes||'').trim();
   const assets=details.assets||[];
   assert(Array.isArray(assets),'新增素材格式错误');
   assert((typeof feedback==='string'&&feedback.trim())||visualNotes||assets.length,'请填写修改意见或添加素材');
   if(sceneId)assert(stage!=='plan'&&project.revisions[stage]?.artifact?.scenes.some((scene:any)=>scene.id===sceneId),'所选镜头不存在');
   const known=new Set<string>((project.assets||[]).map(relativeAssetPath));
   // Material validation is kept separate from revision semantics so upload
   // rules can evolve without making the state machine larger.
   validateUploadedMaterials(assets,ctx.uploadsRoot,known);
   // Changing what must appear on screen or adding material changes the
   // storyboard, not just the final render: never let a production-stage
   // revision silently bypass a fresh storyboard approval.
   if(flow.includes('keyframes')&&(stage==='storyboard'||stage==='production')&&(visualNotes||assets.length))stage='keyframes';
   if(stage==='plan')delete project.materialStrategy;
   setState(project,'REVISION_REQUIRED',x=>ctx.store.save(x));
   delete project.outputJob;
   project.feedback.push({stage,text:feedback||'',sceneId,visualNotes,assets:assets.map(relativeAssetPath),at:new Date().toISOString()});
   project.assets.push(...assets.map(asset=>({...asset,origin:'user_revision',sceneId,addedAt:new Date().toISOString()})));
   if(assets.length)project.assetsDirty=true;
   if(stage!=='production')project.assetsDirty=true;
   if(flow.includes('keyframes'))invalidateApprovals(project,stage);else ctx.invalidate(project,stage);
   const downstreamToDrop=flow.slice(flow.indexOf(stage as any)+1);
   for(const downstream of downstreamToDrop)if(project.revisions[downstream]){project.revisionHistory||=[];project.revisionHistory.push({stage:downstream,revision:project.revisions[downstream]});delete project.revisions[downstream]}
   // Production is one whole-film job. A revision that names one scene is a
   // targeted repair of only that scene; a continuous comp film cannot be
   // re-rendered per scene, so it is always revised as a whole.
   const singleScene=stage==='production'?Boolean(sceneId)&&project.revisions.production?.artifact?.renderEngine!=='comp':(stage==='keyframes'||stage==='storyboard')&&Boolean(sceneId);
   return ctx.enqueue(project,stage,stage==='production'?(singleScene?{sceneId,repairOnly:true}:{}):singleScene?{targetSceneId:sceneId}:{});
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

export function invalidate(_ctx:any, project,stage){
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

export function retry(ctx:any,id){
 return ctx.store.transaction(()=>{
  const project=ctx.store.get(id);assert(project.status==='FAILED','只有失败任务可以重试');
  const failed=ctx.store.jobs(id).filter((job:any)=>job.status==='failed').at(-1);
  const compError=String(failed?.error||'');
  const renderOnly=Boolean(failed&&['production','storyboard'].includes(failed.stage)&&(
   compError.includes('comp 渲染失败')?isCompRenderInterruption(compError):failed.renderRetryable
  ));
  const extra={
   ...(failed?.sceneId?{sceneId:failed.sceneId,repairOnly:failed.repairOnly}:failed?.targetSceneId?{targetSceneId:failed.targetSceneId}:{}),
   ...(failed?.clarifyDone?{clarifyDone:true}:{}),
   ...(!renderOnly&&(failed?.resumeSessionId||failed?.sessionId)?{sessionId:failed.resumeSessionId||failed.sessionId}:{}),
   ...(renderOnly?{resumeRenderFromJobId:failed.id}:{})
  };
  return ctx.enqueue(project,project.failedStage,{...extra,...(failed?{resumeFromJobId:failed.id,resumeError:failed.error}:{})});
 });
}

export function postMessage(ctx:any, id,text){return ctx.store.transaction(()=>{const project=ctx.store.get(id);assert(typeof text==='string'&&text.trim(),'消息不能为空');const value=ctx.store.message({id:randomUUID(),projectId:id,taskId:ctx.current?.project===id?ctx.current.id:null,role:'user',text:text.trim(),status:'queued',createdAt:new Date().toISOString()});if(!ctx.store.jobs(id).some((job:any)=>['queued','running'].includes(job.status))){if(isMaterialPreset(project.preset)&&project.revisions.plan){const item={stage:'plan',text:text.trim(),sceneId:null,visualNotes:'',assets:[],draft:true,at:new Date().toISOString()};project.feedback.push(item);ctx.store.save(project);enqueueMaterialDraftUpdate(ctx,project,{feedbackItem:item})}else ctx.enqueue(project,'conversation',{previousStatus:project.status})}return value})}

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
   const value=ctx.store.message({id:randomUUID(),projectId:id,taskId:ctx.current?.project===id?ctx.current.id:null,role:'user',text,targetParagraph,status:'queued',createdAt:new Date().toISOString()});
   if(!ctx.store.jobs(id).some((job:any)=>['queued','running'].includes(job.status))){
    if(isMaterialPreset(project.preset)&&project.revisions.plan){
     const item={stage:'plan',text,sceneId:paragraph.sceneId||null,visualNotes:'',assets:[],draft:true,scriptParagraph:{index:idx,paragraphId:paragraph.id||null,sceneId:paragraph.sceneId||null,instruction:text},at:new Date().toISOString()};
     project.feedback.push(item);ctx.store.save(project);
     enqueueMaterialDraftUpdate(ctx,project,{feedbackItem:item,scriptParagraph:item.scriptParagraph,sceneId:item.sceneId||undefined});
    }else ctx.enqueue(project,'conversation',{previousStatus:project.status});
   }
   return value;
  });
}

export function answerInteraction(ctx:any, id,interactionId,version,answer){
  return ctx.store.transaction(()=>{
   const project=ctx.store.get(id),item=ctx.store.getInteraction(interactionId);
   assert(item&&item.projectId===id,'交互请求不存在');
   assert(item.status==='pending'&&item.version===version,'问题已回答或版本已变化，请刷新页面');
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
   return ctx.enqueue(project,job.stage,{sceneId:job.sceneId,targetSceneId:job.targetSceneId,repairOnly:job.repairOnly,clarifyDone:job.clarifyDone,previousStatus:job.previousStatus,resumeFromJobId:job.id,interactionAnswer:{interactionId,answer:normalizedAnswer,question:item.question,type:item.type,options:item.options||[],questions:item.questions||null,answerLabels,answerText},sessionId:job.sessionId});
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
   const snapshotHash=hash(project);
   // A workbench whose edits are accepted as a declared override file (no
   // in-workbench render API) hands the project to an Agent that applies the
   // diff to the Remotion source; the platform then re-renders and re-reviews.
   if(editor.applyMode==='agent-override'){
    current.editorDraft={editorId:editor.id,project,snapshotHash,sourceHash:prior.hash,at:new Date().toISOString()};
    current.approvals=current.approvals.filter((entry:any)=>entry.stage!=='production');
    if(current.checkpoints?.delivery)current.checkpoints.delivery={...current.checkpoints.delivery,status:'pending',approvedHash:undefined,invalidatedAt:new Date().toISOString()};
    delete current.outputJob;
    ctx.store.save(current);
    return ctx.enqueue(current,'editor-apply',{previousStatus:current.status});
   }
   current.editorDraft={editorId:editor.id,project,snapshotHash,sourceHash:prior.hash,at:new Date().toISOString()};
   current.approvals=current.approvals.filter((entry:any)=>entry.stage!=='production');
   if(current.checkpoints?.delivery)current.checkpoints.delivery={...current.checkpoints.delivery,status:'pending',approvedHash:undefined,invalidatedAt:new Date().toISOString()};
   delete current.outputJob;
   ctx.store.save(current);
   return ctx.enqueue(current,'editor-preview');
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
  // Delete only the project's generated workspace under projects/<id>. The
  // user's uploaded/source folder under data/uploads is never removed.
  const directory=path.resolve(ctx.projectDirFor(project)),root=path.resolve(ctx.root);
  assert(directory.startsWith(root+path.sep),'项目目录越界');
  await rm(directory,{recursive:true,force:true});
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
  assert(realpathSync(image.path).startsWith(realpathSync(ctx.uploadsRoot)+path.sep)&&statSync(image.path).isFile(),'参考图片必须通过工作台上传');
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
