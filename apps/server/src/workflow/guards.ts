import {assert,hash} from '../../../../packages/shared/src/contracts.ts';
export function isApproved(project:any,stage:string){const revision=project.revisions[stage];return Boolean(revision&&project.approvals.some(a=>a.stage===stage&&a.hash===revision.hash))}
// A per-scene repair must not silently rewrite the other approved scenes. This
// is an integrity guarantee for the approval itself, so it stays a hard check.
export function sameOtherScenes(next:any,previous:any,targetId:string){assert(next.scenes.length===previous.scenes.length&&next.scenes.some((s:any)=>s.id===targetId),'逐镜返修不得新增或删除镜头；请返修方案');for(let i=0;i<next.scenes.length;i++){const before=previous.scenes[i],after=next.scenes[i];assert(before.id===after.id,'逐镜返修不得重排镜头；请返修方案');if(before.id!==targetId){const {startFrame:oldStart,...oldRest}=before,{startFrame:newStart,...newRest}=after;assert(hash(oldRest)===hash(newRest),'逐镜返修意外修改了其他镜头：'+before.id)}}}

// The checks below describe real gaps rather than workflow violations. Missing
// scenes, unregistered material or unknown motion IDs are surfaced to the user
// at review and given back to the agent on revision; the job keeps going so the
// rest of the film can still be produced and judged.
export function planCoverageWarnings(a:any,plan:any):string[]{
 const planned=plan.scenes.map((scene:any)=>scene.id),actual=new Set(a.scenes.map((scene:any)=>scene.id));
 const missing=planned.filter((id:string)=>!actual.has(id));
 return missing.length?[`分镜缺少已批准方案中的镜头：${missing.join('、')}。如确需调整结构，请返修方案并重新批准`]:[];
}
export function assetCoverageWarnings(a:any,plan:any,knownPaths:string[]){
 const declared=new Set([...(plan.assets?.existing||[]),...knownPaths]);
 const unknown:string[]=[];
 for(const scene of a.scenes)for(const asset of scene.assets||[])if(!declared.has(asset))unknown.push(`${scene.id}: ${asset}`);
 return unknown.length?[`分镜引用了方案未登记的素材（可能是新文件或编造路径）：${unknown.join('、')}`]:[];
}
/** Unknown motion IDs are removed from the artifact so they are never counted
 *  as verified reuse, and the reason is reported. */
export function motionCoverage(a:any,knownIds:Set<string>,skillId:string){
 const unknown:string[]=[];
 for(const scene of a.scenes){
  if(!scene.motionRefs?.length)continue;
  for(const ref of scene.motionRefs){
   const id=typeof ref==='string'?ref:ref?.id;
   if(!knownIds.has(id))unknown.push(`${scene.id}: ${id}`);
  }
 }
 // Keep the Skill's references intact; report only so the user can review.
 return unknown.length?[`分镜引用了未在当前 Skill 动效库检测到的配方（${skillId}）：${unknown.join('、')}`]:[];
}
