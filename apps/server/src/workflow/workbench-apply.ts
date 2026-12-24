import {executeCreativeRevision,collectArtifact,ensureReviewable,saveWorkRevision,runRecipeMediaGate} from './creative-stage.ts';
import {recipeApplies} from './recipe.ts';
import {enforceRecipeSelfCheck,markRecipeNode} from './recipe-runtime.ts';
import {assertProductionGate} from './production.ts';
import {randomUUID} from 'node:crypto';
import {writeFile} from 'node:fs/promises';
import {assert,hash} from '../../../../packages/shared/src/contracts.ts';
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
  assertProductionGate(project,'production');
  const config=project.config.production||project.config.storyboard;
  const agentId=config.agent||Object.keys(ctx.agents||{})[0],agent=ctx.agents[agentId];
  assert(agent,'未配置执行器，无法应用工作台修改');
  const cwd=projectDir;
  const override={...(base.workbenchOverrides||{}),at:new Date().toISOString(),sourceHash:draft.sourceHash,project:draft.project};
  // A compact, reviewable diff of what the user changed against the manifest
  // import, so the Agent knows exactly which clip/time/prop moved.
  const manifestData=await readManifestData(cwd).catch(()=>null);
  const changes=diffWorkbenchProject(manifestData,draft.project);
  await writeFile(contextPath(cwd,'workbench-changes.json'),JSON.stringify({summary:changes,project:draft.project},null,2));
  if(!project.revisions.storyboard&&!project.revisions.keyframes)await writeFile(contextPath(cwd,'approved-storyboard.json'),JSON.stringify(base.artifact,null,2));
  const agentLabel=reviewAgentLabel(agentId);
  onLog(`\n[工作台修改] 交给 ${agentLabel} 把动效工作台的修改应用到工程源码…\n`);
  const prompt='按 skills_producer/context/workbench-changes.json 中的差异，把工作台修改应用回工程源码。该文件同时提供工作台时间线；已批准结构见 approved-storyboard.json。'
   +'只修改用户调整的片段、参数、时序和增删项，同步作品清单与音效 cue。保持其他内容，交付可渲染工程供平台重新预览。说明实际修改和未完成项。';
  const outcome=await executeCreativeRevision({ctx,project,job,cwd,projectDir,onLog,workbench:{editorId:draft.editorId,sourceHash:draft.sourceHash,changes},extraPrompt:prompt});
  if(ctx.abort.signal.aborted)throw new Error('用户取消');
  if(outcome?.interaction){ctx.pauseForInteraction(project,job,outcome.interaction,outcome.sessionId);return}
  if(outcome?.summary)ctx.store.message({id:randomUUID(),projectId:project.id,taskId:job.id,role:'agent',text:outcome.summary,createdAt:new Date().toISOString()});
  let artifactInfo=await collectArtifact({ctx,project,cwd,job});
  if(recipeApplies(project))await enforceRecipeSelfCheck({ctx,project,prepared:artifactInfo.prepared,job,stage:'production',cwd,artifactInfo,allowPlatformReport:true});
  if(job.recipe?.steps?.length)markRecipeNode(ctx,job,'code','done','工作台修改已应用');
  artifactInfo.prepared.primarySkill?.validateOutput?.(artifactInfo.artifact,'production');
  const args={ctx,project,job,projectDir,cwd,stage:'production',artifactInfo,onLog};
  await ensureReviewable({...args,forceRender:recipeApplies(project)});
  if(recipeApplies(project)){
   const media=await runRecipeMediaGate({ctx,project,job,cwd,projectDir,artifactInfo,stage:'production',onLog,repair:async(promptText:string,sheetPath:string|null)=>{
    const fixed=await executeCreativeRevision({ctx,project,job,cwd,projectDir,onLog,extraPrompt:promptText,...(sheetPath?{taskFields:{images:[sheetPath]}}:{})});
    if(ctx.abort.signal.aborted)throw new Error('用户取消');
    if(fixed?.interaction){ctx.pauseForInteraction(project,job,fixed.interaction,fixed.sessionId);return {paused:true}}
    if(fixed?.summary)ctx.store.message({id:randomUUID(),projectId:project.id,taskId:job.id,role:'agent',text:fixed.summary,createdAt:new Date().toISOString()});
    artifactInfo=await collectArtifact({ctx,project,cwd,job});
    await enforceRecipeSelfCheck({ctx,project,prepared:artifactInfo.prepared,job,stage:'production',cwd,artifactInfo,allowPlatformReport:true});
    if(job.recipe?.steps?.length)markRecipeNode(ctx,job,'code','done','机检修复已应用');
    args.artifactInfo=artifactInfo;
    await ensureReviewable({...args,forceRender:true});
    return {artifactInfo};
   }});
   if(!media.ok)return;
   args.artifactInfo=media.artifactInfo;
  }
  ctx.invalidate(project,'production');delete project.editorDraft;
  await saveWorkRevision({...args,revisionFields:{workbenchSyncAt:new Date().toISOString(),workbenchOverrides:override,workbenchSummary:outcome?.summary||null}});
  job.status='completed';ctx.store.job(job);
}
