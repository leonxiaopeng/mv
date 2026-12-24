import type {Stage} from '../../../../packages/shared/src/types.ts';
import {assert} from '../../../../packages/shared/src/contracts.ts';
import {presets,type PresetDefinition} from '../skills/presets.ts';

// Free creation freezes script, picture and delivery confirmations. Preset
// shortcuts retain their declared flow; stored project flows are never migrated.
export const defaultFlow:Stage[]=['plan','production'];
export const conversationFlow:Stage[]=['plan','keyframes','production'];
export const legacyFlow:Stage[]=['plan','keyframes','storyboard','production'];

function presetFlowFor(presetId:string|undefined|null,lookup:(id:string)=>PresetDefinition|undefined){
 if(!presetId||presetId==='custom')return null;
 try{
  const flow=lookup(presetId)?.flow;
  return Array.isArray(flow)&&flow.length?[...flow]:null;
 }catch{return null}
}

export function flowFor(project:any,lookup:(id:string)=>PresetDefinition|undefined=(id)=>presets[id]):Stage[]{
 if(Array.isArray(project?.flow)&&project.flow.length)return [...project.flow];
 // Actual historical gates take precedence over today's preset defaults.
 if(project?.checkpoints?.keyframes||project?.revisions?.keyframes||project?.approvals?.some((a:any)=>a.stage==='keyframes'))return [...legacyFlow];
 if(project?.checkpoints?.storyboard||project?.revisions?.storyboard||project?.approvals?.some((a:any)=>a.stage==='storyboard'))return ['plan','storyboard','production'];
 if(project?.preset&&project.preset!=='custom'&&!project.config?.creation&&['talkcraft-complete','shotcraft-complete','table-sop-complete','table-sop-talkcraft-motion'].includes(project.preset))return [...legacyFlow];
 const fromPreset=presetFlowFor(project?.preset,lookup);
 if(fromPreset)return fromPreset;
 // Legacy custom per-stage configurations explicitly configured keyframes or
 // storyboard; keep their original workflow.
 if(project?.config&&!project.config.creation&&['keyframes','storyboard'].some(stage=>project.config[stage]))return [...legacyFlow];
 return [...defaultFlow];
}

/** Flow frozen into a newly created project. */
export function flowForNewProject({presetId,explicitFlow,config,creationMode}:{presetId?:string|null;explicitFlow?:string[]|null;config?:any;creationMode?:string|null}={}):Stage[]{
 if(Array.isArray(explicitFlow)&&explicitFlow.length){
  assert(JSON.stringify(explicitFlow)===JSON.stringify(defaultFlow)||JSON.stringify(explicitFlow)===JSON.stringify(conversationFlow)||JSON.stringify(explicitFlow)===JSON.stringify(['plan','storyboard','production'])||(!config?.creation&&JSON.stringify(explicitFlow)===JSON.stringify(legacyFlow)),'审批流程必须先审核方案，再审核正式作品');
  return [...explicitFlow] as Stage[];
 }
 // 自由创作入口已合并进素材创作：无外部 Skill 的新建创作统一 plan→production（不再确认关键帧）。
 if((!presetId||presetId==='custom')&&config?.creation&&!config.creation.skillIds?.length)return [...defaultFlow];
 const ids=config?.creation?.skillIds;
 if(Array.isArray(ids)){
  const declared=Object.values(presets).find(p=>p.skillId===ids[0]&&!p.experimental);
  return ids.length&&((declared?.flow||[]).includes('storyboard')||creationMode==='guided')?['plan','storyboard','production']:[...defaultFlow];
 }
 const fromPreset=presetFlowFor(presetId,(id)=>presets[id]);
 if(fromPreset){
  // Shotcraft 的共同创作模式按 Skill 原生节点逐级确认，映射到首镜/审查节点。
  if(presetId==='shotcraft-complete'&&creationMode==='guided'&&!fromPreset.includes('storyboard'))return ['plan','storyboard','production'];
  return fromPreset;
 }
 // Explicit legacy per-stage configuration keeps the original four-gate chain
 // so historical custom/test configurations continue unchanged.
 if((!presetId||presetId==='custom')&&config&&!config.creation&&['keyframes','storyboard'].some(stage=>config[stage]))return [...legacyFlow];
 return [...defaultFlow];
}

export function nextStage(flow:Stage[],stage:string):Stage|null{
 const index=flow.indexOf(stage as Stage);
 return index>=0?flow[index+1]??null:null;
}

export function prevStage(flow:Stage[],stage:string):Stage|null{
 const index=flow.indexOf(stage as Stage);
 return index>0?flow[index-1]:null;
}
