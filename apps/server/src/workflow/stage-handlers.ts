import {prepareSoundTools} from '../skills/sound-tools.ts';
import {randomUUID} from 'node:crypto';
import {mkdir,cp,writeFile,readFile} from 'node:fs/promises';
import path from 'node:path';
import {existsSync} from 'node:fs';
import {fileHash} from '../artifacts/collector.ts';
import {run} from '../agents/process.ts';
import {relativeAssetPath} from '../../../../packages/shared/src/assets.ts';
import {assert,hash,aspectWarning} from '../../../../packages/shared/src/contracts.ts';
import {isApproved} from './guards.ts';
import {setState} from './transitions.ts';
import {buildTimelineProject} from '../artifacts/timeline.ts';
import {ensureNativePublicAssets} from './native-public.ts';
import {hasReferenceBreakdown,injectReferenceBreakdown,referenceBreakdownNote} from '../breakdown/reference.ts';
import {injectStyleContext,styleLibraryNote} from '../styles/library.ts';
import {compactMessages,_stylePromptMeta} from './agent-view.ts';
import {workspaceGovernance} from './prompts.ts';
import {sharedToolsNote,interactionProtocol} from '../skills/shared-tools.ts';
import {stageContract} from '../skills/task-prompt.ts';
import {presetGuidanceNote,isMaterialPreset} from '../skills/presets.ts';
import {contextPath,ensureContextDir} from './context.ts';
import {createActivitySink} from '../agents/activity-store.ts';

// Non-creative job stages. Each handler completes the job and returns; the
// job runner owns status archival, cleanup and scheduling of the next job.

export async function runReviewRepairStage(ctx:any, project:any, job:any, projectDir:string, onLog:(text:string)=>void){
    await ctx.runReviewRepair(project,job,onLog,projectDir);
    ctx.store.save(project);if(job.status!=='waiting')job.status='completed';
    return;
}

export async function runPreviewRefreshStage(ctx:any, project:any, job:any, projectDir:string, cwd:string, metaDir:string, onLog:(text:string)=>void){
    const stage=job.reviewStage||(project.revisions.production?'production':project.revisions.storyboard?'storyboard':'');
    const revision=project.revisions[stage];
    assert(revision?.artifact,'对应版本不存在');
    await mkdir(path.join(cwd,'.studio-render'),{recursive:true});
    onLog(`[整片预览] 重新合成${stage==='storyboard'?'首镜':'整片'}预览…\n`);
    // A comp cache must describe the exact current render inputs.
    if(revision.artifact.renderEngine==='comp')await ctx.artifacts[revision.artifactAdapterId||revision.artifactManifest.adapterId].verify(revision.artifactManifest);
    const materialQa=isMaterialPreset(project.preset);
    await ctx.renderer.render(cwd,revision.artifact,path.join(cwd,'.studio-render/preview.mp4'),materialQa?'final':(stage==='storyboard'?'pilot':'preview'),{manifest:revision.artifactManifest,onLog,signal:ctx.abort.signal,...(materialQa?{forceSingleSample:true}:{})});
    if(ctx.abort.signal.aborted)throw new Error('用户取消');
    await cp(path.join(cwd,'.studio-render/preview.mp4'),path.join(projectDir,'previews',revision.jobId+'.mp4'));
    project.revisions[stage]={...revision,previewStale:false,previewRefreshedAt:new Date().toISOString()};
    await writeFile(path.join(metaDir,stage==='storyboard'?'storyboard.json':'render-manifest.json'),JSON.stringify(project.revisions[stage],null,2));
    await ctx.syncWorkspace(projectDir,project,onLog);
    job.status='completed';ctx.store.job(job);ctx.store.save(project);return;
}

