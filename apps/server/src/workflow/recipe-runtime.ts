// 内置创作流程的运行时接线：进度轮询、节点推进、任务开始/结束标记。
// 纯节点模型在 recipe.ts；这里只读写 job 与项目上下文文件。
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {recipeApplies,initRecipeJob,advanceRecipeStep,planBaselineDigest} from './recipe.ts';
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
