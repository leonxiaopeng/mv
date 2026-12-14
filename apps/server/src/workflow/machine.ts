import {relativeAssetPath} from '../../../../packages/shared/src/assets.ts';
import {randomUUID} from 'node:crypto';
import {mkdir,cp,writeFile,readFile,lstat,access,rm} from 'node:fs/promises';
import path from 'node:path';
import {assert,hash} from '../../../../packages/shared/src/contracts.ts';
import {requireApproval,samePlan} from './guards.ts';
import {setState,statusForStage,reviewForStage} from './transitions.ts';
import {validateMediaPlan} from '../media/quality.ts';
import {analyzeAssets} from '../media/analyze.ts';
export class Workflow {
 store:any;root:string;agents:any;skills:any;renderer:any;prepareWorkspace:any;defaults:any;artifacts:any;busy=false;current:any;abort:any;
 constructor({store,root,agents,skills,renderer,artifacts={},prepareWorkspace=async(cwd:string)=>{},defaults=null}){Object.assign(this,{store,root,agents,skills,renderer,artifacts,prepareWorkspace,defaults});this.busy=false}
 create(input){assert(typeof input.title==='string'&&input.title.trim(),'请填写项目名称');assert(typeof input.brief==='string'&&input.brief.trim(),'请填写制作要求');const config=input.config||this.defaults||{storyboard:{agent:'codex',skill:'video-talkcraft'},production:{agent:'codex',skill:'video-talkcraft'}};for(const stage of ['storyboard','production']){config[stage].artifact ||= this.defaults?.[stage]?.artifact;assert(this.agents[config[stage]?.agent]&&this.skills[config[stage]?.skill]&&this.artifacts[config[stage]?.artifact],'未知执行器、Skill 或产物适配器');}return this.store.save({id:randomUUID(),title:input.title,brief:input.brief,assets:input.assets||[],sourceFolder:input.sourceFolder||null,config,status:'CREATED',revisions:{},approvals:[],feedback:[],createdAt:new Date().toISOString()})}
 enqueue(p,stage){assert(!this.store.jobs(p.id).some(j=>['queued','running'].includes(j.status)),'已有任务正在执行');const j=this.store.job({id:randomUUID(),project:p.id,stage,status:'queued',createdAt:new Date().toISOString()});setState(p,statusForStage[stage],x=>this.store.save(x));p.error=null;this.store.save(p);return j}
 start(id){return this.store.transaction(()=>{const p=this.store.get(id);assert(p.status==='CREATED','项目已经开始');return this.enqueue(p,'analysis')})}
 approve(id,stage,expectedHash){return this.store.transaction(()=>{const p=this.store.get(id);const r=p.revisions[stage];assert(r&&r.hash===expectedHash,'产物版本已变化，请刷新后重新审核');const old=p.approvals.find(x=>x.stage===stage&&x.hash===expectedHash);if(old)return p;assert(p.status===reviewForStage[stage],'当前阶段不可审批');p.approvals.push({stage,hash:r.hash,at:new Date().toISOString()});this.enqueue(p,stage==='storyboard'?'production':'export');return p})}
 revise(id,stage,feedback){return this.store.transaction(()=>{const p=this.store.get(id);assert(['storyboard','production'].includes(stage)&&['STORYBOARD_REVIEW','FINAL_REVIEW','COMPLETED','FAILED'].includes(p.status),'当前不可返修');assert(typeof feedback==='string'&&feedback.trim(),'请填写修改意见');setState(p,'REVISION_REQUIRED',x=>this.store.save(x));delete p.outputJob;p.feedback.push({stage,text:feedback,at:new Date().toISOString()});p.approvals=p.approvals.filter(a=>stage==='production'&&a.stage==='storyboard');if(stage==='storyboard')delete p.revisions.production;return this.enqueue(p,stage)})}
 retry(id){return this.store.transaction(()=>{const p=this.store.get(id);assert(p.status==='FAILED','只有失败任务可以重试');return this.enqueue(p,p.failedStage)})}
 cancel(id){const j=this.current;if(j?.project===id)this.abort.abort();else this.store.transaction(()=>{for(const job of this.store.jobs(id).filter(j=>j.status==='queued')){job.status='cancelled';this.store.job(job);const p=this.store.get(id);p.status='FAILED';p.failedStage=job.stage;p.error='用户取消';this.store.save(p)}})}
 async tick(){if(this.busy)return;const j=this.store.next();if(!j)return;this.busy=true;this.current=j;this.abort=new AbortController();let log='';const onLog=s=>{log=(log+s).slice(-30000);j.log=log;this.store.job(j)};
 try{
 j.status='running';this.store.job(j);let p=this.store.get(j.project);const projectDir=path.join(this.root,p.id);for(const dir of ['assets','scenes','previews','output'])await mkdir(path.join(projectDir,dir),{recursive:true});const cwd=path.join(projectDir,'scenes',j.id);await rm(cwd,{recursive:true,force:true});await mkdir(cwd,{recursive:true});
 if(j.stage==='analysis'){p.analysis=await analyzeAssets(p.assets);await writeFile(path.join(projectDir,'analysis.json'),JSON.stringify(p.analysis,null,2));j.status='completed';this.store.job(j);this.enqueue(p,'storyboard');return;}
 if(j.stage==='export'){
 const r=requireApproval(p,'production');
 assert(await this.fingerprint(r.cwd,r.artifact,r.artifactManifest)===r.hash,'批准后的文件发生变化，必须返修并重新审批');
 await this.renderer.render(r.cwd,r.artifact,path.join(cwd,'final.mp4'),'final');if(this.abort.signal.aborted)throw new Error('用户取消');p.outputJob=j.id;await cp(path.join(cwd,'final.mp4'),path.join(projectDir,'output/final.mp4'));setState(p,'COMPLETED',x=>this.store.save(x));
 }else{
 if(j.stage==='production'){requireApproval(p,'storyboard');assert(await this.fingerprint(p.revisions.storyboard.cwd,p.revisions.storyboard.artifact,p.revisions.storyboard.artifactManifest)===p.revisions.storyboard.hash,'已批准分镜发生变化，必须重新审核');}
 const config=p.config[j.stage],agent=this.agents[config.agent],skill=this.skills[config.skill];await agent.check();await skill.check();await this.renderer.check();
 const prior=p.revisions[j.stage]||p.revisions.storyboard;if(prior){for(const item of prior.artifactManifest.artifacts){const target=path.join(cwd,item.path);await mkdir(path.dirname(target),{recursive:true});await cp(path.join(prior.cwd,item.path),target)}await writeFile(path.join(cwd,'approved-storyboard.json'),JSON.stringify(p.revisions.storyboard?.artifact||prior.artifact,null,2))}
 await mkdir(path.join(cwd,'public/assets'),{recursive:true});for(const f of p.assets){const target=path.join(cwd,'public/assets',relativeAssetPath(f));await mkdir(path.dirname(target),{recursive:true});await cp(f.path,target);}await this.prepareWorkspace(cwd);for(const f of p.assets){const target=path.join(projectDir,'assets',relativeAssetPath(f));await mkdir(path.dirname(target),{recursive:true});await cp(f.path,target);}
 const task={id:j.id,stage:j.stage,brief:p.brief,analysis:p.analysis,assets:p.assets.map(relativeAssetPath),sourceFolder:p.sourceFolder,approvedStoryboard:p.revisions.storyboard?.artifact,feedback:p.feedback,model:config.model};
 const prompt=await skill.prepareTask(task);await agent.execute(task,{cwd,prompt,onLog,signal:this.abort.signal});const collector=this.artifacts[config.artifact];const artifactManifest=await collector.collect(cwd,j.stage);await writeFile(path.join(projectDir,'manifest.json'),JSON.stringify(artifactManifest,null,2));artifactManifest.adapterId=config.artifact;const a=skill.validateOutput(artifactManifest.storyboard,j.stage);a.source=artifactManifest.source;a.previewPath=artifactManifest.preview;a.requireAudio=Boolean(a.narrationAsset);
 if(j.stage==='production')samePlan(a,p.revisions.storyboard.artifact);
 await mkdir(path.join(cwd,'.studio-render'),{recursive:true});const quality=await validateMediaPlan(cwd,a,p.analysis,artifactManifest);await this.fingerprint(cwd,a,artifactManifest);setState(p,'RENDERING_PREVIEW',x=>this.store.save(x));await this.renderer.render(cwd,a,path.join(cwd,'.studio-render/preview.mp4'));if(this.abort.signal.aborted)throw new Error('用户取消');
 p.revisions[j.stage]={artifactManifest,artifactAdapterId:config.artifact,quality,artifact:a,cwd,jobId:j.id,hash:await this.fingerprint(cwd,a,artifactManifest),provenance:{agentId:agent.id,skillId:skill.id},createdAt:new Date().toISOString()};await writeFile(path.join(projectDir,j.stage==='storyboard'?'storyboard.json':'render-manifest.json'),JSON.stringify(p.revisions[j.stage],null,2));await cp(path.join(cwd,'.studio-render/preview.mp4'),path.join(projectDir,'previews',j.id+'.mp4'));setState(p,reviewForStage[j.stage],x=>this.store.save(x));
 }
 this.store.save(p);j.status='completed';
 }catch(e){const p=this.store.get(j.project);p.status='FAILED';p.failedStage=j.stage;p.error=e.message;this.store.save(p);j.status='failed';j.error=e.message;
 }finally{j.log=log;j.finishedAt=new Date().toISOString();this.store.job(j);this.current=null;this.busy=false}}
 async fingerprint(cwd,a,manifest){const collector=this.artifacts[manifest.adapterId];await collector.verify(manifest);return hash({a,files:manifest.artifacts})}
}
