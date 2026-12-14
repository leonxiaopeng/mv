import {randomUUID} from 'node:crypto';
import {mkdir,cp,writeFile,readFile,rm} from 'node:fs/promises';
import path from 'node:path';
import {realpathSync,statSync} from 'node:fs';
import {fileHash} from '../artifacts/collector.ts';
import {run} from '../agents/process.ts';
import {relativeAssetPath} from '../../../../packages/shared/src/assets.ts';
import {assert,hash,validatePlan,verifySkillSources} from '../../../../packages/shared/src/contracts.ts';
import {observedReads} from '../agents/reads.ts';
import {requireApproval,planCoverage,samePlan,sameOtherScenes} from './guards.ts';
import {setState,statusForStage,reviewForStage} from './transitions.ts';
import {validateMediaPlan} from '../media/quality.ts';
import {analyzeAssets} from '../media/analyze.ts';
const creativeStages=['plan','storyboard','production'];
export class Workflow {
 store:any;root:string;uploadsRoot:string;agents:any;skills:any;editors:any;renderer:any;prepareWorkspace:any;defaults:any;artifacts:any;busy=false;current:any;abort:any;
 constructor({store,root,agents,skills,editors={},renderer,artifacts={},prepareWorkspace=async(cwd:string)=>{},defaults=null,uploadsRoot=path.resolve(root,'../data/uploads')}){Object.assign(this,{store,root,uploadsRoot,agents,skills,editors,renderer,artifacts,prepareWorkspace,defaults});this.busy=false}
 create(input){
  assert(typeof input.title==='string'&&input.title.trim(),'请填写项目名称');
  assert(typeof input.brief==='string'&&input.brief.trim(),'请填写制作要求');
  const config=input.config||this.defaults||{storyboard:{agent:'codex',skill:'video-talkcraft'},production:{agent:'codex',skill:'video-talkcraft'}};
  // Older projects and configs only name storyboard/production; the plan stage
  // is a creative stage and reuses the storyboard pipeline when unset.
  config.plan ||= config.storyboard || this.defaults?.storyboard;
  for(const stage of creativeStages){
   config[stage].artifact ||= this.defaults?.[stage]?.artifact||this.defaults?.storyboard?.artifact;
   assert(this.agents[config[stage]?.agent]&&this.skills[config[stage]?.skill]&&this.artifacts[config[stage]?.artifact],'未知执行器、Skill 或产物适配器');
  }
  return this.store.save({id:randomUUID(),title:input.title,brief:input.brief,assets:(input.assets||[]).map(a=>({...a,origin:'user_initial'})),sourceFolder:input.sourceFolder||null,config,status:'CREATED',revisions:{},approvals:[],feedback:[],createdAt:new Date().toISOString()});
 }
 enqueue(p,stage,extra:any={}){assert(!this.store.jobs(p.id).some(j=>['queued','running'].includes(j.status)),'已有任务正在执行');const j=this.store.job({id:randomUUID(),project:p.id,stage,...extra,status:'queued',createdAt:new Date().toISOString()});setState(p,statusForStage[stage],x=>this.store.save(x));p.error=null;this.store.save(p);return j}
 start(id){return this.store.transaction(()=>{const p=this.store.get(id);assert(p.status==='CREATED','项目已经开始');return this.enqueue(p,'analysis')})}
 approve(id,stage,expectedHash){return this.store.transaction(()=>{
  const p=this.store.get(id);const r=p.revisions[stage];
  assert(r&&r.hash===expectedHash,'产物版本已变化，请刷新后重新审核');
  const old=p.approvals.find(x=>x.stage===stage&&x.hash===expectedHash);if(old)return p;
  assert(p.status===reviewForStage[stage],'当前阶段不可审批');
  p.approvals.push({stage,hash:r.hash,at:new Date().toISOString()});
  const next={plan:'storyboard',storyboard:'production',production:'export'};
  this.enqueue(p,next[stage],stage==='storyboard'?{sceneId:p.revisions.storyboard.artifact.scenes[0].id}:{});return p;
 })}
 revise(id,stage,feedback,details:any={}){return this.store.transaction(()=>{
  const p=this.store.get(id);
  assert(creativeStages.includes(stage)&&['PLAN_REVIEW','STORYBOARD_REVIEW','FINAL_REVIEW','COMPLETED','FAILED'].includes(p.status),'当前不可返修');
  const sceneId=details.sceneId||null,visualNotes=details.visualNotes?.trim()||'';
  const assets=details.assets||[];
  assert(Array.isArray(assets),'新增素材格式错误');
  assert((typeof feedback==='string'&&feedback.trim())||visualNotes||assets.length,'请填写修改意见或添加素材');
  if(sceneId){assert(stage!=='plan'&&p.revisions[stage]?.artifact?.scenes.some(s=>s.id===sceneId),'所选镜头不存在');}
  const uploadRoot=this.uploadsRoot;
  const known=new Set(p.assets.map(relativeAssetPath));
  for(const asset of assets){const rel=relativeAssetPath(asset);assert(typeof asset.name==='string'&&path.basename(asset.name)===asset.name&&typeof asset.path==='string','新增素材格式错误');assert(!known.has(rel),'重复素材路径：'+rel);known.add(rel);assert(realpathSync(asset.path).startsWith(realpathSync(uploadRoot)+path.sep)&&statSync(asset.path).isFile(),'素材必须通过工作台上传');}
  setState(p,'REVISION_REQUIRED',x=>this.store.save(x));delete p.outputJob;
  p.feedback.push({stage,text:feedback||'',sceneId,visualNotes,assets:assets.map(relativeAssetPath),at:new Date().toISOString()});
  p.assets.push(...assets.map(asset=>({...asset,origin:'user_revision',sceneId,addedAt:new Date().toISOString()})));
  // A revision invalidates its own approval and everything downstream.
  const keep=creativeStages.slice(0,creativeStages.indexOf(stage));
  p.approvals=p.approvals.filter(a=>keep.includes(a.stage));
  if(stage==='plan'){for(const downstream of ['storyboard','production']){if(p.revisions[downstream]){p.revisionHistory||=[];p.revisionHistory.push({stage:downstream,revision:p.revisions[downstream]});delete p.revisions[downstream]}}}
  if(stage==='storyboard'&&p.revisions.production){p.revisionHistory||=[];p.revisionHistory.push({stage:'production',revision:p.revisions.production});delete p.revisions.production}
  return this.enqueue(p,stage,stage==='production'?{sceneId:sceneId||p.revisions.storyboard.artifact.scenes[0].id,repairOnly:Boolean(sceneId)}:stage==='storyboard'&&sceneId?{targetSceneId:sceneId}:{});
 })}
 retry(id){return this.store.transaction(()=>{const p=this.store.get(id);assert(p.status==='FAILED','只有失败任务可以重试');const failed=this.store.jobs(id).filter(j=>j.status==='failed').at(-1);return this.enqueue(p,p.failedStage,failed?.sceneId?{sceneId:failed.sceneId,repairOnly:failed.repairOnly}:failed?.targetSceneId?{targetSceneId:failed.targetSceneId}:{})})}
 editorFor(p){return Object.values(this.editors).find((editor:any)=>editor.forSkills?.includes(p.config?.production?.skill)) as any}
 saveEditor(id:string,editor:any,token:string,project:any){return this.store.transaction(()=>{const p=this.store.get(id);assert(p.status==='FINAL_REVIEW'||p.status==='COMPLETED','只有成片审核阶段可以保存编辑器修改');assert(!this.store.jobs(id).some(j=>['queued','running'].includes(j.status)),'已有任务正在执行');editor.verify(id,token,project);const prior=p.revisions.production;assert(prior,'成片尚未生成');assert(editor.session.sourceHash===prior.hash,'编辑期间主平台版本已变化，请重新打开编辑器');assert(project.width===prior.artifact.width&&project.height===prior.artifact.height&&project.fps===prior.artifact.fps,'Workbench 画幅或帧率与已审核工程不一致');const snapshotHash=hash(project);p.editorDraft={editorId:editor.id,project,snapshotHash,sourceHash:prior.hash,at:new Date().toISOString()};p.approvals=p.approvals.filter(a=>a.stage!=='production');delete p.outputJob;this.store.save(p);return this.enqueue(p,'editor-preview')})}
 cancel(id){const j=this.current;if(j?.project===id)this.abort.abort();else this.store.transaction(()=>{for(const job of this.store.jobs(id).filter(j=>j.status==='queued')){job.status='cancelled';this.store.job(job);const p=this.store.get(id);p.status='FAILED';p.failedStage=job.stage;p.error='用户取消';this.store.save(p)}})}
 async tick(){if(this.busy)return;const j=this.store.next();if(!j)return;this.busy=true;this.current=j;this.abort=new AbortController();let log='';const onLog=s=>{log=(log+s).slice(-30000);j.log=log;this.store.job(j)};
  try{
   j.status='running';this.store.job(j);let p=this.store.get(j.project);const projectDir=path.join(this.root,p.id);for(const dir of ['assets','scenes','previews','output'])await mkdir(path.join(projectDir,dir),{recursive:true});const cwd=path.join(projectDir,'scenes',j.id);await rm(cwd,{recursive:true,force:true});await mkdir(cwd,{recursive:true});
   if(j.stage==='analysis'){p.analysis=await analyzeAssets(p.assets);await writeFile(path.join(projectDir,'analysis.json'),JSON.stringify(p.analysis,null,2));j.status='completed';this.store.job(j);this.enqueue(p,'plan');return;}
   if(j.stage==='editor-preview'){const draft=p.editorDraft,editor=this.editors[draft?.editorId];assert(draft&&editor&&hash(draft.project)===draft.snapshotHash,'编辑器工程版本无效');requireApproval(p,'storyboard');const rendered=await editor.renderPreview(draft.project);const info=JSON.parse(await run('ffprobe',['-v','error','-select_streams','v:0','-show_entries','stream=width,height,r_frame_rate','-of','json',rendered]));const stream=info.streams?.[0],base=p.revisions.production;assert(base&&stream?.width===base.artifact.width&&stream?.height===base.artifact.height,'Workbench 预览画幅与项目不一致');const [num,den]=stream.r_frame_rate.split('/').map(Number);assert(Math.abs(num/den-base.artifact.fps)<.01,'Workbench 预览帧率与项目不一致');await mkdir(path.join(projectDir,'editor'),{recursive:true});const editorFile=path.join(projectDir,'editor',j.id+'.json'),preview=path.join(projectDir,'previews',j.id+'.mp4');await writeFile(editorFile,JSON.stringify(draft.project));await cp(rendered,preview);const videoHash=await fileHash(preview);p.revisionHistory||=[];p.revisionHistory.push({stage:'production',revision:base});p.revisions.production={...base,jobId:j.id,hash:hash({editor:draft.snapshotHash,video:videoHash}),editorPreview:true,editorFile,editorJsonHash:draft.snapshotHash,editorVideoHash:videoHash,createdAt:new Date().toISOString()};delete p.editorDraft;setState(p,'FINAL_REVIEW',x=>this.store.save(x));j.status='completed';return;}
   if(j.stage==='export'){
    const r=requireApproval(p,'production');
    if(r.editorPreview){const editorHash=hash(JSON.parse(await readFile(r.editorFile,'utf8'))),videoHash=await fileHash(path.join(projectDir,'previews',r.jobId+'.mp4'));assert(editorHash===r.editorJsonHash&&videoHash===r.editorVideoHash&&hash({editor:editorHash,video:videoHash})===r.hash,'Workbench 审批后产物发生变化，必须重新审核');await cp(path.join(projectDir,'previews',r.jobId+'.mp4'),path.join(cwd,'final.mp4'))}else{assert(await this.fingerprint(r.cwd,r.artifact,r.artifactManifest)===r.hash,'批准后的文件发生变化，必须返修并重新审批');await this.renderer.render(r.cwd,r.artifact,path.join(cwd,'final.mp4'),'final')}if(this.abort.signal.aborted)throw new Error('用户取消');p.outputJob=j.id;await cp(path.join(cwd,'final.mp4'),path.join(projectDir,'output/final.mp4'));setState(p,'COMPLETED',x=>this.store.save(x));
   }else{
    // Projects created after this change always have config.plan; older
    // projects keep their previous two-gate behaviour instead of dead-locking.
    if(j.stage!=='plan'&&(p.config.plan||p.revisions.plan))requireApproval(p,'plan');
    if(j.stage==='production'){requireApproval(p,'storyboard');assert(await this.fingerprint(p.revisions.storyboard.cwd,p.revisions.storyboard.artifact,p.revisions.storyboard.artifactManifest)===p.revisions.storyboard.hash,'已批准分镜发生变化，必须重新审核');}
    const config=p.config[j.stage]||p.config.storyboard;if(!p.config[j.stage])p.config[j.stage]=config;
    const agent=this.agents[config.agent],skill=this.skills[config.skill];await agent.check();await skill.check();if(j.stage!=='plan')await this.renderer.check();
    // Continue from the previous version of this same stage (e.g. a storyboard
    // revision reuses the files the agent already wrote).
    const prior=p.revisions[j.stage]||(j.stage==='production'?p.revisions.storyboard:null);if(prior?.artifactManifest){for(const item of prior.artifactManifest.artifacts){const target=path.join(cwd,item.path);await mkdir(path.dirname(target),{recursive:true});await cp(path.join(prior.cwd,item.path),target)}await writeFile(path.join(cwd,'approved-storyboard.json'),JSON.stringify(p.revisions.storyboard?.artifact||prior.artifact,null,2))}
    if(p.revisions.plan)await writeFile(path.join(cwd,'approved-plan.json'),JSON.stringify(p.revisions.plan.plan,null,2));
    await mkdir(path.join(cwd,'public/assets'),{recursive:true});for(const f of p.assets){const target=path.join(cwd,'public/assets',relativeAssetPath(f));await mkdir(path.dirname(target),{recursive:true});await cp(f.path,target);}await this.prepareWorkspace(cwd);for(const f of p.assets){const target=path.join(projectDir,'assets',relativeAssetPath(f));await mkdir(path.dirname(target),{recursive:true});await cp(f.path,target);}
    if(j.stage==='production'&&!j.sceneId){j.sceneId=p.revisions.storyboard.artifact.scenes[0].id;this.store.job(j)}
    const focus=j.stage==='production'?p.revisions.storyboard.artifact.scenes.find(s=>s.id===j.sceneId):null;
    const focusedPlan=focus&&p.revisions.plan?.plan?{...p.revisions.plan.plan,scenes:p.revisions.plan.plan.scenes.filter(s=>s.id===focus.id)}:p.revisions.plan?.plan;
    const targetSceneId=j.stage==='storyboard'?j.targetSceneId:null;
    const task={id:j.id,stage:j.stage,sceneId:focus?.id,targetSceneId,focusScene:focus,skillId:config.skill,brief:p.brief,analysis:j.stage==='production'?undefined:p.analysis,assets:focus?[...new Set([...focus.assets,...(p.feedback||[]).filter(f=>f.sceneId===focus.id).flatMap(f=>f.assets||[]),p.revisions.plan?.plan.understanding.narrationAsset].filter(Boolean))]:p.assets.map(relativeAssetPath),sourceFolder:p.sourceFolder,approvedPlan:focusedPlan,approvedStoryboard:focus?{...p.revisions.storyboard.artifact,scenes:[focus]}:p.revisions.storyboard?.artifact,feedback:focus?p.feedback.filter(f=>f.sceneId===focus.id):p.feedback,model:config.model};
    const prompt=await skill.prepareTask(task);const readDirs=typeof skill.readDirs==='function'?await skill.readDirs():undefined;
    // Persist the full transcript so plan review can be checked against what the
    // agent actually read, not only against what it claims in plan.json.
    const transcriptPath=path.join(cwd,'agent-transcript.log');let transcript='';
    const appendLog=(text:string)=>{transcript=(transcript+text).slice(-2_000_000);onLog(text)};
    await agent.execute(task,{cwd,prompt,onLog:appendLog,signal:this.abort.signal,readDirs});
    await writeFile(transcriptPath,transcript);
    if(j.stage==='plan'){
     // The plan is a small JSON document; the agent must leave it at the work
     // directory root so the user can review it before any animation exists.
     const raw=JSON.parse(await readFile(path.join(cwd,'plan.json'),'utf8'));
     const plan=typeof skill.validatePlan==='function'?skill.validatePlan(raw):validatePlan(raw);
     // Check the claimed Skill sources against what the run actually read. Codex
     // transcripts do not reliably expose reads, so this is reported, not faked.
     const roots=[...(typeof skill.readDirs==='function'?await skill.readDirs():[]),cwd];
     const reads=observedReads(transcript);
     const evidence=verifySkillSources({claimed:plan.skillSources,observed:reads.paths.length?reads.paths:undefined,roots});
     p.revisions.plan={plan,evidence,transcript:transcript.slice(-40_000),cwd,jobId:j.id,hash:hash(plan),provenance:{agentId:agent.id,skillId:skill.id},createdAt:new Date().toISOString()};
     await writeFile(path.join(projectDir,'plan.json'),JSON.stringify(plan,null,2));
     setState(p,reviewForStage.plan,x=>this.store.save(x));
    }else{
     const collector=this.artifacts[config.artifact];const artifactManifest=await collector.collect(cwd,j.stage);await writeFile(path.join(projectDir,'manifest.json'),JSON.stringify(artifactManifest,null,2));artifactManifest.adapterId=config.artifact;const a=skill.validateOutput(artifactManifest.storyboard,j.stage);if(a.scenes.some(s=>s.motionRefs?.length)){assert(typeof skill.motionLibrary==='function','当前 Skill 没有动效库');const known=new Set((await skill.motionLibrary()).map(c=>c.id));for(const scene of a.scenes)for(const ref of scene.motionRefs||[])assert(ref.skill===config.skill&&known.has(ref.id),'分镜引用了不存在的动效：'+ref.id)}a.source=artifactManifest.source;a.previewPath=artifactManifest.preview;a.requireAudio=Boolean(a.narrationAsset);
     if(p.revisions.plan)planCoverage(a,p.revisions.plan.plan);
     if(j.stage==='storyboard'&&prior?.artifact&&targetSceneId)sameOtherScenes(a,prior.artifact,targetSceneId);
     if(j.stage==='production')samePlan(a,p.revisions.storyboard.artifact);
     const scenes=p.revisions.storyboard?.artifact.scenes||[];const index=j.stage==='production'?scenes.findIndex(s=>s.id===j.sceneId):-1;assert(j.stage!=='production'||index>=0,'制作任务缺少有效镜头');const hasNext=j.stage==='production'&&!j.repairOnly&&index<scenes.length-1;
     await mkdir(path.join(cwd,'.studio-render'),{recursive:true});const quality=hasNext?null:await validateMediaPlan(cwd,a,p.analysis,artifactManifest);await this.fingerprint(cwd,a,artifactManifest);if(!hasNext){setState(p,'RENDERING_PREVIEW',x=>this.store.save(x));await this.renderer.render(cwd,a,path.join(cwd,'.studio-render/preview.mp4'),j.stage==='storyboard'?'pilot':'preview');if(this.abort.signal.aborted)throw new Error('用户取消');}
     const styleFrames=j.stage==='storyboard'&&this.renderer.styleFrames?await this.renderer.styleFrames(path.join(cwd,'.studio-render/preview.mp4'),a.scenes[0].durationFrames,a.fps,path.join(cwd,'.studio-render/style-frames')):[];
     if(p.revisions[j.stage]?.quality&&!hasNext){p.revisionHistory||=[];p.revisionHistory.push({stage:j.stage,revision:p.revisions[j.stage]});}
     p.revisions[j.stage]={artifactManifest,artifactAdapterId:config.artifact,quality,pilot:j.stage==='storyboard',styleFrames:styleFrames.map((_,i)=>`style-${i+1}.jpg`),artifact:a,cwd,jobId:j.id,hash:await this.fingerprint(cwd,a,artifactManifest),provenance:{agentId:agent.id,skillId:skill.id},createdAt:new Date().toISOString()};await writeFile(path.join(projectDir,j.stage==='storyboard'?'storyboard.json':'render-manifest.json'),JSON.stringify(p.revisions[j.stage],null,2));if(hasNext){j.status='completed';this.store.job(j);this.enqueue(p,'production',{sceneId:scenes[index+1].id});return;}await cp(path.join(cwd,'.studio-render/preview.mp4'),path.join(projectDir,'previews',j.id+'.mp4'));for(const [i,file] of styleFrames.entries())await cp(file,path.join(projectDir,'previews',`${j.id}-style-${i+1}.jpg`));setState(p,reviewForStage[j.stage],x=>this.store.save(x));
    }
   }
   this.store.save(p);j.status='completed';
  }catch(e){const p=this.store.get(j.project);p.status='FAILED';p.failedStage=j.stage;p.error=e.message;this.store.save(p);j.status='failed';j.error=e.message;
  }finally{j.log=log;j.finishedAt=new Date().toISOString();this.store.job(j);this.current=null;this.busy=false}}
 async fingerprint(cwd,a,manifest){const collector=this.artifacts[manifest.adapterId];await collector.verify(manifest);return hash({a,files:manifest.artifacts})}
}
