import {mkdir,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {contextPath} from './context.ts';
import {reviewAgentLabel} from './agent-view.ts';
import {cleanupJobTempDirs} from './cleanup.ts';
import {assetDrift} from './asset-integrity.ts';
import {runPreviewRefreshStage,runWorkbenchPreviewStage,runAnalysisStage,runEditorPreviewStage,runExportStage} from './stage-handlers.ts';
import {runCreativeStage} from './creative-stage.ts';
import {finishRecipeJob,failRecipeJob} from './recipe.ts';

// Job runner: claims the next queued job, owns the log/abort/busy lifecycle,
// dispatches non-creative stages to stage-handlers and creative stages to
// creative-stage, then archives failures, cleans temp dirs and releases busy.
export async function runJob(ctx:any){
  if(ctx.busy)return;
  const job=ctx.store.next();if(!job)return;
  ctx.busy=true;ctx.current=job;ctx.abort=new AbortController();
  let log='';
  const sanitizeLog=(text:string)=>String(text||'').replace(/(["'](?:data|base64)["']\s*:\s*["'])[A-Za-z0-9+/=\r\n]{2000,}(["'])/gi,'$1[图像数据已省略]$2').split(/\r?\n/).map(line=>{const compact=line.replace(/\s/g,'');return compact.length>12000&&/^[A-Za-z0-9+/=]+$/.test(compact)?`[二进制图像回传已省略：${compact.length} 字符]`:line}).join('\n');
  let logTimer:ReturnType<typeof setTimeout>|undefined,lastLogPersist=0;
  const persistLog=()=>{job.log=log;job.resumeCheckpoint={stage:job.stage,updatedAt:new Date().toISOString(),logTail:log.slice(-4000)};ctx.store.job(job);lastLogPersist=Date.now()};
  const onLog=(text:string)=>{
   log=(log+sanitizeLog(text)).slice(-30000);
   const now=Date.now();
   if(now-lastLogPersist>=400){if(logTimer){clearTimeout(logTimer);logTimer=undefined}persistLog();return}
   if(!logTimer){logTimer=setTimeout(()=>{logTimer=undefined;persistLog()},Math.max(0,400-(now-lastLogPersist))+10);logTimer.unref?.()}
  };
  try{
   job.status='running';job.startedAt=new Date().toISOString();ctx.store.job(job);
   const project=ctx.store.get(job.project);
   // One shared project workspace per project (projects/<id>), not a separate
   // snapshot per job. The uploaded folder remains untouched under data/uploads.
   const projectDir=ctx.projectDirFor(project);
   const cwd=projectDir;
   const metaDir=path.join(projectDir,'.studio');
   await mkdir(cwd,{recursive:true});
   for(const dir of ['previews','output',path.join('.studio')])await mkdir(path.join(projectDir,dir),{recursive:true});
  await mkdir(contextPath(projectDir,'keyframes'),{recursive:true});
   // Ownership marker: removing a project from a user-chosen folder may only
   // touch platform-owned subdirectories that belong to this project.
   if(project?.workspace?.external)await writeFile(path.join(metaDir,'workspace.json'),JSON.stringify({projectId:project.id,external:true,createdAt:new Date().toISOString()},null,2)).catch(()=>{});
   if(job.cancelRequested||ctx.abort.signal.aborted)throw new Error('用户取消');
   if(job.expectedPlanHash&&project.revisions?.plan?.hash!==job.expectedPlanHash)throw new Error('任务授权的方案版本已变化');
   if(job.expectedWorkHash&&project.revisions?.production?.hash!==job.expectedWorkHash)throw new Error('任务授权的成片版本已变化');
   if(job.stage==='preview-refresh'){await runPreviewRefreshStage(ctx,project,job,projectDir,cwd,metaDir,onLog);return;}
   if(job.stage==='workbench-preview'){await runWorkbenchPreviewStage(ctx,project,job,projectDir,cwd,metaDir,onLog);return;}
   if(job.stage==='analysis'){await runAnalysisStage(ctx,project,job,projectDir,onLog);return;}
   if(job.stage==='editor-preview'){await runEditorPreviewStage(ctx,project,job,projectDir,onLog);return;}
   if(job.stage==='export'){await runExportStage(ctx,project,job,projectDir,cwd,onLog);return;}
   if(await runCreativeStage(ctx,project,job,projectDir,cwd,metaDir,onLog)){
    if(ctx.abort.signal.aborted||job.cancelRequested)throw new Error('用户取消');
    // A user-chosen workspace links material in place; verify the originals
    // still hold the bytes creation recorded.
    const drifted=project?.workspace?.external?await assetDrift(project,onLog):[];
    if(drifted.length)job.assetDrift=drifted;
    if(job.recipe?.steps?.length){finishRecipeJob(job,new Date().toISOString());ctx.store.job(job)}
    ctx.store.save(project);job.status='completed';
   }
  }catch(e:any){
   // Keep the Agent session for any failure so retry resumes instead of
   // re-reading all Skill rules from scratch.
   const failedSession=typeof e?.sessionId==='string'?e.sessionId:typeof job.sessionId==='string'?job.sessionId:null;
   if(failedSession)job.resumeSessionId=failedSession;
   if(e?.renderRetryable)job.renderRetryable=true;
   if(e?.failedScenes)job.failedScenes=e.failedScenes;
   if(e?.sceneResults)job.sceneResults=e.sceneResults;
   const project=ctx.store.get(job.project);
   if(job.stage==='review-repair'||job.stage==='production'&&job.noteId){
    const note=project.review?.notes?.find((item:any)=>item.id===job.noteId);
    if(note){
     const at=new Date().toISOString(),owner=job.stage==='review-repair'?reviewAgentLabel(job.reviewAgent||note.assignee||''):note.owner||'平台';
     const progressStage='返修失败：'+e.message;
     Object.assign(note,{status:'失败',updatedAt:at,progressStage,stageAt:at,eta:null,doneAt:at,owner:null,assignee:'manual'});
     note.log.push({at,stage:progressStage,owner});
    }
    project.status=job.previousStatus==='COMPLETED'?'DELIVERY_REVIEW':(job.previousStatus||'PRODUCTION');
   }else if(['preview-refresh','workbench-preview','audio-review'].includes(job.stage))project.status=job.previousStatus||project.status;
   else {project.status='FAILED';project.failedStage=job.stage}
   project.error=e.message;ctx.store.save(project);
   if(job.recipe?.steps?.length)failRecipeJob(job,e.message,new Date().toISOString());
   job.status=job.cancelRequested||ctx.abort?.signal.aborted?'cancelled':'failed';job.error=e.message;
  }finally{
   // Agent sandboxes and per-job renders leave large scratch directories behind
   // (.studio-tmp bundles/caches, .studio-home, .studio-render). Previews,
   // review versions and approvals have already been copied out, so reclaim them
   // as soon as the job ends instead of letting projects grow by hundreds of MB.
   try{
    const finished=ctx.store.get(job.project);
    const projectDir=ctx.projectDirFor(finished);
    const removed=await cleanupJobTempDirs(projectDir,{credentials:true});
    const freed=removed.reduce((total,item)=>total+item.bytes,0);
    if(freed>=1024*1024){
     const detail=removed.filter(item=>item.bytes>0).map(item=>`${item.name} ${(item.bytes/1024/1024).toFixed(1)}MB`).join('、');
     log=(log+`\n[清理] 已清理运行临时目录：${detail}，释放 ${(freed/1024/1024).toFixed(1)}MB\n`).slice(-30000);
    }

   }catch{}
   if(logTimer){clearTimeout(logTimer);logTimer=undefined}
   job.log=log;job.finishedAt=new Date().toISOString();ctx.store.job(job);ctx.current=null;ctx.busy=false;
   if(job.status==='completed'&&ctx.store.messages(job.project).some((message:any)=>message.role==='user'&&message.status==='queued')&&!ctx.store.jobs(job.project).some((entry:any)=>['queued','running'].includes(entry.status))){const current=ctx.store.get(job.project);ctx.enqueue(current,'conversation',{previousStatus:current.status})}
  }
 }
