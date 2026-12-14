export const statusForStage={analysis:'ANALYZING',storyboard:'STORYBOARDING',production:'PRODUCING',export:'EXPORTING'};
export const reviewForStage={storyboard:'STORYBOARD_REVIEW',production:'FINAL_REVIEW'};
export const states=['CREATED','ANALYZING','STORYBOARDING','STORYBOARD_REVIEW','PRODUCING','RENDERING_PREVIEW','FINAL_REVIEW','EXPORTING','COMPLETED','REVISION_REQUIRED','FAILED'];
export function setState(project:any,status:string,save:(p:any)=>unknown){project.status=status;project.history||=[];project.history.push({status,at:new Date().toISOString()});save(project)}
