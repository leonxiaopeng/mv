import {runMaterialPlanStage} from './draft.ts';
import {runMaterialDraftUpdate} from './update.ts';
import {runMaterialProduction} from './production.ts';

/** 素材创作（平台内置流程）的创意阶段分派：plan / draft-update / production。
 *  平台不读取外部 Skill；plan 一次产出完整初稿，draft-update 做局部更新，
 *  production 正式渲染与质检。 */
export async function runMaterialStage(ctx:any,project:any,job:any,projectDir:string,cwd:string,_metaDir:string,onLog:(text:string)=>void){
 if(job.stage==='plan')return runMaterialPlanStage({ctx,project,job,projectDir,cwd,onLog});
 if(job.stage==='draft-update')return runMaterialDraftUpdate({ctx,project,job,projectDir,cwd,onLog});
 if(job.stage==='production')return runMaterialProduction({ctx,project,job,projectDir,cwd,onLog});
 throw new Error('素材创作不支持阶段：'+job.stage);
}