export async function runWorkbenchPreviewStage(ctx:any, project:any, job:any, projectDir:string, cwd:string, metaDir:string, onLog:(text:string)=>void){
    const revision=project.revisions.production;
    assert(revision?.artifact,'成片版本不存在');
    const config=project.config.production||project.config.storyboard;
    const collector=ctx.artifacts[config.artifact];
    await ensureNativePublicAssets(cwd);
    const artifactManifest=await collector.collect(cwd,'production').catch((error:any)=>{throw new Error('原生工作台修改后产物无法读取：'+error.message)});
    artifactManifest.adapterId=config.artifact;
    const artifact=artifactManifest.storyboard;
    if(!artifact.narrationAsset&&project.revisions.plan?.plan?.understanding?.narrationAsset)artifact.narrationAsset=project.revisions.plan.plan.understanding.narrationAsset;
    if(artifactManifest.engine==='timeline'){
     const timelineProject=await buildTimelineProject({cwd,storyboard:artifact,assetManifest:project.assetManifest}).catch((error:any)=>{throw new Error('原生工作台修改后时间轴编译失败：'+error.message)});
     artifact.timeline=timelineProject.timeline;artifact.renderEngine='timeline';artifact.timelineWarnings=timelineProject.warnings;artifact.placeholderScenes=timelineProject.placeholderScenes;
    }else if(artifactManifest.engine==='nmt'){artifact.renderEngine='nmt';artifact.nmt=artifactManifest.nmt}
    else artifact.renderEngine='native';
    const skill=ctx.skills[config.skill];
    if(typeof skill?.validateOutput==='function')skill.validateOutput(artifact,'production');
    const aspectNote=aspectWarning(project.aspect,artifact);
    if(aspectNote)artifact.reviewWarnings=[...new Set([...(artifact.reviewWarnings||[]),aspectNote])];
    artifact.source=artifactManifest.source;artifact.previewPath=artifactManifest.preview;artifact.requireAudio=Boolean(artifact.narrationAsset);
    await mkdir(path.join(cwd,'.studio-render'),{recursive:true});
    onLog('[原生工作台] 检测到工程修改，重新收集产物并渲染整片预览…\n');
    await ctx.renderer.render(cwd,artifact,path.join(cwd,'.studio-render/preview.mp4'),'preview');
    if(ctx.abort.signal.aborted)throw new Error('用户取消');
    await cp(path.join(cwd,'.studio-render/preview.mp4'),path.join(projectDir,'previews',job.id+'.mp4'));
    const newRevision={...revision,artifactManifest,artifactAdapterId:config.artifact,artifact,cwd,jobId:job.id,hash:await ctx.fingerprint(cwd,artifact,artifactManifest),createdAt:new Date().toISOString(),previewStale:false,workbenchSyncAt:new Date().toISOString()};
    project.revisionHistory||=[];project.revisionHistory.push({stage:'production',revision});
    project.revisions.production=newRevision;
    await writeFile(path.join(metaDir,'render-manifest.json'),JSON.stringify(newRevision,null,2));
    ctx.invalidate(project,'production');
    delete project.outputJob;
    ctx.openCheckpoint(project,'delivery');
    setState(project,'DELIVERY_REVIEW',x=>ctx.store.save(x));
    await ctx.syncWorkspace(projectDir,project,onLog);
    job.status='completed';ctx.store.job(job);ctx.store.save(project);return;
}

export async function runAnalysisStage(ctx:any, project:any, job:any, projectDir:string, onLog:(text:string)=>void){
    project.assetManifest=await ctx.refreshAssetManifest(project,projectDir);
    delete project.assetsDirty;
    await ctx.syncWorkspace(projectDir,project,onLog);
    job.status='completed';ctx.store.job(job);
    ctx.enqueue(project,'plan');
    return;
}

export async function runEditorApplyStage(ctx:any, project:any, job:any, projectDir:string, onLog:(text:string)=>void){
    await ctx.runWorkbenchApply(project,job,projectDir,onLog);
    ctx.store.save(project);if(job.status!=='waiting')job.status='completed';
    return;
}

