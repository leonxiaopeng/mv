import {createActivitySink} from '../agents/activity-store.ts';
import {sharedToolsNote} from '../skills/shared-tools.ts';
import {prepareSoundTools} from '../skills/sound-tools.ts';
import {randomUUID} from 'node:crypto';
import path from 'node:path';
import {mkdir,cp,writeFile} from 'node:fs/promises';
import {assert,hash,aspectWarning,planContract} from '../../../../packages/shared/src/contracts.ts';
import {setState} from './transitions.ts';
import {isApproved} from './guards.ts';
import {buildTimelineProject} from '../artifacts/timeline.ts';
import {ensureNativePublicAssets} from './native-public.ts';
import {contextPath} from './context.ts';
import {readManifestData,diffWorkbenchProject} from '../editors/workbench-manifest.ts';
import {reviewAgentLabel} from './agent-view.ts';

// Workbench integration helpers: watching a Skill's live multi-track workbench
// and applying a saved workbench edit through an Agent, then re-collecting and
// re-rendering the whole film. Moved out of Workflow; each function takes the
// Workflow instance as ctx.

export async function watchLiveWorkbench(ctx:any, project:any,cwd:string,onLog:(text:string)=>void){
  const editor=ctx.editorFor(project);
  if(!editor||typeof editor.open!=='function')return {close(){}};
  let stopped=false,attached=false,busy=false,lastError='';
  const attempt=async()=>{
   if(stopped||attached||busy)return;
   busy=true;
   try{
    if(typeof editor.workbenchReady==='function'&&!await editor.workbenchReady(cwd))return;
    const opened=await editor.open(project.id,cwd);
    attached=true;
    const url=`http://127.0.0.1:${editor.port||5199}/?tracks`;
    ctx.liveWorkbenches||=new Map();
    ctx.liveWorkbenches.clear();
    ctx.liveWorkbenches.set(project.id,{url,openUrl:opened?.url||url,editorId:editor.id,attachedAt:new Date().toISOString()});
    onLog(`\n[工作台] 已接入 Skill 原生多轨工作台：${url}\n`);
    if(typeof editor.openBrowser==='function'){
     const openedBrowser=await editor.openBrowser(url);
     if(openedBrowser)onLog('[工作台] 已在浏览器打开实时多轨看板（骨架/镜头/字幕/音效存盘后自动刷新）\n');
    }
   }catch(e:any){
    if(e.message!==lastError){lastError=e.message;onLog(`\n[工作台] 等待合成骨架与拆解契约就绪：${e.message}\n`)}
   }finally{busy=false}
  };
  void attempt();
  const timer=setInterval(()=>{void attempt()},1000);
  timer.unref?.();
  return {close(){stopped=true;clearInterval(timer)}};
}

