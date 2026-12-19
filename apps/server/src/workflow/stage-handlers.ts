import {randomUUID} from 'node:crypto';
import {mkdir,cp,writeFile,readFile} from 'node:fs/promises';
import path from 'node:path';
import {existsSync} from 'node:fs';
import {fileHash} from '../artifacts/collector.ts';
import {run} from '../agents/process.ts';
import {relativeAssetPath} from '../../../../packages/shared/src/assets.ts';
import {assert,hash} from '../../../../packages/shared/src/contracts.ts';
import {isApproved} from './guards.ts';
import {setState} from './transitions.ts';
import {buildTimelineProject} from '../artifacts/timeline.ts';
import {ensureNativePublicAssets} from './native-public.ts';
import {hasReferenceBreakdown,injectReferenceBreakdown,referenceBreakdownNote} from '../breakdown/reference.ts';
import {injectStyleContext,styleLibraryNote} from '../styles/library.ts';
import {compactMessages,_stylePromptMeta} from './agent-view.ts';
import {outputDiscipline,workspaceGovernance} from './prompts.ts';
import {contextPath,ensureContextDir} from './context.ts';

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
    await ctx.renderer.render(cwd,revision.artifact,path.join(cwd,'.studio-render/preview.mp4'),stage==='storyboard'?'pilot':'preview');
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
    }else artifact.renderEngine='native';
    const skill=ctx.skills[config.skill];
    if(typeof skill?.validateOutput==='function')skill.validateOutput(artifact,'production');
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
    ctx.openCheckpoint(project,'delivery');
    setState(project,'DELIVERY_REVIEW',x=>ctx.store.save(x));
    job.status='completed';return;
}

