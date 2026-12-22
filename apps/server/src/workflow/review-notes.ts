import {mkdir,writeFile,readFile} from 'node:fs/promises';
import path from 'node:path';
import {existsSync,statSync,readdirSync,readFileSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {relativeAssetPath} from '../../../../packages/shared/src/assets.ts';
import {assert,aspectWarning} from '../../../../packages/shared/src/contracts.ts';
import {resolveReviewMotionCard} from './motion-cards.ts';
import {setState} from './transitions.ts';
import {buildTimelineProject} from '../artifacts/timeline.ts';
import {ensureNativePublicAssets} from './native-public.ts';
import {reviewAgentLabel,isRegisteredAgent,defaultReviewAgent} from './agent-view.ts';
import {sourceDigestOf,revisionHashV2,CURRENT_HASH_VERSION} from './revision-hash.ts';
import {randomUUID} from 'node:crypto';

// Review desk: annotations, version history, rollback, single-scene preview
// versions, code-file discovery and review pipeline status.

export function initReview(_ctx:any, project:any){
  project.review||={notes:[],versions:{},noteSeq:0};
  project.review.notes||=[];
  project.review.versions||={};
  project.review.currentVersions||={};
  project.review.baseScenes||={};
  return project.review;
}

export function sanitizeReviewShapes(_ctx:any, input:any){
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

export async function createReviewNote(ctx:any, id:string,input:any={}){
  const project=ctx.store.get(id),review=ctx.initReview(project);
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
  const resolvedCard=await resolveReviewMotionCard(project,ctx.skills,input.motionCard);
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
   const file=path.join(ctx.projectDirFor(project),markedImage);
   await mkdir(path.dirname(file),{recursive:true});await writeFile(file,markedData.buffer);
  }
  if(originalData){
   originalImage=`review/notes/${noteId}/frame.${originalData.ext}`;
   const file=path.join(ctx.projectDirFor(project),originalImage);
   await mkdir(path.dirname(file),{recursive:true});await writeFile(file,originalData.buffer);
  }
  const now=new Date().toISOString();
  const shapes=ctx.sanitizeReviewShapes(input.shapes);
  const scope=input.scope==='global'?'global':'shot';
  const status=input.status==='再改'?'再改':'待处理';
  const requestedAssignee=String(input.assignee??input.agent??input.to??'manual');
  const assignee=isRegisteredAgent(ctx,requestedAssignee)?requestedAssignee:'manual';
  const note={id:noteId,sceneId,stage,text:noteText,motionCard,assets:noteAssets,frame:numericFrame,timeSeconds,markedImage,originalImage,shapes,scope,status,assignee,owner:null,progressStage:null,stageAt:now,claimedAt:null,doneAt:null,eta:null,createdAt:now,updatedAt:now,versions:[],replies:[],log:[{at:now,stage:status==='再改'?'人工要求再改':'已创建审片意见',owner:'用户'}]};
  review.notes.push(note);
  ctx.store.save(project);
  return note;
}

export function dispatchReviewNote(ctx:any, id:string,noteId:string,agentId?:string){
  return ctx.store.transaction(()=>{
   const project=ctx.store.get(id),review=ctx.initReview(project);
   const note=review.notes.find((item:any)=>item.id===noteId);
   assert(note,'审片意见不存在');
   const config=project.config[note.stage]||project.config.production||project.config.storyboard||{};
   const requested=typeof agentId==='string'&&agentId.trim()?agentId.trim():(isRegisteredAgent(ctx,note.assignee)?note.assignee:null)||defaultReviewAgent(ctx,config);
   const reviewAgentId=requested==='manual'?defaultReviewAgent(ctx,config):requested;
   const agentLabel=reviewAgentLabel(reviewAgentId||'');
   assert(note.status!=='改中',`这条意见正在由 ${note.owner||agentLabel} 修改`);
   assert(!ctx.store.jobs(id).some((job:any)=>['queued','running'].includes(job.status)),`已有任务正在执行，请等待完成后再交给 ${agentLabel}`);
   const stage=note.stage,revision=project.revisions[stage];
   assert(revision?.artifact?.scenes?.some((item:any)=>item.id===note.sceneId),'对应镜头产物已变化，请刷新页面');
   const previousStatus=project.status;
   delete project.outputJob;
   if(revision.artifact?.renderEngine==='comp'){
    // A continuous comp film cannot be re-rendered per beat: the note becomes
    // a whole-film production revision that the platform renders again.
    const noteText=[String(note.text||'').trim(),note.timeSeconds!==undefined?`（约 ${Number(note.timeSeconds).toFixed(2)} 秒 / 节拍 ${note.sceneId}）`:''].filter(Boolean).join(' ');
    project.feedback.push({stage:'production',text:noteText||'按审片意见修改整片',sceneId:null,visualNotes:'',assets:[],at:new Date().toISOString()});
    ctx.invalidate(project,'production');
    if(['COMPLETED','DELIVERY_REVIEW','PRODUCTION','DELIVERING'].includes(project.status))project.status='REVISION_REQUIRED';
    const job=ctx.enqueue(project,'production',{noteId:note.id,previousStatus,repairOnly:false});
    const now=new Date().toISOString();
    note.status='改中';note.assignee=reviewAgentId;note.owner=agentLabel;note.updatedAt=now;note.jobId=job.id;
    note.progressStage='排队等待整片返修';note.stageAt=now;note.claimedAt=now;note.doneAt=null;note.eta=null;
    note.log.push({at:now,stage:`交给本机 ${agentLabel}，整片返修排队等待`,owner:agentLabel});
    ctx.store.save(project);
    return note;
   }
   if(stage==='storyboard'){
    if(project.revisions.production){project.revisionHistory||=[];project.revisionHistory.push({stage:'production',revision:project.revisions.production});delete project.revisions.production}
    ctx.invalidate(project,'storyboard');
   }else ctx.invalidate(project,stage);
   if(['COMPLETED','DELIVERY_REVIEW','PRODUCTION'].includes(project.status))project.status='REVISION_REQUIRED';
   const job=ctx.enqueue(project,'review-repair',{noteId:note.id,sceneId:note.sceneId,reviewStage:stage,previousStatus,reviewAgent:reviewAgentId});
   const now=new Date().toISOString();
   note.status='改中';note.assignee=reviewAgentId;note.owner=agentLabel;note.updatedAt=now;note.jobId=job.id;
   note.progressStage='排队等待';note.stageAt=now;note.claimedAt=now;note.doneAt=null;note.eta=null;
   note.log.push({at:now,stage:`交给本机 ${agentLabel}，排队等待`,owner:agentLabel});
   ctx.store.save(project);
   return note;
  });
}

export function respondReviewNote(ctx:any, id:string,noteId:string,action:string,text=''){
  return ctx.store.transaction(()=>{
   const project=ctx.store.get(id),review=ctx.initReview(project),note=review.notes.find((item:any)=>item.id===noteId);
   assert(note,'审片意见不存在');
   assert(!ctx.store.jobs(id).some((job:any)=>['queued','running'].includes(job.status)),'有任务正在执行，请等待完成后再处理意见');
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
   note.updatedAt=now;ctx.store.save(project);
   return note;
  });
}

export function setReviewShotStatus(ctx:any, id:string,sceneId:string,input:any={}){
  return ctx.store.transaction(()=>{
   const project=ctx.store.get(id),review=ctx.initReview(project);
   assert(!ctx.store.jobs(id).some((job:any)=>['queued','running'].includes(job.status)),'有任务正在执行，请等待完成后再处理镜头状态');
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
     review.notes.push({id:noteId,sceneId,stage,text,frame,timeSeconds,markedImage:null,originalImage:null,shapes:[],scope:'shot',status:'再改',assignee:isRegisteredAgent(ctx,String(input.assignee||''))?String(input.assignee):'manual',owner:null,progressStage:'人工要求再改',stageAt:now,claimedAt:null,doneAt:null,eta:null,createdAt:now,updatedAt:now,versions:[],replies:[],log:[{at:now,stage:'人工要求再改',owner:'用户'}]});
    }else{
     for(const note of review.notes)if(note.sceneId===sceneId&&note.status==='待看')note.status='再改';
    }
    review.shotStatus[sceneId]={status:'待改',at:now};
   }
   ctx.store.save(project);
   return {shotStatus:review.shotStatus,notes:review.notes};
  });
}

