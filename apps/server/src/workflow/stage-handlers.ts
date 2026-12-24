import {mkdir,cp,writeFile,readFile} from 'node:fs/promises';
import path from 'node:path';
import {fileHash} from '../artifacts/collector.ts';
import {run} from '../agents/process.ts';
import {assert,hash} from '../../../../packages/shared/src/contracts.ts';
import {setState} from './transitions.ts';
import {sourceDigestOf,previewDigestOf,revisionHashV2,revisionHashInput,CURRENT_HASH_VERSION} from './revision-hash.ts';
import {verifyCurrentReviewVideo,collectArtifact,ensureReviewable,saveWorkRevision} from './creative-stage.ts';
import {publishFinalPreview} from '../artifacts/live-preview.ts';
import {assertProductionGate} from './production.ts';
import {recipeApplies} from './recipe.ts';
import {needsRecipeSelfCheck} from './recipe-runtime.ts';
import {buildStudioCheckInput} from './recipe.ts';
import {runStudioCheck} from '../../../../packages/shared/src/studio-check.ts';
import {isScriptFirstProject} from '../../../../packages/shared/src/review.ts';

// Non-creative job stages. Each handler completes the job and returns; the
// job runner owns status archival, cleanup and scheduling of the next job.

export async function runPreviewRefreshStage(ctx:any, project:any, job:any, projectDir:string, cwd:string, _metaDir:string, onLog:(text:string)=>void){
    const stage=job.reviewStage||(project.revisions.production?'production':project.revisions.storyboard?'storyboard':'');
    const revision=project.revisions[stage];
    assert(revision?.artifact,'对应版本不存在');
    const collector=ctx.artifacts[revision.artifactAdapterId||revision.artifactManifest?.adapterId];
    let manifest=revision.artifactManifest,artifact=revision.artifact;
    if(job.soundChanged){
     manifest=await collector.collect(cwd,stage);manifest.adapterId=revision.artifactAdapterId;
     artifact={...revision.artifact,...manifest.storyboard,nmt:manifest.nmt??revision.artifact.nmt};
     const {syncMaterialSound}=await import('../material/sfx.ts');await syncMaterialSound({cwd,artifact}).catch(()=>{});
     manifest=await collector.collect(cwd,stage);manifest.adapterId=revision.artifactAdapterId;
    }
    assert(await collector.verify(manifest),'当前工程已变化，请重新收集作品并审核');
    const output=path.join(projectDir,'previews',job.id+'.mp4');
    await mkdir(path.dirname(output),{recursive:true});
    onLog(`[整片预览] 重新核验并合成${stage==='storyboard'?'首镜':'整片'}预览…\n`);
    const rendered=await ctx.renderer.render(cwd,artifact,output,stage==='storyboard'?'pilot':'preview',{manifest,onLog,signal:ctx.abort.signal});
    if(ctx.abort.signal.aborted)throw new Error('用户取消');
    const video=await verifyCurrentReviewVideo(projectDir,job,ctx.abort.signal);
    if(stage==='production')await (await import('../artifacts/audio-mix.ts')).assertNmtReviewAudio(cwd,artifact,rendered,video);
    let mediaQa:any=null;
    if(recipeApplies(project)&&needsRecipeSelfCheck({manifest,artifact})){
     try{
      const {runRecipeMediaQa}=await import('../qa/recipe-media.ts');
      const qa=await runRecipeMediaQa({video:output,artifact,manifest,outputDir:path.join(projectDir,'.studio','qa',job.id)});
      mediaQa={...qa,frames:undefined};
      if(qa.warnings.length){
       artifact.reviewWarnings=[...new Set([...(artifact.reviewWarnings||[]),...qa.warnings])];
       onLog(`[整片预览] 机检提示：${qa.warnings.join('；')}\n`);
      }
     }catch(error:any){onLog(`[整片预览] 机检未完成（不阻塞预览）：${error.message}\n`)}
    }
    const hashInput=revisionHashInput({project,planDecision:project.revisions?.plan?.plan||null,sourceDigest:sourceDigestOf(manifest),previewDigest:previewDigestOf(video),mediaConfig:{fps:artifact.fps,width:artifact.width,height:artifact.height}});
    project.revisionHistory||=[];project.revisionHistory.push({stage,revision});
    project.revisions[stage]={...revision,artifactManifest:manifest,artifact,jobId:job.id,hashVersion:CURRENT_HASH_VERSION,hashInput,hash:revisionHashV2(hashInput),sourceDigest:hashInput.sourceDigest,previewDigest:hashInput.previewDigest,quality:{...(revision.quality||{}),currentReviewVideo:video,...(mediaQa?{mediaQa}:{})},livePreview:null,reviewVerified:true,previewStale:false,previewRefreshedAt:new Date().toISOString(),draft:{...(revision.draft||{}),preview:video.path,livePreview:null,playerUrl:null,...(mediaQa?.warnings?.length?{issues:[...(revision.draft?.issues||[]),...mediaQa.warnings.map((message:string)=>({kind:'other',sceneId:null,message,source:'platform'}))]}: {})}};
    if(stage==='plan'){
     const updated=project.revisions.plan;
     Object.assign(updated,{hash:revision.hash,hashVersion:revision.hashVersion,hashInput:revision.hashInput,soundNeedsRefresh:false});
     project.status=job.previousStatus||'PLAN_REVIEW';
    }else{ctx.invalidate(project,stage);ctx.openCheckpoint(project,stage==='production'?'delivery':stage);project.status=stage==='production'?'DELIVERY_REVIEW':'PRODUCTION'}

    await ctx.syncWorkspace(projectDir,project,onLog);
    job.status='completed';ctx.store.job(job);ctx.store.save(project);return;
}