export async function runEditorPreviewStage(ctx:any, project:any, job:any, projectDir:string, _onLog:(text:string)=>void){
    const draft=project.editorDraft,editor=ctx.editors[draft?.editorId];
    assert(draft&&editor&&hash(draft.project)===draft.snapshotHash,'编辑器工程版本无效');
    assert(isApproved(project,'storyboard'),'分镜尚未批准');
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
    project.revisions.production={...base,jobId:job.id,hash:hash({editor:draft.snapshotHash,video:videoHash}),editorPreview:true,editorFile,editorJsonHash:draft.snapshotHash,editorVideoHash:videoHash,createdAt:new Date().toISOString()};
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
     assert(editorJsonHash===revision.editorJsonHash&&videoHash===revision.editorVideoHash&&hash({editor:editorJsonHash,video:videoHash})===revision.hash,'Workbench 审批后产物发生变化，必须重新审核');
     await cp(path.join(projectDir,'previews',revision.jobId+'.mp4'),path.join(cwd,'final.mp4'));
    }else{
     onLog('[高清导出] 校验批准后的工程与产物哈希…\n');
     assert(await ctx.fingerprint(revision.cwd,revision.artifact,revision.artifactManifest)===revision.hash,'批准后的文件发生变化，必须返修并重新审批');
     onLog(`[高清导出] 使用${engineLabel}渲染高清成片…\n`);
     await ctx.renderer.render(revision.cwd,revision.artifact,path.join(cwd,'final.mp4'),'final',{manifest:revision.artifactManifest,onLog,signal:ctx.abort.signal,...(isMaterialPreset(project.preset)?{forceSingleSample:true}:{})});
    }
    if(ctx.abort.signal.aborted)throw new Error('用户取消');
    project.outputJob=job.id;
    await cp(path.join(cwd,'final.mp4'),path.join(projectDir,'output/final.mp4'));
    onLog('[高清导出] 已写入 output/final.mp4，导出完成\n');
    await ctx.syncWorkspace(projectDir,project,onLog);
    setState(project,'COMPLETED',x=>ctx.store.save(x));
    job.status='completed';ctx.store.job(job);ctx.store.save(project);return;
}