export function refreshPreview(ctx:any, id:string,input:any={}){
  return ctx.store.transaction(()=>{
   const project=ctx.store.get(id);
   const stage=input.stage||(project.revisions.production?'production':project.revisions.storyboard?'storyboard':'');
   const revision=project.revisions[stage];
   assert(revision?.artifact,'当前没有可刷新整片预览的版本');
   assert(!ctx.store.jobs(id).some((job:any)=>['queued','running'].includes(job.status)),'已有任务正在执行，请等待完成后再刷新预览');
   return ctx.enqueue(project,'preview-refresh',{reviewStage:stage,previousStatus:project.status});
  });
}

export function rollbackReviewVersion(ctx:any, id:string,sceneId:string,versionId:string){
  return ctx.store.transaction(()=>{
   const project=ctx.store.get(id),review=ctx.initReview(project);
   assert(!ctx.store.jobs(id).some((job:any)=>['queued','running'].includes(job.status)),'已有任务正在执行，请等待完成后再回退版本');
   const stage=project.revisions.production?'production':project.revisions.storyboard?'storyboard':'';
   const revision=project.revisions[stage];
   assert(revision,'当前没有可回退的版本');
   const versions=review.versions?.[sceneId]||[];
   const version=versions.find((item:any)=>item.id===versionId);
   assert(version,'镜头版本不存在');
   assert(versions.filter((item:any)=>item.status!=='已回退').at(-1)?.id===versionId,'只能回退当前最新的镜头版本');
   assert(version.revisionJobId===revision.jobId||revision.reviewRepair?.versionId===versionId&&revision.reviewRepair?.sceneId===sceneId,'当前工程已变化，只能回退当前最新版本对应的镜头版本');
   assert(Array.isArray(version.backups)&&version.backups.length,'该版本没有可用的源码备份，无法自动回退');
   const base=path.resolve(ctx.projectDirFor(project));
   for(const item of version.backups){
    const backupFile=path.resolve(base,item.backup),targetFile=path.resolve(base,item.target);
    assert(backupFile.startsWith(base+path.sep)&&targetFile.startsWith(base+path.sep),'回退备份路径越界');
    assert(existsSync(backupFile),'回退备份文件不存在：'+item.backup);
    mkdirSync(path.dirname(targetFile),{recursive:true});
    writeFileSync(targetFile,readFileSync(backupFile));
   }
   const history=project.revisionHistory||[];
   let index=-1;
   for(let i=history.length-1;i>=0;i--)if(history[i].stage===stage&&history[i].revision?.jobId===version.previousJobId){index=i;break}
   assert(index>=0,'找不到返修前的整片版本');
   const restored=history[index].revision;
   project.revisionHistory.push({stage,revision});
   project.revisions[stage]=restored;
   const now=new Date().toISOString();
   version.status='已回退';version.rolledBackAt=now;
   const note=review.notes.find((item:any)=>item.id===version.noteId);
   if(note){note.status='再改';note.updatedAt=now;note.log.push({at:now,stage:`已回退镜头版本 ${versionId} 到返修前`,owner:'用户'})}
   review.shotStatus||={};review.shotStatus[sceneId]={status:'待改',at:now};
   review.currentVersions||={};review.currentVersions[sceneId]='base';
   delete project.outputJob;
   ctx.invalidate(project,stage);
   if(stage==='storyboard'){ctx.openCheckpoint(project,'storyboard');setState(project,'PRODUCTION',x=>ctx.store.save(x))}
   else{ctx.openCheckpoint(project,'delivery');setState(project,'DELIVERY_REVIEW',x=>ctx.store.save(x))}
   ctx.store.save(project);
   return {versions,notes:review.notes,revision:project.revisions[stage]};
  });
}

