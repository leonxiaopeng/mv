/** A frozen preview must cover the whole planned work before production can reuse it. */
export function hasCompletePlanPreview(draft:any){
 const preview=draft?.livePreview;
 const coverage=preview?.coverage;
 const plannedDuration=(draft?.plan?.scenes||[]).reduce((sum:number,scene:any)=>sum+Number(scene.durationSeconds||0),0);
 const actualDuration=Number(preview?.durationSeconds||0);
 return Boolean(preview?.verified===true&&!preview.stale&&draft.sourceDigest&&coverage?.from===0&&actualDuration>0&&coverage?.to>=actualDuration-.1&&plannedDuration>0&&Math.abs(actualDuration-plannedDuration)<.15&&!draft?.draft?.issues?.length&&!draft?.artifact?.placeholderScenes?.length&&!draft?.plan?.assets?.needs?.some((need:any)=>!['existing','supplied'].includes(need.status)));
}

/** Frozen flow identifies conversation-led projects without migrating existing ones. */
export function isScriptFirstProject(project:any):boolean{
 return JSON.stringify(project?.flow)===JSON.stringify(['plan','keyframes','production']);
}