export async function runConversationStage(ctx:any, project:any, job:any, projectDir:string, cwd:string, onLog:(text:string)=>void, getLog:()=>string){
    const config=project.config.plan||project.config.storyboard||{};
    const agent=ctx.agents[config.agent],skill=ctx.skills[config.skill];
    assert(agent,'对话执行器不存在');
    const messages=ctx.store.messages(project.id);
    const promptMessages=compactMessages(messages);
    const queuedUser=messages.filter((entry:any)=>entry.role==='user'&&entry.status==='queued');
    const targetMessage=queuedUser.filter((entry:any)=>entry.targetParagraph).at(-1)||null;
    const targetParagraph=targetMessage?.targetParagraph||null;
    const targetInstruction=targetMessage?.text||'';
    const currentScript=ctx.scriptFor(project);
    await ensureContextDir(cwd);
    if(project.assetManifest)await ctx.writeAgentManifest(cwd,project.assetManifest);
    if(hasReferenceBreakdown(project.referenceBreakdown))await injectReferenceBreakdown(cwd,project.referenceBreakdown);
    const conversationStyleContext=await injectStyleContext(cwd,project.template?.style).catch(()=>null);
    if(project.revisions.plan)await writeFile(path.join(cwd,'creative-plan.json'),JSON.stringify(project.revisions.plan.plan,null,2));
    const board=project.revisions.keyframes?.artifact||project.revisions.storyboard?.artifact;
    if(board)await writeFile(contextPath(cwd,'approved-storyboard.json'),JSON.stringify(board,null,2));
    if(currentScript&&!existsSync(path.join(cwd,'creative-script.json')))await writeFile(path.join(cwd,'creative-script.json'),JSON.stringify(currentScript,null,2));
    if(!job.sessionId&&project.agentSession&&project.agentSession.agent===agent.id&&project.agentSession.skill===config.skill)job.sessionId=project.agentSession.sessionId;
    const task:any={id:job.id,stage:'conversation',skillId:config.skill,renderTarget:project.template?.renderTarget||null,brief:project.brief,model:config.model,...(currentScript?{script:currentScript}:{}),projectStatus:project.status,...(targetParagraph?{targetParagraph,targetInstruction}:{}),assets:(project.assets||[]).map(relativeAssetPath),styleReferences:(project.styleReferences||[]).map((reference:any)=>({name:reference.name,path:'public/assets/'+reference.relativePath})),conversation:promptMessages,interactionAnswer:job.interactionAnswer,sessionId:job.sessionId};
    const contextFile='skills_producer/context/task.json';
    await writeFile(contextPath(cwd,'task.json'),JSON.stringify({...task,script:undefined,scriptFile:currentScript?'creative-script.json':null},null,2));
    const promptTask={...task,contextFile};
    const readDirs=[...await prepareSoundTools(cwd),...(typeof skill?.readDirs==='function'?await skill.readDirs():[])];
    if(ctx.library)readDirs.push(ctx.library.root);
    const paragraphGuidance=targetParagraph?`\n【单段修改任务】用户要求只修改创作脚本 ${targetParagraph.label||'段落 '+(targetParagraph.index+1)}：${targetInstruction}。只更新 paragraphs[${targetParagraph.index}]，保留真实口播原文及时间；平台只会采纳目标段落。`:'';
    const common=`\n项目需求：${project.brief}。最新用户消息：${queuedUser.at(-1)?.text||''}。完整上下文：${contextFile}。按反馈更新 creative-script.json 或 creative-plan.json 及 Skill 原生产物。已有录音或字幕的真实口播内容及时间按原素材保留。\n${sharedToolsNote()}\n${interactionProtocol}${presetGuidanceNote(project.preset)}${referenceBreakdownNote(project.referenceBreakdown)}${styleLibraryNote(project.template?.style?_stylePromptMeta(project.template.style,conversationStyleContext):null)}${paragraphGuidance}${workspaceGovernance}`;
    const freshPrompt=async()=>{
     try{return ((typeof skill?.prepareTask==='function'?await skill.prepareTask(promptTask):'')||stageContract(task))+common}
     catch(error:any){onLog(`\n[对话] Skill 入口获取失败：${error.message}\n`);return stageContract(task)+common}
    };
    const prompt=job.sessionId&&typeof skill?.prepareResumeTask==='function'
     ? await skill.prepareResumeTask(promptTask)+common
     : await freshPrompt();
    const onSession=(sessionId:string)=>{if(job.sessionId===sessionId)return;job.sessionId=sessionId;ctx.store.job(job);project.agentSession={agent:agent.id,skill:(config.skill||''),sessionId,stage:'conversation',jobId:job.id,at:new Date().toISOString()};ctx.store.save(project)};
    const activity=createActivitySink(job,()=>ctx.store.job(job));
    let result;
    try{result=await agent.execute(task,{cwd,prompt,onLog,signal:ctx.abort.signal,readDirs,onSession,fallbackPrompt:freshPrompt,onEvent:activity.onEvent})}finally{activity.finish()}
    if(result?.sessionId){job.sessionId=result.sessionId;project.agentSession={agent:agent.id,skill:(config.skill||''),sessionId:result.sessionId,stage:'conversation',jobId:job.id,at:new Date().toISOString()};ctx.store.job(job);ctx.store.save(project)}
    for(const message of messages.filter((entry:any)=>entry.status==='queued'))ctx.store.updateMessage({...message,status:'delivered',taskId:job.id});
    const scriptChanged=await ctx.ingestStageScript(project,cwd,projectDir,onLog,{targetParagraph});
    const planSync=await ctx.ingestStagePlan(project,cwd,projectDir,skill,onLog);
    if(scriptChanged||planSync.changed)await ctx.syncWorkspace(projectDir,project,onLog);
    if(result?.interaction){ctx.pauseForInteraction(project,job,result.interaction,result.sessionId);return}
    ctx.store.message({id:randomUUID(),projectId:project.id,taskId:job.id,role:'agent',text:result?.summary||getLog()||'已收到消息',createdAt:new Date().toISOString()});
    // If a pending interaction (question) is still waiting, stay in WAITING_INPUT
    // instead of restoring the previous status; the user can still chat freely.
    const waiting=ctx.store.interactions(project.id).some((item:any)=>item.status==='pending');
    project.status=waiting?'WAITING_INPUT':(planSync.requiresReapproval?'PLAN_REVIEW':(job.previousStatus||project.status));ctx.store.save(project);
    job.status='completed';return;
}
