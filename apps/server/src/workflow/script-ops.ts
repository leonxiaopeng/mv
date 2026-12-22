import {isScriptFirstProject} from '../../../../packages/shared/src/review.ts';
import {mkdir,writeFile,readFile} from 'node:fs/promises';
import path from 'node:path';
import {existsSync} from 'node:fs';
import {assert,hash,validateScript,validateCreativePlan,mergeLockedNarration,scriptNarrationChanged,planDecision} from '../../../../packages/shared/src/contracts.ts';
import {hasRecordedNarration} from './script.ts';
import {scopeScriptParagraph} from './agent-view.ts';
import {flowFor} from './flow.ts';
import {hashPlanRevision} from './revision-hash.ts';

// Dynamic creative script operations: read state, persist, edit and ingest
// agent-written creative-script.json with locked narration.

export function scriptFor(_ctx:any, project:any){return project.script||project.revisions?.plan?.plan?.script||null}

export function scriptState(ctx:any, project:any){const script=ctx.scriptFor(project);return {script,narrationLocked:hasRecordedNarration(project,script),updatedAt:project.scriptUpdatedAt||null}}

export async function writePlanFiles(_ctx:any, projectDir:string,cwd:string|null,plan:any){
  // Keep the full Skill-native plan for audit, but only write contract fields
  // into the task workspace so later stages never inherit descriptions as spec.
  const text=JSON.stringify(plan,null,2);
  await writeFile(path.join(projectDir,'creative-plan.json'),text);
  if(cwd&&existsSync(cwd)&&path.resolve(cwd)!==path.resolve(projectDir))await writeFile(path.join(cwd,'creative-plan.json'),text);
}

