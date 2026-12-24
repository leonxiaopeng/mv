import {executeCreativeRevision,collectArtifact} from './creative-stage.ts';
import {recipeApplies} from './recipe.ts';
import {enforceRecipeSelfCheck,markRecipeNode} from './recipe-runtime.ts';
import {assertProductionGate} from './production.ts';
import {sceneContentHashes,changedMaterialScenes} from '../artifacts/nmt-cache.ts';
import {previewMatchesManifest} from '../artifacts/live-preview.ts';
import {mkdir} from 'node:fs/promises';
import path from 'node:path';
import {existsSync,readdirSync,readFileSync} from 'node:fs';
import {assert,hash,aspectWarning} from '../../../../packages/shared/src/contracts.ts';
import {setState} from './transitions.ts';
import {sameOtherScenes} from './guards.ts';
import {reviewAgentLabel,isRegisteredAgent,defaultReviewAgent} from './agent-view.ts';
import {sourceDigestOf,previewDigestOf,revisionHashV2,revisionHashInput,CURRENT_HASH_VERSION} from './revision-hash.ts';

// Review repair: an Agent fixes one review note (per-scene or global), the
// changed artifact is re-collected, integrity-checked against the approved
// storyboard, a single-scene clip is re-rendered and saved as a new version.

export async function runReviewRepair(ctx:any, project:any,job:any,onLog:(text:string)=>void,projectDir:string){
  const review=ctx.initReview(project);
  const note=review.notes.find((item:any)=>item.id===job.noteId);
  assert(note,'审片意见不存在');
  const stage=job.reviewStage||note.stage;
  const revision=project.revisions[stage];
  assert(revision?.artifact?.scenes,'对应阶段产物已不存在');
  const priorArtifact=revision.artifact;
  const scene=priorArtifact.scenes.find((item:any)=>item.id===note.sceneId);
  assert(scene,'审片镜头不存在');
  const config=project.config[stage]||project.config.production||project.config.storyboard;
  // The repair uses a registered agent adapter selected per note/job; no
  // specific agent id is hardcoded here.
  const reviewAgentId=job.reviewAgent||(isRegisteredAgent(ctx,note.assignee)?note.assignee:'')||config.reviewAgent||defaultReviewAgent(ctx,config);
  const agentLabel=reviewAgentLabel(reviewAgentId||'');
  const agent=reviewAgentId?ctx.agents[reviewAgentId]:null;
  assert(agent,reviewAgentId?`未配置 ${agentLabel} 执行器，无法把审片意见交给本机 ${agentLabel}`:'未配置审片返修执行器');
  assertProductionGate(project,stage);
  job.reviewAgent=reviewAgentId;
   const cwd=projectDir;
  const files=ctx.reviewCodeFiles(cwd,scene.id);
  const images:string[]=[];
  let originalFramePath='';
  if(note.markedImage){const file=path.join(projectDir,note.markedImage);if(existsSync(file))images.push(file)}
  if(note.originalImage){const file=path.join(projectDir,note.originalImage);if(existsSync(file)){images.push(file);originalFramePath=file}}
  const timing=`${(scene.startFrame/(priorArtifact.fps||30)).toFixed(2)}–${((scene.startFrame+scene.durationFrames)/(priorArtifact.fps||30)).toFixed(2)} 秒`;
  const isTimeline=Boolean(priorArtifact.timeline);
  const scope=note.scope==='global'?'global':'shot';
  const globalScope=scope==='global';
  const nowText=note.timeSeconds!==undefined?Number(note.timeSeconds).toFixed(2):'';
  const replyAuthor=(from:string)=>from==='user'?'用户补充':reviewAgentLabel(from);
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
- 本镜实际画面须引用/展示这些素材：scenes[].assets 与实现代码中保留这些素材路径，回复中说明每个素材用在了哪里；只在 design 里写素材名或用占位图不视为已使用。视频/音频可按镜头时长截取片段；文件引用保持可构建/可渲染。其他镜头保持原样。\n`;
  }
  let motionCardSection='';
  if(motionCard){
   const motionSkill=ctx.skills?.[motionCard.skill];
   let cardRoot='';
   if(typeof motionSkill?.locate==='function'){try{cardRoot=await motionSkill.locate()}catch{}}
   else if(typeof motionSkill?.root==='string')cardRoot=motionSkill.root;
   const cardSource=motionCard.source?(cardRoot?path.resolve(cardRoot,motionCard.source):motionCard.source):'';
   motionCardSection=`\n## 指定套用动效卡
- 用户要求这一镜套用 Skill 动效卡：${motionCard.name||motionCard.id}（${motionCard.skill} / ${motionCard.id}）
- 分类：${motionCard.category||'未分类'}
- 卡片说明：${compact(motionCard.description,240)||'（无）'}
- 卡片源码：${cardSource||'（Skill 未提供源码路径，可按 Skill 文档查找该卡）'}（只读参考，不修改 Skill 目录）
- 必须真实套用这张卡：卡片效果落到镜头 ${scene.id} 的实际画面中（用本镜口播、画面与素材填充参数），并在本镜 scene.motionRefs 中记录卡片 ID「${motionCard.id}」；只在 design 里写卡名不视为已套用。若当前渲染路径不兼容，如实说明缺口。其他镜头保持原样。\n`;
  }
  const pictureLines=[];
  if(images.length){
   const markedPath=note.markedImage?path.join(projectDir,note.markedImage):'';
   pictureLines.push(`- 附图：${images.join('、')}${note.markedImage&&existsSync(markedPath)?'（第一张是用户画了红圈/箭头的标注图，红圈箭头不是画面内容）':''}${originalFramePath?`；其中 ${originalFramePath} 是同一帧未画圈的原图`:''}`);
  }else pictureLines.push('- 附图：（无）');
  const scopeLine=globalScope
   ? `- 范围：用户勾选了「全片同类都改」：其他镜头如果有同样问题一并修改，并在回复里列出改了哪些镜头；镜头数量、顺序、起止时间与时长保持不变。`
   : `- 范围：只修改镜头 ${scene.id} 相关的源码或数据；其他镜头的内容、顺序、时长与素材保持原样。`;
  const prompt=`## 本轮审片意见
- 编号 ${note.id}，镜头 ${scene.id}（${timing}），用户停在成片 ${nowText} 秒（第 ${note.frame??'?'} 帧）。
${scopeLine}
- 意见原话：${note.text||'（用户只画了圈注，没有写字，请打开标注图判断哪里要改）'}
${replies?`- 往返记录：\n${replies}\n`:''}- 这一镜的口播：${scene.narration||'（无口播）'}
- 这一镜的画面设计：${scene.design||'（无）'}
${pictureLines.join('\n')}
- 当前渲染路径：${isTimeline?'共享时间轴引擎（数据来自 storyboard.json / timeline.json）':'Skill 原生 Remotion 工程'}
${motionCardSection}${assetSection}## 相关工程文件
- 项目工作目录：${cwd}
- 检测到的相关文件：${files.length?files.map((file:any)=>file.path).join('、'):'（未自动找到，请只在这些数据文件中定位该镜：storyboard.json / timeline.json 或源码目录）'}
## 交审
- 按用户反馈修改；Skill 自检工具可照常使用。
- 保持可渲染的原生工程，平台会保存版本和重渲本次修改。
- 不改 review/ 版本记录（平台保存）。
${priorArtifact.nmt?'现有作品是 NMT：保留真实入口索引，按本轮范围修改 HTML/声音；共享文件变动需说明受影响镜头。':''}
- 简述实际修改和仍待确认的内容。`;
  const sessionId=job.sessionId||(project.agentSession?.agent===agent.id&&project.agentSession?.skill===config.skill?project.agentSession.sessionId:undefined);
  const task={id:job.id,sessionId,stage:'review-repair',sceneId:scene.id,brief:project.brief,model:config.model,projectTitle:project.title,engine:priorArtifact.nmt?'nmt':isTimeline?'timeline':'native',note:{id:note.id,text:note.text,timeSeconds:note.timeSeconds,frame:note.frame,scope,agent:reviewAgentId,markedImage:note.markedImage||null,originalImage:note.originalImage||null,assets:noteAssets},motionCard,scene:{id:scene.id,narration:scene.narration,design:scene.design},images,script:ctx.scriptFor(project)};
  const stageAtNow=new Date().toISOString();
  note.assignee=reviewAgentId;note.owner=agentLabel;note.progressStage=`${agentLabel} 改代码中`;note.stageAt=stageAtNow;note.claimedAt||=stageAtNow;note.eta=new Date(Date.now()+15*60000).toISOString();
  note.log.push({at:stageAtNow,stage:`${agentLabel} 改代码中`,owner:agentLabel});
  note.updatedAt=stageAtNow;
  ctx.store.save(project);
  onLog(`[审片返修] 交给本机审片执行器（${reviewAgentId}）：${note.id} · 镜头 ${scene.id} · ${note.text||'圈注'}${globalScope?' · 全片同类':''}${motionCard?` · 动效卡 ${motionCard.name||motionCard.id}`:''}${noteAssets.length?` · 素材 ${noteAssets.map((asset:any)=>asset.name||asset.relativePath).join('、')}`:''}\n`);
  const reviewReadDirs:string[]=[];
  for(const skillId of new Set([motionCard?.skill].filter(id=>id&&id!==config.skill))){
   const adapter=ctx.skills?.[skillId as string];
   if(typeof adapter?.readDirs==='function'){try{reviewReadDirs.push(...await adapter.readDirs())}catch{}}
  }
  const preReviewFiles=ctx.reviewMutableFiles(cwd);
  review.baseScenes||={};
  const snapshotBaseScene=(targetScene:any)=>{
   if(review.baseScenes[targetScene.id])return;
   const priorTimelineScene=priorArtifact.timeline?.scenes?.find((item:any)=>item.id===targetScene.id)||null;
   review.baseScenes[targetScene.id]={scene:JSON.parse(JSON.stringify(targetScene)),timelineScene:priorTimelineScene?JSON.parse(JSON.stringify(priorTimelineScene)):null};
  };
  if(globalScope)for(const item of priorArtifact.scenes)snapshotBaseScene(item);
  else snapshotBaseScene(scene);
  const preSnapshots=priorArtifact.nmt?await sceneContentHashes(cwd,priorArtifact):null;
  const agentResult=await executeCreativeRevision({ctx,project,job,cwd,projectDir,onLog,note,extraPrompt:prompt,taskFields:task,additionalReadDirs:reviewReadDirs});
  if(ctx.abort.signal.aborted)throw new Error('用户取消');
  const summary=String(agentResult?.summary||'').trim();
  if(summary){note.replies.push({from:reviewAgentId,text:summary,at:new Date().toISOString()});onLog(`[审片返修] ${agentLabel}：${summary}\n`)}
  if(agentResult?.interaction){
   const asked=ctx.pauseForInteraction(project,job,agentResult.interaction,agentResult.sessionId);
   if(asked){
    const at=new Date().toISOString();
    note.progressStage=`${agentLabel} 有问题需要你确认`;note.stageAt=at;note.eta=null;note.doneAt=null;note.updatedAt=at;
    note.log.push({at,stage:`${agentLabel} 提交了需要你确认的问题`,owner:agentLabel});
    ctx.store.save(project);
    onLog(`[审片返修] ${agentLabel} 请求用户确认，已暂停等待回答\n`);
    return;
   }
  }
  const renderStartAt=new Date().toISOString();
  note.progressStage='重渲中';note.stageAt=renderStartAt;note.eta=null;note.updatedAt=renderStartAt;
  note.log.push({at:renderStartAt,stage:'重渲中',owner:agentLabel});
  ctx.store.save(project);
  const collected=await collectArtifact({ctx,project,cwd,job});
  if(recipeApplies(project))await enforceRecipeSelfCheck({ctx,project,prepared:collected.prepared,job,stage:'production',cwd,artifactInfo:collected,allowPlatformReport:true});
  const {manifest,artifact,quality}=collected;
  collected.prepared.primarySkill?.validateOutput?.(artifact,stage);
  // The repair Agent follows the Skill and the user's note. Structural side
  // effects (other scenes, durations, unapplied requests) are reported on the
  // note as review hints; they never fail the contribution outright.
  const repairHints:string[]=[];
  const aspectNote=aspectWarning(project.aspect,artifact);
  if(aspectNote)repairHints.push(aspectNote);
  const structureOf=(value:any)=>(value.scenes||[]).map((item:any)=>({id:item.id,startFrame:item.startFrame,durationFrames:item.durationFrames}));
  if(globalScope&&hash(structureOf(artifact))!==hash(structureOf(priorArtifact)))repairHints.push('全片同类返修改变了镜头顺序、起止时间或时长，请在审核时确认');
  if(!globalScope){
   try{sameOtherScenes(artifact,priorArtifact,scene.id)}
   catch(error:any){repairHints.push(error.message+'；其他镜头发生的变化已保留在版本快照中，请在审核时确认')}
  }
  let afterScene=artifact.scenes.find((item:any)=>item.id===scene.id);
  if(!afterScene){
   // Keep the user's note working: the repaired film is still recorded, the
   // target shot is matched by order when its id changed.
   afterScene=artifact.scenes.find((item:any)=>item.id===note.sceneId)||artifact.scenes[0];
   if(afterScene)repairHints.push(`返修后镜头 id 由 ${scene.id} 变为 ${afterScene.id}，已按实际镜头记录版本`);
  }
  if(afterScene&&(afterScene.startFrame!==scene.startFrame||afterScene.durationFrames!==scene.durationFrames))repairHints.push(globalScope?'返修改变了镜头的起止时间或时长，请在审核时确认':'该镜起止时间或时长已变化，请在审核时确认');
  // Report when user-requested assets or motion card did not land in this shot.
  if(afterScene&&(noteAssets.length||motionCard)){
   const normalizedAsset=(value:any)=>String(value||'').replace(/^public\/assets\//,'').replace(/^assets\//,'').replace(/^\/+/, '');
   let targetContext=JSON.stringify(afterScene);
   const targetTimeline=artifact.timeline?.scenes?.find((item:any)=>item.id===scene.id);
   if(targetTimeline)targetContext+='\n'+JSON.stringify(targetTimeline);
   const skipped=new Set(['asset-manifest.json','approved-storyboard.json','approved-plan.json','creative-plan.json','creative-script.json','motion-registry.json','studio-artifacts.json','render-manifest.json']);
   for(const file of ctx.reviewCodeFiles(cwd,scene.id)){
    if(skipped.has(path.basename(file.path)))continue;
    try{const content=readFileSync(file.absolute,'utf8');if(content.length<400000)targetContext+='\n'+content}catch{}
   }
   const unusedAssets=noteAssets.filter((asset:any)=>{const rel=normalizedAsset(asset.relativePath),base=path.basename(asset.relativePath);return !targetContext.includes(asset.relativePath)&&!targetContext.includes(rel)&&!(base.length>=5&&targetContext.includes(base))});
   if(unusedAssets.length)repairHints.push('返修产物未引用所选素材：'+unusedAssets.map((asset:any)=>asset.relativePath).join('、'));
   if(motionCard){
    const refs=(afterScene.motionRefs||[]).map((ref:any)=>typeof ref==='string'?ref:ref?.id);
    const used=refs.includes(motionCard.id)||targetContext.includes(motionCard.id)||(motionCard.name&&targetContext.includes(motionCard.name));
    if(!used)repairHints.push('返修产物未登记所选动效卡：'+(motionCard.name||motionCard.id));
   }
  }
  if(priorArtifact.timeline&&artifact.timeline){
   const beforeScenes=priorArtifact.timeline.scenes,afterScenes=artifact.timeline.scenes;
   if(!(beforeScenes.length===afterScenes.length&&beforeScenes.every((item:any,index:number)=>item.id===afterScenes[index]?.id)))repairHints.push('单镜返修改变了时间轴镜头数量或顺序，请在审核时确认');
   if(!globalScope)for(const item of beforeScenes)if(item.id!==scene.id){const changed=afterScenes.find((next:any)=>next.id===item.id);if(!changed||hash(item)!==hash(changed))repairHints.push('单镜返修同时改动了其他镜头的画面数据：'+item.id)}
  }
  const versions=review.versions[scene.id]||(review.versions[scene.id]=[]);
  const versionNumber=versions.length+1;
  const versionId=`V${String(versionNumber).padStart(3,'0')}`;
  const safeScene=scene.id.replace(/[^a-zA-Z0-9._-]/g,'_');
  const clipRelative=afterScene?`review/versions/${safeScene.replace(scene.id,afterScene.id.replace(/[^a-zA-Z0-9._-]/g,'_'))}/${versionId}.mp4`:`review/versions/${safeScene}/${versionId}.mp4`;
  const clipFile=path.join(projectDir,clipRelative);
  await mkdir(path.dirname(clipFile),{recursive:true});
  const affected=new Set<string>([scene.id]);
  const postFiles=ctx.reviewMutableFiles(cwd);
  const modified=[...new Set([...preReviewFiles.keys(),...postFiles.keys()])].filter((file:any)=>preReviewFiles.get(file)!==postFiles.get(file));
  if(artifact.nmt&&preSnapshots)for(const id of changedMaterialScenes(preSnapshots,await sceneContentHashes(cwd,artifact)))affected.add(id);
  else if(globalScope||modified.some((file:any)=>!String(file).includes(scene.id)&&!['storyboard.json','artifact.json','studio-artifacts.json','timeline.json'].includes(String(file))))for(const item of artifact.scenes)affected.add(item.id);
  for(const item of artifact.scenes){const before=priorArtifact.scenes.find((s:any)=>s.id===item.id);if(!before||hash(before)!==hash(item))affected.add(item.id)}
  const affectedScenes=[...affected];
  if(affectedScenes.length>1)repairHints.push('实际依赖影响多个镜头：'+affectedScenes.join('、'));
  let clipAvailable=false;
  if(typeof ctx.renderer.renderScene==='function'&&artifact.renderEngine!=='comp'&&afterScene){
   for(const id of affectedScenes){
    const target=id===afterScene.id?clipFile:path.join(projectDir,'review','versions',id.replace(/[^a-zA-Z0-9._-]/g,'_'),versionId+'.mp4');
    await mkdir(path.dirname(target),{recursive:true});
    try{await ctx.renderer.renderScene(cwd,artifact,target,{sceneId:id,quality:'preview',signal:ctx.abort.signal});if(target===clipFile)clipAvailable=existsSync(target)}
    catch(error:any){if(ctx.abort.signal.aborted)throw error;repairHints.push('受影响镜头 '+id+' 的预览未生成：'+error.message)}
   }
  }
  if(ctx.abort.signal.aborted)throw new Error('用户取消');
  if(recipeApplies(project)&&clipAvailable&&afterScene){
   try{
    const {runRecipeMediaQa}=await import('../qa/recipe-media.ts');
    const qaArtifact={...artifact,scenes:[afterScene],requireAudio:false};
    const media=await runRecipeMediaQa({video:clipFile,artifact:qaArtifact,manifest,outputDir:path.join(projectDir,'.studio','qa',job.id+'-clip')});
    quality.mediaQa={...media,frames:undefined};
    if(media.warnings.length)repairHints.push('返修镜头机检提示：'+media.warnings.slice(0,6).join('；'));
    if(job.recipe?.steps?.length)markRecipeNode(ctx,job,'review',media.ok?'done':'done',media.ok?'返修镜头机检通过':`返修镜头机检仍有提示：${media.warnings.slice(0,2).join('；')}`);
   }catch(error:any){repairHints.push('返修镜头机检未完成：'+error.message)}
  }
  const newJobId=job.id;
  const live=job.livePreview?.snapshotJobId===job.id&&previewMatchesManifest(job.livePreview,manifest)?job.livePreview:null;
  const hashInput=revisionHashInput({project,planDecision:project.revisions?.plan?.plan||null,sourceDigest:sourceDigestOf(manifest),previewDigest:previewDigestOf(live),mediaConfig:{fps:artifact.fps,width:artifact.width,height:artifact.height}});
  const newRevision={...revision,artifactManifest:manifest,artifactAdapterId:manifest.adapterId,artifact,cwd,quality,jobId:newJobId,hash:revisionHashV2(hashInput),hashVersion:CURRENT_HASH_VERSION,hashInput,sourceDigest:hashInput.sourceDigest,previewDigest:hashInput.previewDigest,createdAt:new Date().toISOString(),livePreview:live,reviewVerified:Boolean(live),previewStale:!live,reviewRepair:{noteId:note.id,sceneId:scene.id,versionId,clipFile:clipAvailable?clipRelative:null,affectedScenes,at:new Date().toISOString()}};
  // No copy of the previous film under the new version ID. Preserve its
  // historical revision; the current one must be verified before approval.
  newRevision.draft={...(newRevision.draft||{}),preview:null,livePreview:live,playerUrl:live?.url||null};
  project.revisionHistory||=[];project.revisionHistory.push({stage,revision});
  project.revisions[stage]=newRevision;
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
  const postReviewFiles=ctx.reviewMutableFiles(cwd);
  const changes=ctx.saveVersionChanges(projectDir,scene.id,versionId,preReviewFiles,postReviewFiles);
  if(repairHints.length){note.hints=[...new Set([...(note.hints||[]),...repairHints])];note.log.push({at:new Date().toISOString(),stage:'返修提示：'+repairHints.join('；'),owner:agentLabel})}
  const recordScene=afterScene||{id:scene.id,startFrame:scene.startFrame,durationFrames:scene.durationFrames,design:scene.design};
  const afterTimelineScene=artifact.timeline?.scenes?.find((item:any)=>item.id===scene.id)||null;
  const globalScenes:Record<string,any>|null=(globalScope||affectedScenes.length>1)?Object.fromEntries(artifact.scenes.map((item:any)=>[item.id,JSON.parse(JSON.stringify(item))])):null;
  const globalTimelineScenes:Record<string,any>|null=(globalScope||affectedScenes.length>1)&&artifact.timeline?.scenes?Object.fromEntries(artifact.timeline.scenes.map((item:any)=>[item.id,JSON.parse(JSON.stringify(item))])):null;
  const versionRecord={id:versionId,version:versionNumber,noteId:note.id,sceneId:scene.id,file:clipAvailable?clipRelative:null,affectedScenes,revisionJobId:newJobId,previousJobId:revision.jobId,jobId:job.id,agent:reviewAgentId,scope,assignee:reviewAgentId,backups,artifactHash:newRevision.hash,sceneHash:hash(recordScene),startFrame:recordScene.startFrame,durationFrames:recordScene.durationFrames,fps:artifact.fps,width:artifact.width,height:artifact.height,createdAt:new Date().toISOString(),status:'待看',noteText:note.text,motionCard:note.motionCard||null,assets:note.assets||[],timeSeconds:note.timeSeconds,frame:note.frame,markedImage:note.markedImage||null,originalImage:note.originalImage||null,summary,sceneSnapshot:JSON.parse(JSON.stringify(recordScene)),timelineScene:afterTimelineScene?JSON.parse(JSON.stringify(afterTimelineScene)):null,...(globalScenes?{globalScenes}:{}),...(globalTimelineScenes?{globalTimelineScenes}:{}),changes};
  versions.push(versionRecord);
  review.currentVersions||={};review.currentVersions[scene.id]=versionId;
  const doneAt=new Date().toISOString();
  note.status='待看';note.updatedAt=doneAt;note.progressStage=`已更新 ${affectedScenes.length} 个受影响镜头 ${versionId}，等待人工复核`;note.stageAt=doneAt;note.eta=null;note.doneAt=doneAt;note.owner=agentLabel;note.assignee=reviewAgentId;note.versions.push(versionId);
  note.log.push({at:doneAt,stage:note.progressStage,owner:agentLabel});
  ctx.invalidate(project,stage);
  delete project.outputJob;
  if(stage==='storyboard'){ctx.openCheckpoint(project,'storyboard');setState(project,'PRODUCTION',x=>ctx.store.save(x))}
  else{ctx.openCheckpoint(project,'delivery');setState(project,'DELIVERY_REVIEW',x=>ctx.store.save(x))}
  await ctx.syncWorkspace(projectDir,project,onLog);
  if(job.recipe?.steps?.length){markRecipeNode(ctx,job,'code','done','返修产物已收集');markRecipeNode(ctx,job,'render','done','受影响镜头已重渲');markRecipeNode(ctx,job,'review','done','返修版本已记录');markRecipeNode(ctx,job,'deliver','done','等待人工复核')}
  job.reviewResult={noteId:note.id,sceneId:scene.id,versionId,clipFile:clipRelative,revisionJobId:newJobId,agent:reviewAgentId};
}
