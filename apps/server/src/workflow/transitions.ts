export const statusForStage={analysis:'ANALYZING',plan:'PLANNING',storyboard:'STORYBOARDING',production:'PRODUCING','editor-preview':'RENDERING_PREVIEW',export:'EXPORTING'};
export const reviewForStage={plan:'PLAN_REVIEW',storyboard:'STORYBOARD_REVIEW',production:'FINAL_REVIEW'};
export const states=['CREATED','ANALYZING','PLANNING','PLAN_REVIEW','STORYBOARDING','STORYBOARD_REVIEW','PRODUCING','RENDERING_PREVIEW','FINAL_REVIEW','EXPORTING','COMPLETED','REVISION_REQUIRED','FAILED'];
export function setState(project:any,status:string,save:(p:any)=>unknown){project.status=status;project.history||=[];project.history.push({status,at:new Date().toISOString()});save(project)}
