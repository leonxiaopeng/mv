import {mkdir,writeFile,readFile} from 'node:fs/promises';
import path from 'node:path';
import {existsSync} from 'node:fs';
import {assert,hash,validateScript,mergeLockedNarration,scriptNarrationChanged} from '../../../../packages/shared/src/contracts.ts';
import {hasRecordedNarration} from './script.ts';
import {scopeScriptParagraph} from './agent-view.ts';

// Dynamic creative script operations: read state, persist, edit and ingest
// agent-written creative-script.json with locked narration.

export function scriptFor(_ctx:any, project:any){return project.script||project.revisions?.plan?.plan?.script||null}

export function scriptState(ctx:any, project:any){const script=ctx.scriptFor(project);return {script,narrationLocked:hasRecordedNarration(project,script),updatedAt:project.scriptUpdatedAt||null}}

export async function writePlanFiles(_ctx:any, projectDir:string,cwd:string|null,plan:any){
  const text=JSON.stringify(plan,null,2);
  await writeFile(path.join(projectDir,'creative-plan.json'),text);
  if(cwd&&existsSync(cwd))await writeFile(path.join(cwd,'creative-plan.json'),text);
}

export async function persistScript(ctx:any, project:any,projectDir:string,script:any){
  project.script=script;project.scriptUpdatedAt=new Date().toISOString();
  await writeFile(path.join(projectDir,'creative-script.json'),JSON.stringify(script,null,2));
  const revision=project.revisions?.plan;
  // While the plan is still awaiting review, the approval hash must bind the
  // latest script. An already approved plan snapshot is never silently edited.
  if(revision&&project.checkpoints?.plan?.status!=='approved'){
   const plan={...revision.plan,script};
   project.revisions.plan={...revision,plan,hash:hash(plan)};
   await ctx.writePlanFiles(projectDir,revision.cwd||null,plan);
  }
}

export async function editScript(ctx:any, id:string,incoming:any){
  const project=ctx.store.get(id);
  assert(!ctx.store.jobs(id).some((job:any)=>['queued','running'].includes(job.status)),'已有任务正在执行，请等待完成后再修改脚本');
  const script=validateScript(JSON.parse(JSON.stringify(incoming??null)));
  const previous=ctx.scriptFor(project);
  if(previous&&hasRecordedNarration(project,previous)&&scriptNarrationChanged(previous,script)){
   throw new Error('已有录音的真实口播内容需保留：不能修改口播原文与时间范围，可调整画面文字、关键词、素材匹配与表达建议');
  }
  const projectDir=ctx.projectDirFor(project);await mkdir(projectDir,{recursive:true});
  await ctx.persistScript(project,projectDir,script);
  ctx.store.save(project);
  await ctx.syncWorkspace(projectDir,project,()=>{});
  return {...ctx.scriptState(project),project};
}

export async function ingestStageScript(ctx:any, project:any,cwd:string,projectDir:string,onLog=(_text:string)=>{},options:any={}){
  const file=path.join(cwd,'creative-script.json');
  if(!existsSync(file))return false;
  let raw:any;
  try{raw=JSON.parse(await readFile(file,'utf8'))}
  catch(error:any){throw new Error('创作脚本 creative-script.json 不是有效 JSON：'+error.message)}
  assert(raw&&typeof raw==='object'&&!Array.isArray(raw),'创作脚本必须是对象');
  const previous=ctx.scriptFor(project);
  let candidate=raw,preserved=false;
  if(options.targetParagraph){
   candidate=scopeScriptParagraph(previous,raw,options.targetParagraph);
   onLog(`\n[创作脚本] 已按单段修改范围锁定其他段落：${options.targetParagraph.label||('段落 '+(Number(options.targetParagraph.index)+1))}\n`);
  }
  let next=candidate;
  if(previous&&hasRecordedNarration(project,previous)){
   const merged=mergeLockedNarration(previous,candidate);
   next=merged.script;preserved=merged.changed;
  }
  validateScript(next);
  if(hash(next)===hash(previous))return false;
  await ctx.persistScript(project,projectDir,next);
  ctx.store.save(project);
  if(preserved)onLog('\n[创作脚本] 已保留已有录音的真实口播原文与时间范围，仅采纳视觉表达等修订。\n');
  else onLog('\n[创作脚本] 已同步 Agent 更新后的创作脚本。\n');
  return true;
}
