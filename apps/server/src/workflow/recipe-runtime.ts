// 内置创作流程的运行时接线：进度轮询、节点推进、任务开始/结束标记。
// 纯节点模型在 recipe.ts；这里只读写 job 与项目上下文文件。
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {recipeApplies,initRecipeJob,advanceRecipeStep,planBaselineDigest,planOutputFresh,buildStudioCheckInput} from './recipe.ts';
import {runStudioCheck,studioSourceDigest,CHECK_REPORT_REL,CHECK_INPUT_REL} from '../../../../packages/shared/src/studio-check.ts';
import type {StudioCheckInput,StudioCheckReport} from '../../../../packages/shared/src/studio-check.ts';
import {isScriptFirstProject} from '../../../../packages/shared/src/review.ts';
import type {RecipeNodeId,RecipeNodeState} from './recipe.ts';

const progressFile=(cwd:string)=>path.join(cwd,'skills_producer','context','progress.json');
const contextDir=(cwd:string)=>path.join(cwd,'skills_producer','context');
export const normalizeRecipeStage=(stage:string)=>['draft-update','plan-update'].includes(stage)?'plan':['editor-apply','audio-review'].includes(stage)?'review-repair':stage;

export async function initRecipeRun({ctx,project,job,stage,cwd}:{ctx:any;project:any;job:any;stage:string;cwd:string}){
 if(!recipeApplies(project)){delete job.recipe;delete job.recipeBaseline;return}
 initRecipeJob(job,normalizeRecipeStage(stage));
 job.recipeBaseline={plan:await planBaselineDigest(cwd)};
 await mkdir(contextDir(cwd),{recursive:true});
 await writeFile(progressFile(cwd),JSON.stringify({jobId:job.id,step:null,at:new Date().toISOString()},null,2)).catch(()=>{});
 ctx.store.job(job);
}

export async function syncRecipeProgress(job:any,cwd:string){
 if(!job?.recipe?.steps?.length)return;
 let progress:any;
 try{progress=JSON.parse(await readFile(progressFile(cwd),'utf8'))}catch{return}
 if(!progress||progress.jobId!==job.id||!progress.step)return;
 const id=String(progress.step) as RecipeNodeId;
 if(!job.recipe.steps.some((step:any)=>step.id===id))return;
 advanceRecipeStep(job,id,'running',new Date().toISOString(),progress.detail?String(progress.detail):undefined);
}

export function startRecipeProgress(ctx:any,job:any,cwd:string){
 if(!job?.recipe?.steps?.length)return ()=>{};
 let busy=false;
 const tick=async()=>{if(busy)return;busy=true;try{await syncRecipeProgress(job,cwd);ctx.store.job(job)}catch{}finally{busy=false}};
 const timer=setInterval(()=>{void tick()},400);timer.unref?.();
 return ()=>clearInterval(timer);
}

export function markRecipeNode(ctx:any,job:any,id:RecipeNodeId,state:RecipeNodeState,detail?:string,evidence?:string){
 if(!job?.recipe?.steps?.length)return;
 advanceRecipeStep(job,id,state,new Date().toISOString(),detail,evidence);
 ctx.store.job(job);
}

