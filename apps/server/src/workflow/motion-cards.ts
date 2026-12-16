import path from 'node:path';
import {assertPreset} from '../skills/presets.ts';

// Resolve which Skill provides the motion card library for this project.
// The active production Skill is the default; presets may explicitly attach a
// motion companion Skill (e.g. table-video + video-talkcraft cards).
export function motionSkillIdFor(project:any,skills:Record<string,any>={}):string|null{
 const reportId=project?.capabilityReport?.motionSkill?.id;
 if(reportId&&skills?.[reportId])return reportId;
 const presetId=project?.preset&&project.preset!=='custom'?String(project.preset):null;
 if(presetId){
  try{
   const preset=assertPreset(presetId);
   if(preset.motionSkillId&&skills?.[preset.motionSkillId])return preset.motionSkillId;
  }catch{}
 }
 const config=project?.config||{};
 for(const stage of ['production','storyboard','keyframes','plan']){
  const id=config[stage]?.skill;
  if(id&&skills?.[id])return String(id);
 }
 const fallback=config.production?.skill||config.storyboard?.skill||config.plan?.skill||config.keyframes?.skill;
 return fallback?String(fallback):null;
}

export async function motionLibraryFor(project:any,skills:Record<string,any>={}){
 const skillId=motionSkillIdFor(project,skills);
 if(!skillId)return {skill:null,cards:[] as any[],labels:{} as Record<string,string>};
 const skill=skills?.[skillId];
 if(!skill||typeof skill.motionLibrary!=='function')return {skill:skillId,cards:[] as any[],labels:{} as Record<string,string>};
 let cards:any[]=[];let labels:any={};
 try{cards=await skill.motionLibrary()}catch{return {skill:skillId,cards:[],labels:{}}}
 if(typeof skill.templateLabels==='function'){try{labels=await skill.templateLabels()}catch{}}
 return {skill:skillId,cards,labels};
}

// Validate a card chosen in the review desk against the real Skill library so
// fake IDs can never enter a review note or the Codex prompt.
export async function resolveReviewMotionCard(project:any,skills:Record<string,any>={},input:any){
 if(input===undefined||input===null||input==='')return null;
 const requested=typeof input==='string'?{id:input}:input;
 const id=String(requested?.id||'').trim();
 if(!id)return null;
 const library=await motionLibraryFor(project,skills);
 if(!library.skill)throw new Error('当前项目没有可用的动效卡 Skill');
 const requestedSkill=requested?.skill?String(requested.skill):null;
 if(requestedSkill&&requestedSkill!==library.skill)throw new Error('只能套用当前 Skill 的动效卡：'+library.skill);
 const card=library.cards.find((item:any)=>item?.id===id);
 if(!card)throw new Error('动效卡不存在：'+id);
 const skill=skills?.[library.skill];
 let root='';
 if(typeof skill?.locate==='function'){try{root=await skill.locate()}catch{}}
 else if(typeof skill?.root==='string')root=skill.root;
 let sourcePath=String(card.source||'');
 if(root&&sourcePath)sourcePath=path.isAbsolute(sourcePath)?sourcePath:path.resolve(root,sourcePath);
 return {skill:library.skill,id:card.id,name:card.name||card.id,category:card.category||'',description:card.description||'',source:String(card.source||''),sourcePath};
}