export async function runExportStage(ctx:any, project:any, job:any, projectDir:string, cwd:string, onLog:(text:string)=>void){
    const revision=ctx.requireCheckpoint(project,'delivery');
    const engineLabel=revision.editorPreview?'Workbench 预览':revision.artifact?.timeline?'共享时间轴引擎':revision.artifact?.source?'原生 Remotion 工程':revision.artifact?.previewPath?'已有预览':'未知';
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
     await ctx.renderer.render(revision.cwd,revision.artifact,path.join(cwd,'final.mp4'),'final');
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
    const task:any={id:job.id,stage:'conversation',skillId:config.skill,brief:project.brief,model:config.model,script:currentScript,projectStatus:project.status,targetParagraph,targetInstruction,assets:(project.assets||[]).map(relativeAssetPath),styleReferences:(project.styleReferences||[]).map((reference:any)=>({name:reference.name,path:'public/assets/'+reference.relativePath})),conversation:promptMessages,interactionAnswer:job.interactionAnswer,sessionId:job.sessionId};
    let skillPrompt='';
    if(skill&&typeof skill.prepareTask==='function'){
     try{skillPrompt=await skill.prepareTask(task)}
     catch(error:any){onLog(`\n[对话] Skill 任务书生成失败（继续使用平台协作提示）：${error.message}\n`)}
    }
    const readDirs=typeof skill?.readDirs==='function'?await skill.readDirs():undefined;
    const conversationGuidance=`\n【创作对话协作】结合所选 Skill「${config.skill||''}」的 SKILL.md 与专业规范，以及用户消息响应用户。
工作目录包含 creative-script.json（当前动态创作脚本）、skills_producer/context/asset-manifest.json（平台真实素材分析，含视频关键帧路径），以及存在时的 creative-plan.json / skills_producer/context/approved-storyboard.json。用户不必逐项标注素材，请按 Skill 规则理解并匹配。
1. 用户可能补充创作意图、调整画面文字/关键词、纠正素材匹配、优化表达或提问。能落实的修改必须主动写入工作目录的 creative-script.json，而不是只给建议或只回复文字。
2. 按 Skill 规范维护脚本内容；平台适配字段至少保留按语义段落整理的口播与起止时间、对应镜头、各段使用的真实素材路径及片段和必要的画面表达信息，可保留 Skill 自定义字段。
3. 已有录音或字幕的真实口播内容必须保留：paragraphs[].narration 与起止时间、sentences、text 保持原文和原时间，只调整素材匹配或必要备注；仅在完全没有已有录音时才可改写整理口播表达。
4. 素材只引用 skills_producer/context/asset-manifest.json 或 public/assets 中真实存在的相对路径，可附片段起止秒与用途说明；缺素材写入脚本说明或问题，不伪造文件或素材 ID。
5. 修改后写出合法 JSON 的 creative-script.json 并简短回复修改了哪些段落/字段。需要用户进一步决定时按统一交互协议提出交互请求。不要修改平台审批记录、数据库或控制代码；Skill 工作台由平台托管，不要自行启动/关闭或写入 Skill 目录。`;
    const paragraphGuidance=targetParagraph?`\n【单段修改任务 · 只改这一段】用户要求只修改创作脚本 ${targetParagraph.label||('段落 '+targetParagraph.index+1)}${targetParagraph.sceneId?`（镜头 ${targetParagraph.sceneId}）`:''}：${JSON.stringify(targetInstruction)}。
请先读取 creative-script.json 与 skills_producer/context/asset-manifest.json，只针对 paragraphs[${targetParagraph.index}] 调整用户要求的字段（画面提示词、关键词、补充说明、素材匹配、创作意图、本段待讨论问题等）；其他段落、sentences、text、全局 questions/notes、脚本来源与 Skill 扩展字段必须原样保留。已有录音或字幕时，该段 narration 与 startSeconds/endSeconds 不得改写，只优化视觉表达；确无录音时才可按指令调整该段口播表达。该段 materials 只能引用 asset-manifest.json 中真实存在的文件；如果要求更换素材，请从素材清单挑选最贴切的素材并在 note 写明用途；找不到合适素材时写入该段 questions，不要编造文件或素材 ID。你仍需写出合法的完整 creative-script.json（平台只会采纳目标段落，其他段落即使被你改动也会被还原），然后简短回复“已修改段落 ${targetParagraph.index+1}：……”说明具体改动。不要修改平台审批记录、数据库或控制代码。`:'';
    const prompt=`${skillPrompt?skillPrompt+'\n':''}你正在与视频项目用户对话。项目：${project.title}。当前状态：${project.status}。创作要求：${project.brief}。历史对话：${JSON.stringify(promptMessages)}。请回复用户最新消息并主动完成脚本修改。\n${conversationGuidance}${referenceBreakdownNote(project.referenceBreakdown)}${styleLibraryNote(project.template?.style?_stylePromptMeta(project.template.style,conversationStyleContext):null)}${paragraphGuidance}${outputDiscipline}${workspaceGovernance}`;
    const result=await agent.execute(task,{cwd,prompt,onLog,signal:ctx.abort.signal,readDirs});
    for(const message of messages.filter((entry:any)=>entry.status==='queued'))ctx.store.updateMessage({...message,status:'delivered',taskId:job.id});
    const scriptChanged=await ctx.ingestStageScript(project,cwd,projectDir,onLog,{targetParagraph});
    if(scriptChanged)await ctx.syncWorkspace(projectDir,project,onLog);
    if(result?.interaction){ctx.pauseForInteraction(project,job,result.interaction,result.sessionId);return}
    ctx.store.message({id:randomUUID(),projectId:project.id,taskId:job.id,role:'agent',text:result?.summary||getLog()||'已收到消息',createdAt:new Date().toISOString()});
    // If a pending interaction (question) is still waiting, stay in WAITING_INPUT
    // instead of restoring the previous status; the user can still chat freely.
    const waiting=ctx.store.interactions(project.id).some((item:any)=>item.status==='pending');
    project.status=waiting?'WAITING_INPUT':(job.previousStatus||project.status);ctx.store.save(project);
    job.status='completed';return;
}