const PLAN_REFS=['creative-plan.json','plan.json','skills_producer/context/creative-plan.json','creative-script.json'];
export function explicitPlanApproval(interaction:any):boolean{
 const raw=interaction&&typeof interaction==='object'?interaction:null;
 if(!raw||raw.type!=='approval'||raw.approvalScope!=='plan')return false;
 const refs=Array.isArray(raw.artifactRefs)?raw.artifactRefs:[];
 return refs.some((ref:any)=>PLAN_REFS.includes(String(ref).trim().replace(/^\.\//,'')));
}

export async function enforceRecipePlanGate({ctx,project,job,cwd,agentResult,retry}:{ctx:any;project:any;job:any;cwd:string;agentResult:any;retry:(reason:string)=>Promise<any>}):Promise<{ok:boolean;file?:string;fallback?:boolean}>{
 if(!recipeApplies(project))return {ok:true};
 if(String(job.stage)!=='plan'||['revision','conversation'].includes(String(job.intent)))return {ok:true};
 if(agentResult?.interaction&&!explicitPlanApproval(agentResult.interaction))return {ok:true};
 const scriptFirst=isScriptFirstProject(project);
 const evaluate=()=>planOutputFresh({cwd,baseline:job.recipeBaseline?.plan??'',explicitApproval:explicitPlanApproval(agentResult?.interaction),scriptFirst});
 let result=await evaluate();
 if(result.ok)return result;
 const reason=result.reason==='unchanged'?'方案文件没有变化，也没有显式请求方案批准':result.reason==='invalid'?'方案文件未通过校验':'缺少可审核方案文件';
 const again=await retry(`${reason}：需要写入通过校验的 ${scriptFirst?'creative-script.json':'creative-plan.json'}，或显式请求方案批准`);
 if(again)agentResult=again;
 if(again?.interaction&&!explicitPlanApproval(again.interaction))return {ok:true};
 result=await evaluate();
 if(result.ok)return result;
 // 两轮之后仍没有方案文件：不把用户卡死在格式上，退回既有行为——按本轮说明生成可审核方案（审核页仍可见内容与警告）。
 if(String(agentResult?.summary||'').trim()||agentResult?.artifact){
  job.recipePlanWarning=`补轮后仍未产出方案文件（${result.reason||'invalid'}），已按本轮说明生成方案`;
  markRecipeNode(ctx,job,'plan','running','按本轮说明生成方案',job.recipePlanWarning);
  return {ok:true,fallback:true};
 }
 throw new Error(`未交出可审核方案：${result.reason||'invalid'}（需要通过校验的 ${scriptFirst?'creative-script.json':'creative-plan.json'}）`);
}

const SOURCE_ENGINES=new Set(['nmt','timeline','native','comp']);
export function needsRecipeSelfCheck(artifactInfo:any):boolean{
 const engine=artifactInfo?.manifest?.engine??artifactInfo?.artifact?.renderEngine;
 if(engine)return SOURCE_ENGINES.has(String(engine));
 const artifact=artifactInfo?.artifact;
 return Boolean(artifact?.nmt||artifact?.compPath||artifact?.timeline||artifact?.source);
}

export async function readStudioCheckInput(cwd:string,fallback:StudioCheckInput):Promise<StudioCheckInput>{
 try{
  const value=JSON.parse(await readFile(path.join(cwd,...CHECK_INPUT_REL.split('/')),'utf8'));
  if(value&&typeof value==='object'&&typeof value.stage==='string'&&Array.isArray(value.motionCardIds)&&Array.isArray(value.assetPaths))return {...fallback,...value};
 }catch{}
 return fallback;
}

export function recipeCorrectionPrompt(reason:string):string{
 return `自查未通过：${reason}。请按 skills_producer/context/BRIEF.md 运行 node skills_producer/context/studio.mjs check，修复结构、入口或索引问题，确认 check-report.json 的 sourceDigest 对应当前工程且 0 error 后再结束本轮；不要只改报告或跳过检查。`;
}

export async function enforceRecipeSelfCheck({ctx,project,prepared,job,stage,cwd,artifactInfo,allowPlatformReport=false}:{ctx:any;project:any;prepared:any;job:any;stage?:string;cwd:string;artifactInfo:any;allowPlatformReport?:boolean}):Promise<StudioCheckReport>{
 if(!needsRecipeSelfCheck(artifactInfo)){
  markRecipeNode(ctx,job,'self-check','skipped','无源码工程','无需结构检查');
  return {ok:true,sourceDigest:'',checkedAt:'',items:[]};
 }
 const input=await readStudioCheckInput(cwd,buildStudioCheckInput(project,prepared,stage||'production'));
 const report=await runStudioCheck({cwd,input});
 const errors=report.items.filter(item=>item.severity==='error');
 if(errors.length)throw Object.assign(new Error('自查检查未通过：'+errors.map(item=>item.message).join('；')),{code:'check-errors'});
 let saved:any;
 let problem:string|undefined;
 try{saved=JSON.parse(await readFile(path.join(cwd,...CHECK_REPORT_REL.split('/')),'utf8'))}catch{problem='report-missing'}
 if(!problem&&saved?.ok!==true)problem='report-failed';
 if(!problem&&saved?.sourceDigest!==report.sourceDigest)problem='report-stale';
 if(problem){
  if(!allowPlatformReport)throw Object.assign(new Error(problem==='report-missing'?'缺少自查报告 check-report.json：请运行 studio.mjs check 并保留报告':problem==='report-stale'?'自查报告已过期（sourceDigest 与当前工程不一致）：请重新运行 studio.mjs check':'自查报告未通过（ok 不为 true）：请修复后重新运行 studio.mjs check'),{code:problem});
  saved={...report,generatedBy:'platform',generatedAt:new Date().toISOString()};
  await mkdir(path.dirname(path.join(cwd,...CHECK_REPORT_REL.split('/'))),{recursive:true});
  await writeFile(path.join(cwd,...CHECK_REPORT_REL.split('/')),JSON.stringify(saved,null,2));
 }
 if(artifactInfo?.quality)artifactInfo.quality.checkReport={reportPath:CHECK_REPORT_REL,sourceDigest:report.sourceDigest,ok:true,errorCount:0,warningCount:report.items.filter(item=>item.severity==='warning').length,...(saved?.generatedBy==='platform'?{generatedBy:'platform'}:{})};
 markRecipeNode(ctx,job,'self-check','done',saved?.generatedBy==='platform'?'平台复跑通过（自动补报告）':'自查通过',CHECK_REPORT_REL);
 return report;
}

export function recipeCheckRequiredForAudio({project,beforeDigest,afterDigest}:{project:any;beforeDigest:string;afterDigest:string}):boolean{
 return recipeApplies(project)&&beforeDigest!==afterDigest;
}