export function reviewMutableFiles(_ctx:any, cwd:string){
  const skip=new Set(['node_modules','.git','public','previews','output','workspace','player','.studio','.studio-render','review','.runtime','.studio-tmp','.studio-home']);
  const injected=new Set(['asset-manifest.json','agent-transcript.log','approved-plan.json','approved-storyboard.json','creative-plan.json','creative-script.json','plan.json','motion-registry.json','asset-finder.mjs','.asset-finder.json','found-assets.json','page-capture.mjs','sfx-source.py','manifest.json','render-manifest.json']);
  const exts=new Set(['.ts','.tsx','.js','.jsx','.cjs','.mjs','.json','.md','.css','.html','.txt']);
  const files=new Map<string,string>();
  const walk=(relative:string)=>{
   let entries:any[]=[];try{entries=readdirSync(path.join(cwd,relative),{withFileTypes:true})}catch{return}
   for(const entry of entries){
    if(skip.has(entry.name))continue;
    const child=relative?path.join(relative,entry.name):entry.name;
    if(child==='skills_producer/context'||child==='ai_runtime')continue;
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

export function saveVersionChanges(_ctx:any, projectDir:string,sceneId:string,versionId:string,pre:Map<string,string>,post:Map<string,string>){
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

export function restoreSceneVersionFiles(_ctx:any, projectDir:string,cwd:string,_sceneId:string,targetId:string,versions:any[],skipPaths:Set<string>){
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

export async function setReviewVersion(ctx:any, id:string,sceneId:string,versionId:string){
  const project=ctx.store.get(id),review=ctx.initReview(project);
  assert(!ctx.store.jobs(id).some((job:any)=>['queued','running'].includes(job.status)),'已有任务正在执行，请等待完成后再切换镜头版本');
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
  const cwd=revision.cwd||ctx.projectDirFor(project),projectDir=ctx.projectDirFor(project);
  const storyboardFile=await ctx.storyboardFilePath(cwd);
  const storyboardRelative=path.relative(cwd,storyboardFile).replace(/\\/g,'/');
  const timelineRelative=existsSync(path.join(cwd,'timeline.json'))?'timeline.json':null;
  const skipPaths=new Set([storyboardRelative,...(timelineRelative?[timelineRelative]:[])].filter(Boolean));
  ctx.restoreSceneVersionFiles(projectDir,cwd,sceneId,versionId,versions,skipPaths);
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
  const collector=ctx.artifacts[config.artifact];
  const manifest=await collector.collect(cwd,stage).catch((error:any)=>{throw new Error('切换版本后产物无法读取：'+error.message)});
  manifest.adapterId=config.artifact;
  const artifact=manifest.storyboard;
  if(!artifact.narrationAsset&&project.revisions.plan?.plan?.understanding?.narrationAsset)artifact.narrationAsset=project.revisions.plan.plan.understanding.narrationAsset;
  if(manifest.engine==='timeline'||revision.artifact.timeline){
   const timelineProject=await buildTimelineProject({cwd,storyboard:artifact,assetManifest:project.assetManifest}).catch((error:any)=>{throw new Error('切换版本后时间轴编译失败：'+error.message)});
   artifact.timeline=timelineProject.timeline;artifact.renderEngine='timeline';artifact.timelineWarnings=timelineProject.warnings;artifact.placeholderScenes=timelineProject.placeholderScenes;
  }else if(manifest.engine==='nmt'){artifact.renderEngine='nmt';artifact.nmt=manifest.nmt}
  else artifact.renderEngine='native';
  artifact.source=manifest.source;artifact.previewPath=manifest.preview;artifact.requireAudio=Boolean(artifact.narrationAsset);
  const skill=ctx.skills[config.skill];
  if(typeof skill?.validateOutput==='function')skill.validateOutput(artifact,stage);
  const aspectNote=aspectWarning(project.aspect,artifact);
  if(aspectNote)artifact.reviewWarnings=[...new Set([...(artifact.reviewWarnings||[]),aspectNote])];
  assert(await collector.verify(manifest),'切换版本的源文件无法核验');
  const hashInput={planDecision:project.revisions?.plan?.plan||null,script:project.script||null,sourceDigest:sourceDigestOf(manifest),previewDigest:null,skillIds:project.config?.creation?.skillIds||[],brief:project.brief||'',referenceHash:project.referenceBreakdown?.snapshotHash||null,mediaConfig:{fps:artifact.fps,width:artifact.width,height:artifact.height}};
  const newRevision={...revision,artifactManifest:manifest,artifactAdapterId:config.artifact,artifact,jobId:randomUUID(),hashVersion:CURRENT_HASH_VERSION,hashInput,hash:revisionHashV2(hashInput),sourceDigest:hashInput.sourceDigest,previewDigest:null,livePreview:null,reviewVerified:false,previewStale:true,draft:{...(revision.draft||{}),preview:null,playerUrl:null,livePreview:null},reviewRepair:{...(revision.reviewRepair||{}),sceneId,selectedVersionId:versionId,selectedAt:new Date().toISOString()}};
  project.revisionHistory||=[];project.revisionHistory.push({stage,revision});
  project.revisions[stage]=newRevision;
  review.currentVersions[sceneId]=versionId;
  project.review=review;
  ctx.invalidate(project,stage);
  delete project.outputJob;
  if(stage==='storyboard'){ctx.openCheckpoint(project,'storyboard');setState(project,'PRODUCTION',x=>ctx.store.save(x))}
  else{ctx.openCheckpoint(project,'delivery');setState(project,'DELIVERY_REVIEW',x=>ctx.store.save(x))}
  await writeFile(path.join(projectDir,'.studio',stage==='storyboard'?'storyboard.json':'render-manifest.json'),JSON.stringify(newRevision,null,2));
  await ctx.syncWorkspace(projectDir,project,()=>{});
  ctx.store.save(project);
  return {currentVersions:review.currentVersions,versions,notes:review.notes,revision:newRevision};
}

export function syncWorkbench(ctx:any, id:string){
  return ctx.store.transaction(()=>{
   const project=ctx.store.get(id);
   assert(project.status==='DELIVERY_REVIEW','只有成片审核阶段可以同步原生工作台修改');
   assert(ctx.editorFor(project),'当前项目没有原生工作台');
   assert(project.revisions.production?.artifact,'成片尚未生成');
   assert(!ctx.store.jobs(id).some((job:any)=>['queued','running'].includes(job.status)),'已有任务正在执行，请等待完成后再同步工作台修改');
   return ctx.enqueue(project,'workbench-preview',{previousStatus:project.status});
  });
}

export function reviewCodeFiles(_ctx:any, cwd:string,sceneId:string){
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
    if(child==='skills_producer/context'||child==='ai_runtime')continue;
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

export function reviewPipeline(ctx:any, project:any){
  const review=ctx.initReview({...project,review:project.review?JSON.parse(JSON.stringify(project.review)):undefined});
  const stage=project.revisions?.production?'production':project.revisions?.storyboard?'storyboard':'';
  const revision=stage?project.revisions[stage]:null;
  const scenes=revision?.artifact?.scenes||[];
  const cwd=revision?.cwd||ctx.projectDirFor(project),projectDir=ctx.projectDirFor(project);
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
   const sources=ctx.reviewCodeFiles(cwd,scene.id).map((file:any)=>{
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
