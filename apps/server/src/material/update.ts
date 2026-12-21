import {mkdir,readFile,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {hash} from '../../../../packages/shared/src/contracts.ts';
import {runMaterialAgent} from './agent.ts';
import {finishMaterialDraft,saveMaterialPlanRevision,validateHtmlDraft,readDraftIssues} from './draft.ts';
import {syncMaterialSound,readSfxIndex} from './sfx.ts';
import {sceneContentHashes,changedMaterialScenes} from '../artifacts/nmt-cache.ts';
import {setState} from '../workflow/transitions.ts';

// 素材创作的局部更新：用户审稿意见、脚本段落修改、创作对话、脚本直接编辑都
// 落到这里。Agent 在同一会话里只改受影响部分；平台按每镜内容哈希找出变化镜头，
// 只重渲变化镜头（NMT 缓存复用其余），只更新变化镜头的声音。

export async function runMaterialDraftUpdate({ctx,project,job,projectDir,cwd,onLog}:{ctx:any;project:any;job:any;projectDir:string;cwd:string;onLog:(text:string)=>void}){
 const previousSnapshots=project.revisions.plan?.draft?.sceneSnapshots||null;
 const previousArtifact=project.revisions.plan?.artifact||null;
 // 记录本次是哪条请求触发，以便 Agent 只处理这一条并在完成后标记。
 if(job.feedbackItem&&!job.feedbackItem.appliedAt){job.feedbackItem.startedAt=new Date().toISOString()}
 await runMaterialAgent({ctx,project,job,cwd,projectDir,onLog,stageOverride:'draft-update'});
 // 脚本先落盘再处理产物。
 await ctx.ingestStageScript(project,cwd,projectDir,onLog);
 if(ctx.library){try{const {absorbStageIntoLibrary}=await import('../library/cache.ts');await absorbStageIntoLibrary({library:ctx.library,project,cwd,projectDir,uploadsRoot:ctx.uploadsRoot,job,onLog})}catch(error:any){onLog(`\n[素材库] 入库失败（不影响项目）：${error.message}\n`)}}
 // 先在一个 assistant 旁路里收集产物拿到变化镜头；finishMaterialDraft 里再渲染预览。
 const result=await finishMaterialDraft({ctx,project,projectDir,cwd,job,onLog});
 const changed=result.changedScenes||[];
 // 只更新变化镜头的声音事件；未变化镜头的 cue 原样保留。
 let soundSync:any={events:[],warnings:[]};
 if(result.artifact?.renderEngine==='nmt'){
  try{soundSync=await syncMaterialSound({cwd,artifact:result.artifact,changedSceneIds:changed.length?changed:undefined})}catch(error:any){soundSync={events:[],warnings:['声音同步失败：'+error.message]}}
  for(const warning of soundSync.warnings||[])if(!result.revision.draft.issues.some((item:any)=>item.message===warning))result.revision.draft.issues.push({kind:'sound',sceneId:null,message:String(warning),source:'platform'});
 }
 if(job.feedbackItem){
  // 任务体是序列化后的副本，按创建时间戳匹配回项目里的反馈条目。
  const appliedAt=new Date().toISOString();
  const index=project.feedback.findIndex((item:any)=>item&&item.at===job.feedbackItem.at&&item.text===job.feedbackItem.text);
  if(index>=0)project.feedback[index]={...project.feedback[index],appliedAt};
  job.feedbackItem={...job.feedbackItem,appliedAt};
 }
 // 局部更新后方案（若已批准）已失效并回到 PLAN_REVIEW；检查点重新打开。
 project.revisions.plan.draft.lastUpdate={jobId:job.id,changedScenes:changed,at:new Date().toISOString()};
 await writeFile(path.join(projectDir,'.studio','draft-update-report.json'),JSON.stringify({jobId:job.id,stage:'draft-update',changedScenes:changed,failedScenes:result.failedScenes||[],issueCount:result.revision.draft.issues.length,at:new Date().toISOString()},null,2)).catch(()=>{});
 project.assetNeeds=result.revision.plan.assets?.needs||project.assetNeeds||[];
 setState(project,'PLAN_REVIEW',x=>ctx.store.save(x));
 ctx.store.save(project);
 return true;
}
