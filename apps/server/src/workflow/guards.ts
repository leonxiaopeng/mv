import {assert,hash} from '../../../../packages/shared/src/contracts.ts';
export function requireApproval(project:any,stage:string){const revision=project.revisions[stage];assert(revision&&project.approvals.some(a=>a.stage===stage&&a.hash===revision.hash),'该阶段产物尚未批准');return revision}
export function isApproved(project:any,stage:string){const revision=project.revisions[stage];return Boolean(revision&&project.approvals.some(a=>a.stage===stage&&a.hash===revision.hash))}
// The storyboard checkpoint is the platform gate before scene-by-scene
// production. Its title/description come from the Skill manifest; the
// platform only enforces that an approval exists for the current hash.
export function requireCheckpoint(project:any,stage:string){
 const checkpoint=project.checkpoint;
 assert(checkpoint&&checkpoint.id===stage&&checkpoint.status==='approved','请先完成「'+((checkpoint&&checkpoint.title)||stage)+'」审核');
 const revision=project.revisions[stage];
 assert(!revision||checkpoint.approvedHash===revision.hash,'审核后产物已发生变化，需要重新审核');
}
export function samePlan(a:any,b:any){
 const plan=x=>({narrationAsset:x.narrationAsset,fps:x.fps,width:x.width,height:x.height,scenes:x.scenes.map(({id,startFrame,durationFrames,narration,design,assets,assetRefs})=>({id,startFrame,durationFrames,narration,design,assets,assetRefs}))});
 assert(hash(plan(a))===hash(plan(b)),'制作结果改变了已批准分镜，必须先返修分镜');
}
export function sameOtherScenes(next:any,previous:any,targetId:string){assert(next.scenes.length===previous.scenes.length&&next.scenes.some((s:any)=>s.id===targetId),'逐镜返修不得新增或删除镜头；请返修方案');for(let i=0;i<next.scenes.length;i++){const before=previous.scenes[i],after=next.scenes[i];assert(before.id===after.id,'逐镜返修不得重排镜头；请返修方案');if(before.id!==targetId){const {startFrame:oldStart,...oldRest}=before,{startFrame:newStart,...newRest}=after;assert(hash(oldRest)===hash(newRest),'逐镜返修意外修改了其他镜头：'+before.id)}}}
// Every scene in the approved plan must appear in the storyboard. Extra scenes
// are allowed (a plan beat may be split), missing ones are not: that is how an
// agent can silently skip planned work.
export function planCoverage(a:any,plan:any){
 const planned=plan.scenes.map((scene:any)=>scene.id),actual=new Set(a.scenes.map((scene:any)=>scene.id));
 const missing=planned.filter((id:string)=>!actual.has(id));
 assert(!missing.length,`分镜缺少已批准方案中的镜头：${missing.join('、')}。如确需调整结构，请返修方案并重新批准`);
}
// The storyboard may only use material the plan declared. New file paths show
// up either as a genuine user upload after approval or as invented material.
export function assetCoverage(a:any,plan:any,knownPaths:string[]){
 const declared=new Set([...(plan.assets?.existing||[]),...knownPaths]);
 const unknown:string[]=[];
 for(const scene of a.scenes)for(const asset of scene.assets||[])if(!declared.has(asset))unknown.push(`${scene.id}: ${asset}`);
 assert(!unknown.length,`分镜引用了方案未登记的素材（可能被编造）：${unknown.join('、')}`);
}
// Motion references are verifiable recipe IDs from the family that was
// actually detected for this preset. A made-up card id fails here.
export function motionCoverage(a:any,knownIds:Set<string>,skillId:string){
 const bad:string[]=[];
 for(const scene of a.scenes)for(const ref of scene.motionRefs||[]){
  const id=typeof ref==='string'?ref:ref.id;
  if(!knownIds.has(id))bad.push(`${scene.id}: ${id}`);
 }
 assert(!bad.length,`分镜引用了不存在的动效配方（${skillId}）：${bad.join('、')}`);
}