export async function runWorkbenchApply(ctx:any, project:any,job:any,projectDir:string,onLog:(text:string)=>void){
  const draft=project.editorDraft,editor=ctx.editors[draft?.editorId];
  assert(draft&&editor&&hash(draft.project)===draft.snapshotHash,'工作台工程版本无效');
  const base=project.revisions.production;
  assert(base?.artifact,'成片版本不存在');
  assert(isApproved(project,'storyboard'),'分镜尚未批准');
  const config=project.config.production||project.config.storyboard;
  const agentId=config.agent||Object.keys(ctx.agents||{})[0],agent=ctx.agents[agentId];
  assert(agent,'未配置执行器，无法应用工作台修改');
  await agent.check();
  const skill=ctx.skills[config.skill];
  const cwd=projectDir;
  const override={...(base.workbenchOverrides||{}),at:new Date().toISOString(),sourceHash:draft.sourceHash,project:draft.project};
  // A compact, reviewable diff of what the user changed against the manifest
  // import, so the Agent knows exactly which clip/time/prop moved.
  const manifestData=await readManifestData(cwd).catch(()=>null);
  const changes=diffWorkbenchProject(manifestData,draft.project);
  await writeFile(path.join(projectDir,'wb-overrides.json'),JSON.stringify({project:draft.project,changes},null,2));
  await writeFile(contextPath(cwd,'workbench-changes.json'),JSON.stringify({summary:changes,project:draft.project},null,2));
  await writeFile(contextPath(cwd,'approved-storyboard.json'),JSON.stringify(project.revisions.storyboard?.artifact||project.revisions.keyframes?.artifact||base.artifact,null,2));
  if(project.revisions.plan)await writeFile(path.join(cwd,'creative-plan.json'),JSON.stringify(planContract(project.revisions.plan.plan),null,2));
  const agentLabel=reviewAgentLabel(agentId);
  onLog(`\n[工作台修改] 交给 ${agentLabel} 把动效工作台的修改应用到工程源码…\n`);
  const prompt=`你在把动效工作台里的手动修改应用回工程源码。工作目录 skills_producer/context/workbench-changes.json 是本轮修改的摘要（changes：用户相对成片清单改了哪些 clip 的时间/时长/属性/增删），同文件的 project 是工作台保存的完整时间线工程；skills_producer/context/approved-storyboard.json 是已批准的整片结构。
## 要求
1. 只按 workbench-changes.json 里的修改改动原生 Remotion 工程源码（组件 props 默认值/文案、Main 或镜头表里的时间与时长、顺序、增删的镜头/叠加层、主题配色、音效/BGM 的钉帧与音量等）。没有变化的镜头与内容保持原样；不要重新设计或调整镜头结构。
2. 如果修改涉及项目里由组件默认值或常量驱动的参数，改对应源码里的那个值（或传入的 props），不要只改 workbench.ts 清单。
3. 工作台里被删除/隐藏的 clip 要从成片里移除或设为不可见；新增的 clip 按工作台的卡片 id 与 props 用工程已有组件实现。
4. 保留 storyboard.json 的镜头 id、时间轴与已批准结构（时长变化时同步更新对应镜头的 durationFrames/startFrame）；输出仍是可渲染的整片工程与 studio-artifacts.json。
5. 禁止修改平台控制代码、数据库、审批记录；禁止写工作目录之外的文件；不要运行最终导出，平台会统一收集产物并渲染预览交给用户重新审核。
${sharedToolsNote()}
画面事件或声音时序变化后，重新生成 cue 并运行已注册声音检查，未运行或失败如实报告。
最后只回复一两句中文：改了什么（文件与数值），哪些修改做不到以及原因。`;
  const activity=createActivitySink(job,()=>ctx.store.job(job));
  let outcome;
  try{outcome=await agent.execute({id:job.id,stage:'production',brief:project.brief,model:config.model} as any,{cwd,prompt,onLog,signal:ctx.abort.signal,readDirs:[...await prepareSoundTools(cwd),...(typeof skill?.readDirs==='function'?await skill.readDirs():[])],onEvent:activity.onEvent})}finally{activity.finish()}
  if(ctx.abort.signal.aborted)throw new Error('用户取消');
  if(outcome?.interaction){ctx.pauseForInteraction(project,job,outcome.interaction,outcome.sessionId);return}
  if(outcome?.summary)ctx.store.message({id:randomUUID(),projectId:project.id,taskId:job.id,role:'agent',text:outcome.summary,createdAt:new Date().toISOString()});
  const collector=ctx.artifacts[config.artifact];
  await ensureNativePublicAssets(cwd);
  const artifactManifest=await collector.collect(cwd,'production').catch((error:any)=>{throw new Error('工作台修改应用后产物无法读取：'+error.message)});
  artifactManifest.adapterId=config.artifact;
  const artifact=artifactManifest.storyboard;
  if(!artifact.narrationAsset&&project.revisions.plan?.plan?.understanding?.narrationAsset)artifact.narrationAsset=project.revisions.plan.plan.understanding.narrationAsset;
  if(artifactManifest.engine==='timeline'){
   const timelineProject=await buildTimelineProject({cwd,storyboard:artifact,assetManifest:project.assetManifest}).catch((error:any)=>{throw new Error('工作台修改应用后时间轴编译失败：'+error.message)});
   artifact.timeline=timelineProject.timeline;artifact.renderEngine='timeline';artifact.timelineWarnings=timelineProject.warnings;artifact.placeholderScenes=timelineProject.placeholderScenes;
  }else if(artifactManifest.engine==='nmt'){artifact.renderEngine='nmt';artifact.nmt=artifactManifest.nmt}
    else artifact.renderEngine='native';
  if(typeof skill?.validateOutput==='function')skill.validateOutput(artifact,'production');
  const aspectNote=aspectWarning(project.aspect,artifact);
  if(aspectNote)artifact.reviewWarnings=[...new Set([...(artifact.reviewWarnings||[]),aspectNote])];
  artifact.source=artifactManifest.source;artifact.previewPath=artifactManifest.preview;artifact.requireAudio=Boolean(artifact.narrationAsset);
  await mkdir(path.join(cwd,'.studio-render'),{recursive:true});
  onLog('[工作台修改] 重新渲染整片预览…\n');
  await ctx.renderer.render(cwd,artifact,path.join(cwd,'.studio-render/preview.mp4'),'preview');
  if(ctx.abort.signal.aborted)throw new Error('用户取消');
  await cp(path.join(cwd,'.studio-render/preview.mp4'),path.join(projectDir,'previews',job.id+'.mp4'));
  const newRevision={...base,artifactManifest,artifactAdapterId:config.artifact,artifact,cwd,jobId:job.id,hash:await ctx.fingerprint(cwd,artifact,artifactManifest),createdAt:new Date().toISOString(),previewStale:false,workbenchSyncAt:new Date().toISOString(),workbenchOverrides:override,workbenchSummary:outcome?.summary||null};
  project.revisionHistory||=[];project.revisionHistory.push({stage:'production',revision:base});
  project.revisions.production=newRevision;
  await writeFile(path.join(projectDir,'.studio/render-manifest.json'),JSON.stringify(newRevision,null,2));
  ctx.invalidate(project,'production');
  delete project.outputJob;
  ctx.openCheckpoint(project,'delivery');
  setState(project,'DELIVERY_REVIEW',x=>ctx.store.save(x));
  await ctx.syncWorkspace(projectDir,project,onLog);
  job.status='completed';ctx.store.job(job);ctx.store.save(project);
}