export async function persistScript(ctx:any, project:any,projectDir:string,script:any){
  if(project.script&&hash(project.script)!==hash(script)){project.scriptHistory||=[];project.scriptHistory.push({script:project.script,updatedAt:project.scriptUpdatedAt||null})}
  project.script=script;project.scriptUpdatedAt=new Date().toISOString();
  await writeFile(path.join(projectDir,'creative-script.json'),JSON.stringify(script,null,2));
  const revision=project.revisions?.plan;
  // While the plan is still awaiting review, the approval hash must bind the
  // latest script. An already approved plan snapshot is never silently edited.
  if(revision&&project.checkpoints?.plan?.status!=='approved'){
   const plan={...revision.plan,script};
   project.revisions.plan={...revision,plan,...hashPlanRevision(project,plan,script)};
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
  const changed=hash(script)!==hash(previous);
  if(changed&&previous&&(isScriptFirstProject(project)||scriptNarrationChanged(previous,script))&&project.revisions?.plan){ctx.invalidate(project,'plan');delete project.outputJob;project.status='PLAN_REVIEW';for(const stage of flowFor(project).slice(1))if(project.revisions[stage]){project.revisionHistory||=[];project.revisionHistory.push({stage,revision:project.revisions[stage]});delete project.revisions[stage]}}
  await ctx.persistScript(project,projectDir,script);
  ctx.store.save(project);
  await ctx.syncWorkspace(projectDir,project,()=>{});
  // 素材创作：脚本改了，受影响的分镜/动画/字幕/音效需要自动识别并局部更新。
  if(!isScriptFirstProject(project)&&project.revisions.plan&&hash(script)!==hash(previous)){
   ctx.submitDraftFeedback?.(id,{text:'用户直接修改了创作脚本，请只更新受影响镜头与声音',scriptEdited:true});
  }
  return {...ctx.scriptState(project),project};
}

export async function ingestStageScript(ctx:any, project:any,cwd:string,projectDir:string,onLog=(_text:string)=>{},options:any={}){
  const file=path.join(cwd,'creative-script.json');
  if(!existsSync(file))return false;
  let raw:any;
  try{raw=JSON.parse(await readFile(file,'utf8'))}
  catch(error:any){onLog(`\n[创作脚本] creative-script.json 不是有效 JSON，本次忽略（${error.message}）\n`);return false}
  if(!raw||typeof raw!=='object'||Array.isArray(raw)){onLog('\n[创作脚本] creative-script.json 不是对象，本次忽略\n');return false}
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
  if(previous&&(isScriptFirstProject(project)||scriptNarrationChanged(previous,next))&&project.revisions?.plan&&project.checkpoints?.plan?.status==='approved'){ctx.invalidate(project,'plan');project.status='PLAN_REVIEW';for(const stage of flowFor(project).slice(1))if(project.revisions[stage]){project.revisionHistory||=[];project.revisionHistory.push({stage,revision:project.revisions[stage]});delete project.revisions[stage]}}
  await ctx.persistScript(project,projectDir,next);
  ctx.store.save(project);
  if(preserved)onLog('\n[创作脚本] 已保留已有录音的真实口播原文与时间范围，仅采纳视觉表达等修订。\n');
  else onLog('\n[创作脚本] 已同步 Agent 更新后的创作脚本。\n');
  return true;
}

// Conversation edits for Skills that do not produce a creative script land in
// creative-plan.json itself. Plan changes are still approval-bound: while the
// plan is pending its hash is refreshed; after approval the plan and all
// downstream approvals are invalidated so the user reviews the change again.
export async function ingestStagePlan(ctx:any, project:any, cwd:string, projectDir:string, skill:any, onLog=(_text:string)=>{}){
  const existing=project.revisions?.plan;
  if(!existing)return {changed:false,requiresReapproval:false};
  const file=path.join(cwd,'creative-plan.json');
  if(!existsSync(file))return {changed:false,requiresReapproval:false};
  let raw:any;
  try{raw=JSON.parse(await readFile(file,'utf8'))}
  catch(error:any){onLog(`\n[创作方案] creative-plan.json 不是有效 JSON，保留已批准方案（${error.message}）\n`);return {changed:false,requiresReapproval:false}}
  if(!raw||typeof raw!=='object'||Array.isArray(raw))return {changed:false,requiresReapproval:false};
  const decision=(value:any)=>isScriptFirstProject(project)?value:planDecision(value);
 const withoutScript=(value:any)=>{const copy={...value};delete copy.script;return copy};
  // A separate live script update or a pure visual-description rewrite alone
  // must not look like a plan decision change.
  if(hash(decision(withoutScript(raw)))===hash(decision(withoutScript(existing.plan||{}))))return {changed:false,requiresReapproval:false};
  const liveScript=project.script||existing.plan?.script;
  if(liveScript!==undefined)raw.script=liveScript;
  let plan:any;
  try{plan=validateCreativePlan(raw)}
  catch(error:any){throw new Error('创作方案 creative-plan.json 无法读取：'+error.message)}
  if(typeof skill?.validatePlan==='function')plan=skill.validatePlan(plan);
  if(hash(decision(plan))===hash(decision(existing.plan)))return {changed:false,requiresReapproval:false};
  const approved=project.checkpoints?.plan?.status==='approved';
  project.revisions.plan={...existing,plan,...hashPlanRevision(project,plan,project.script||plan.script||null)};
  if(Array.isArray(plan.assets?.needs))project.assetNeeds=plan.assets.needs;
  if(plan.script&&!project.script){project.script=plan.script;project.scriptUpdatedAt=new Date().toISOString();await writeFile(path.join(projectDir,'creative-script.json'),JSON.stringify(plan.script,null,2))}
  await writePlanFiles(ctx,projectDir,cwd,plan);
  if(approved){
   ctx.invalidate(project,'plan');
   delete project.materialStrategy;
   delete project.outputJob;
   for(const downstream of flowFor(project).slice(1))if(project.revisions[downstream]){project.revisionHistory||=[];project.revisionHistory.push({stage:downstream,revision:project.revisions[downstream]});delete project.revisions[downstream]}
   project.status='PLAN_REVIEW';
   onLog('\n[创作方案] 方案已批准后被对话修改：已作废方案与下游审批，请重新审核方案。\n');
  }else onLog('\n[创作方案] 已同步 Agent 更新后的创作方案，待审版本已刷新。\n');
  ctx.store.save(project);
  return {changed:true,requiresReapproval:approved};
}
