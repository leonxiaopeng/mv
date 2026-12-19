import {flowFor} from './flow.ts';

// Derive a Skill manifest phase's status from the project's real approvals and
// revisions. The preset flow decides which gates exist (e.g. onetake skips
// keyframes), so a phase whose platform stage is not in the flow must not stay
// stuck as pending.
export function phaseStatus(project:any,phase:any){
 const flow=flowFor(project);
 const inFlow=(stage:string)=>flow.includes(stage as any);
 if(phase?.checkpoint){
  const raw=String(phase.checkpoint);
  const key=raw.includes(':')?raw.split(':').slice(1).join(':'):raw;
  const checkpoint=project.checkpoints?.[key]||(key==='production'?project.checkpoints?.delivery:null);
  if(checkpoint)return checkpoint.status==='approved'?'done':'active';
  if(key==='storyboard'&&inFlow('storyboard')&&project.revisions?.keyframes)return 'active';
  if(key==='keyframes'&&inFlow('keyframes')&&project.checkpoints?.plan?.status==='approved')return 'active';
 }
 if(phase?.platform==='plan')return project.revisions?.plan?(project.checkpoints?.plan?.status==='approved'?'done':'active'):'pending';
 if(phase?.platform==='keyframes'){
  if(!inFlow('keyframes'))return project.checkpoints?.plan?.status==='approved'?'done':'pending';
  return project.revisions?.keyframes?(project.checkpoints?.keyframes?.status==='approved'?'done':'active'):'pending';
 }
 if(phase?.platform==='storyboard'){
  if(project.revisions?.production)return 'done';
  if(!inFlow('storyboard'))return project.checkpoints?.plan?.status==='approved'?'done':'pending';
  if(project.revisions?.storyboard)return project.checkpoints?.storyboard?.status==='approved'?'done':'active';
  if(project.revisions?.keyframes)return 'active';
  return 'pending';
 }
 if(phase?.platform==='production'){
  if(project.revisions?.production)return project.checkpoints?.delivery?.status==='approved'?'done':'active';
  if(inFlow('storyboard')&&project.revisions?.storyboard)return 'active';
  if(!inFlow('storyboard')&&project.checkpoints?.plan?.status==='approved')return 'active';
  return 'pending';
 }
 if(phase?.platform==='export')return project.status==='COMPLETED'?'done':(project.checkpoints?.delivery?.status==='approved'?'active':'pending');
 return project.revisions?.plan?'done':'pending';
}