export async function runWorkbenchPreviewStage(ctx:any,project:any,job:any,projectDir:string,cwd:string,_metaDir:string,onLog:(text:string)=>void){
 const revision=project.revisions.production;
 assert(revision?.artifact,'成片版本不存在');
 await publishFinalPreview({ctx,project,job,cwd,projectDir,onLog});
 const artifactInfo=await collectArtifact({ctx,project,cwd,job});
 const args={ctx,project,job,projectDir,cwd,stage:'production',artifactInfo,onLog};
 artifactInfo.prepared.primarySkill?.validateOutput?.(artifactInfo.artifact,'production');
 await ensureReviewable(args);
 ctx.invalidate(project,'production');
 await saveWorkRevision({...args,revisionFields:{workbenchSyncAt:new Date().toISOString(),workbenchOverrides:revision.workbenchOverrides||null}});
 job.status='completed';ctx.store.job(job);
}

export async function runAnalysisStage(ctx:any, project:any, job:any, projectDir:string, onLog:(text:string)=>void){
    project.assetManifest=await ctx.refreshAssetManifest(project,projectDir);
    delete project.assetsDirty;
    if(ctx.abort.signal.aborted)throw new Error('用户取消');
    await ctx.syncWorkspace(projectDir,project,onLog);
    job.status='completed';ctx.store.job(job);
    if(project.revisions?.plan){project.status=job.previousStatus||'PLAN_REVIEW';ctx.store.save(project)}else ctx.enqueue(project,'plan');
    return;
}

export async function runEditorPreviewStage(ctx:any, project:any, job:any, projectDir:string, _onLog:(text:string)=>void){
    const draft=project.editorDraft,editor=ctx.editors[draft?.editorId];
    assert(draft&&editor&&hash(draft.project)===draft.snapshotHash,'编辑器工程版本无效');
    assertProductionGate(project,'production');
    const rendered=await editor.renderPreview(draft.project);
    const info=JSON.parse(await run('ffprobe',['-v','error','-select_streams','v:0','-show_entries','stream=width,height,r_frame_rate','-of','json',rendered]));
    const stream=info.streams?.[0],base=project.revisions.production;
    assert(base&&stream,'Workbench 预览无法读取视频信息');
    const workbenchWarnings:string[]=[];
    if(stream.width!==base.artifact.width||stream.height!==base.artifact.height)workbenchWarnings.push(`Workbench 预览画幅 ${stream.width}×${stream.height} 与项目 ${base.artifact.width}×${base.artifact.height} 不一致`);
    const [num,den]=String(stream.r_frame_rate||'0/1').split('/').map(Number);
    if(Math.abs(num/den-base.artifact.fps)>=.01)workbenchWarnings.push(`Workbench 预览帧率 ${num}/${den} 与项目 ${base.artifact.fps} 不一致`);
    await mkdir(path.join(projectDir,'editor'),{recursive:true});
    const editorFile=path.join(projectDir,'editor',job.id+'.json'),preview=path.join(projectDir,'previews',job.id+'.mp4');
    await writeFile(editorFile,JSON.stringify(draft.project));await cp(rendered,preview);
    const videoHash=await fileHash(preview);
    project.revisionHistory||=[];project.revisionHistory.push({stage:'production',revision:base});
    if(ctx.abort.signal.aborted)throw new Error('用户取消');
    const currentReviewVideo=await verifyCurrentReviewVideo(projectDir,job,ctx.abort.signal);
    const hashInput=revisionHashInput({project,planDecision:project.revisions?.plan?.plan||null,sourceDigest:hash({editor:draft.snapshotHash,video:videoHash}),previewDigest:previewDigestOf(currentReviewVideo),mediaConfig:{fps:num/den,width:stream.width,height:stream.height,durationSeconds:currentReviewVideo.durationSeconds}});
    project.revisions.production={...base,jobId:job.id,hashVersion:CURRENT_HASH_VERSION,hashInput,hash:revisionHashV2(hashInput),sourceDigest:hashInput.sourceDigest,previewDigest:hashInput.previewDigest,reviewVerified:true,previewStale:false,livePreview:null,quality:{...(base.quality||{}),currentReviewVideo},draft:{...(base.draft||{}),preview:currentReviewVideo.path,livePreview:null,playerUrl:null},editorPreview:true,editorFile,editorJsonHash:draft.snapshotHash,editorVideoHash:videoHash,createdAt:new Date().toISOString()};
    if(workbenchWarnings.length)project.revisions.production.artifact={...base.artifact,reviewWarnings:[...new Set([...(base.artifact.reviewWarnings||[]),...workbenchWarnings])]};
    delete project.editorDraft;
    ctx.openCheckpoint(project,'delivery');
    setState(project,'DELIVERY_REVIEW',x=>ctx.store.save(x));
    job.status='completed';return;
}

