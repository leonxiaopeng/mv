// The platform's public lifecycle. Skill-specific steps (SHOTBOOK, first-shot
// confirmation, pilot samples, …) are not public states: they are declared by
// the selected Skill adapter as checkpoints inside PRODUCTION.
export const states=['CREATED','ANALYZING','PLANNING','PLAN_REVIEW','PRODUCTION','DELIVERY_REVIEW','COMPLETED','REVISION_REQUIRED','WAITING_INPUT','FAILED'] as const;
export type PublicState=typeof states[number];
// Internal job stages → public state. `storyboard` and `production` both live
// inside PRODUCTION; the difference is which checkpoint is pending.
export const statusForStage:Record<string,string>={
 analysis:'ANALYZING',
 plan:'PLANNING',
 keyframes:'PRODUCTION',
 storyboard:'PRODUCTION',
 production:'PRODUCTION',
 'draft-update':'PRODUCTION',
 'audio-review':'DELIVERY_REVIEW',
 'editor-preview':'PRODUCTION',
 'workbench-preview':'DELIVERY_REVIEW',
 export:'DELIVERY_REVIEW',
};
export const reviewForStage:Record<string,string>={
 plan:'PLAN_REVIEW',
 keyframes:'PRODUCTION',
 storyboard:'PRODUCTION',
 production:'DELIVERY_REVIEW',
 'draft-update':'PLAN_REVIEW',
};
export function setState(project:any,status:PublicState,save:(p:any)=>unknown){
 project.status=status;project.history||=[];project.history.push({status,at:new Date().toISOString()});save(project);return project;
}
// A checkpoint is a user gate declared by the Skill adapter. The platform only
// knows "pending/approved" and never hardcodes a vendor's step names.
export function pendingCheckpoint(project:any,{id,title,stage,description}:{id:string;title:string;stage:'plan'|'storyboard'|'production';description?:string}){
 project.checkpoint={id,title,stage,description,status:'pending',at:new Date().toISOString()};
 return project.checkpoint;
}
export function approveCheckpoint(project:any,id:string,hash:string){
 if(project.checkpoint?.id!==id||project.checkpoint.status!=='pending')throw new Error('当前没有待审核的检查点：'+id);
 project.checkpoint={...project.checkpoint,status:'approved',approvedHash:hash,approvedAt:new Date().toISOString()};
}
