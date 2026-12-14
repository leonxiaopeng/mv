import {assert,hash} from '../../../../packages/shared/src/contracts.ts';
export function requireApproval(project:any,stage:string){const revision=project.revisions[stage];assert(revision&&project.approvals.some(a=>a.stage===stage&&a.hash===revision.hash),'该阶段产物尚未批准');return revision}
export function samePlan(a:any,b:any){const plan=x=>({narrationAsset:x.narrationAsset,fps:x.fps,width:x.width,height:x.height,scenes:x.scenes.map(({id,startFrame,durationFrames,narration,design,assets})=>({id,startFrame,durationFrames,narration,design,assets}))});assert(hash(plan(a))===hash(plan(b)),'制作结果改变了已批准分镜，必须先返修分镜')}
export function sameOtherScenes(next:any,previous:any,targetId:string){assert(next.scenes.length===previous.scenes.length&&next.scenes.some((s:any)=>s.id===targetId),'逐镜返修不得新增或删除镜头；请返修大纲');for(let i=0;i<next.scenes.length;i++){const before=previous.scenes[i],after=next.scenes[i];assert(before.id===after.id,'逐镜返修不得重排镜头；请返修大纲');if(before.id!==targetId){const {startFrame:oldStart,...oldRest}=before,{startFrame:newStart,...newRest}=after;assert(hash(oldRest)===hash(newRest),'逐镜返修意外修改了其他镜头：'+before.id)}}}
// Every scene in the approved outline must appear in the storyboard. Extra
// scenes are allowed (an outline beat may be split), missing ones are not:
// that is how an agent can silently skip planned work.
export function planCoverage(a:any,plan:any){
 const planned=plan.scenes.map((scene:any)=>scene.id),actual=new Set(a.scenes.map((scene:any)=>scene.id));
 const missing=planned.filter((id:string)=>!actual.has(id));
 assert(!missing.length,`分镜缺少已批准大纲中的镜头：${missing.join('、')}。如确需调整结构，请返修大纲并重新批准`);
}