export async function runExportStage(ctx:any, project:any, job:any, projectDir:string, cwd:string, onLog:(text:string)=>void){
    const revision=ctx.requireCheckpoint(project,'delivery');
    const engineLabel=revision.editorPreview?'Workbench 预览':revision.artifact?.nmt?'NMT HTML 引擎':revision.artifact?.timeline?'共享时间轴引擎':revision.artifact?.renderEngine==='comp'?'HTML 合成引擎':revision.artifact?.source?'原生 Remotion 工程':revision.artifact?.previewPath?'已有预览':'未知';
    onLog(`[高清导出] 开始导出：${engineLabel}（只做校验与渲染，不调用 AI）\n`);
    if(revision.editorPreview){
     onLog('[高清导出] 校验 Workbench 批准后产物哈希…\n');
     const editorJsonHash=hash(JSON.parse(await readFile(revision.editorFile,'utf8'))),videoHash=await fileHash(path.join(projectDir,'previews',revision.jobId+'.mp4'));
     if(revision.hashVersion===CURRENT_HASH_VERSION)await ctx.verifyRevision(revision);
     else assert(editorJsonHash===revision.editorJsonHash&&videoHash===revision.editorVideoHash&&hash({editor:editorJsonHash,video:videoHash})===revision.hash,'Workbench 审批后产物发生变化，必须重新审核');
     await cp(path.join(projectDir,'previews',revision.jobId+'.mp4'),path.join(cwd,'final.mp4'));
    }else{
     onLog('[高清导出] 校验批准后的工程与产物哈希…\n');
     assert(await ctx.verifyRevision(revision),'批准后的文件发生变化，必须返修并重新审批');
     if(recipeApplies(project)&&needsRecipeSelfCheck({manifest:revision.artifactManifest,artifact:revision.artifact})){
      const input=await buildStudioCheckInput(project,{project,assets:project.assets},'production');
      const report=await runStudioCheck({cwd:revision.cwd,input});
      const errors=report.items.filter(item=>item.severity==='error');
      assert(!errors.length,'自查检查未通过：'+errors.map(item=>item.message).join('；'));
     }
     onLog(`[高清导出] 使用${engineLabel}渲染高清成片…\n`);
     await ctx.renderer.render(revision.cwd,revision.artifact,path.join(cwd,'final.mp4'),'final',{manifest:revision.artifactManifest,onLog,signal:ctx.abort.signal,loudness:recipeApplies(project)});
    }
    if(ctx.abort.signal.aborted)throw new Error('用户取消');
    project.outputJob=job.id;
    await cp(path.join(cwd,'final.mp4'),path.join(projectDir,'output/final.mp4'));
    onLog('[高清导出] 已写入 output/final.mp4，导出完成\n');
    await ctx.syncWorkspace(projectDir,project,onLog);
    setState(project,'COMPLETED',x=>ctx.store.save(x));
    job.status='completed';ctx.store.job(job);ctx.store.save(project);return;
}
