import type {Stage} from '../../../../packages/shared/src/types.ts';
import {presets,type PresetDefinition} from '../skills/presets.ts';

// A production preset declares which creative stages it uses. The default flow
// keeps the platform's full chain (plan → keyframes → storyboard → production);
// a Skill whose own method has fewer user gates declares a shorter flow.
export const defaultFlow:Stage[]=['plan','keyframes','storyboard','production'];

export function flowFor(project:any,lookup:(id:string)=>PresetDefinition|undefined=(id)=>presets[id]):Stage[]{
 const presetId=project?.preset;
 if(!presetId||presetId==='custom')return [...defaultFlow];
 try{
  const flow=lookup(presetId)?.flow;
  return Array.isArray(flow)&&flow.length?[...flow]:[...defaultFlow];
 }catch{return [...defaultFlow]}
}

export function nextStage(flow:Stage[],stage:string):Stage|null{
 const index=flow.indexOf(stage as Stage);
 return index>=0?flow[index+1]??null:null;
}

export function prevStage(flow:Stage[],stage:string):Stage|null{
 const index=flow.indexOf(stage as Stage);
 return index>0?flow[index-1]:null;
}
