import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {assert} from '../../../../packages/shared/src/contracts.ts';
import {assertPreset} from '../skills/presets.ts';

// Agents and their display names come from the adapter registry; nothing in
// the workflow hardcodes a specific agent id.
export const reviewAgentLabel=(agentId:string)=>agentId&&agentId!=='manual'?agentId.charAt(0).toUpperCase()+agentId.slice(1):'执行器';
export const isRegisteredAgent=(ctx:any,agentId:any)=>typeof agentId==='string'&&agentId!=='manual'&&Boolean(ctx?.agents?.[agentId]);
// Pick a review/repair executor from the registry: explicit reviewAgent config
// first, then the first registered agent that is not the stage's own executor.
export const defaultReviewAgent=(ctx:any,config:any)=>{
 const explicit=config?.reviewAgent||ctx?.defaults?.reviewAgent;
 if(isRegisteredAgent(ctx,explicit))return explicit;
 const stageAgent=config?.agent;
 const candidate=Object.keys(ctx?.agents||{}).find(id=>id!=='manual'&&id!==stageAgent);
 return candidate||(isRegisteredAgent(ctx,stageAgent)?stageAgent:null);
};
export const compactAgentText=(value:any,max:number)=>{const text=String(value||'');return text.length>max?text.slice(0,max)+'…':text};
export const compactAgentAsset=(asset:any,keyframes:string[])=>{
 const {path:_controllerPath,metadata,...rest}=asset||{};
 const compactMetadata:any={};
 if(metadata){
  for(const key of ['width','height','durationSeconds','sampleRate','channels','mime','size','subtitleCues','codec'])if(metadata[key]!==undefined)compactMetadata[key]=metadata[key];
  if(metadata.textPreview)compactMetadata.textPreview=compactAgentText(metadata.textPreview,600);
 }
 return {...rest,description:compactAgentText(rest.description,300),inference:rest.inference?{...rest.inference,text:compactAgentText(rest.inference.text,200)}:undefined,metadata:Object.keys(compactMetadata).length?compactMetadata:undefined,keyframes};
};
export const compactAgentManifest=(manifest:any)=>{
 if(!manifest)return manifest;
 return {...manifest,agentView:true,assets:(manifest.assets||[]).map((asset:any)=>compactAgentAsset(asset,asset.keyframes||[]))};
};
export const compactMessages=(messages:any[],limit=8,maxChars=1200)=>{
 return (messages||[]).slice(-limit).map((message:any)=>({...message,text:typeof message?.text==='string'&&message.text.length>maxChars?message.text.slice(0,maxChars)+'…':message?.text}));
};
export const qaHelperPath=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../../../../scripts/qa-image-thumb.mjs');
export const assetFinderPath=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../../../../scripts/asset-finder.mjs');
export const pageCapturePath=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../../../../scripts/page-capture.mjs');
export const sfxSourcePath=(skillRoot:string)=>path.join(skillRoot,'assets/scripts/sfx-source.py');
export const interactionAnswerLabels=(item:any,answer:any)=>{
 const values=Array.isArray(answer)?answer:[answer];
 if(answer&&typeof answer==='object'&&!Array.isArray(answer)){
  return Object.entries(answer).map(([key,value])=>{const q=(item?.questions||[]).find((entry:any)=>entry.id===key);const vals=Array.isArray(value)?value:[value];return `${q?.question||key}：${vals.map(v=>q?.options?.find((option:any)=>option.value===v)?.label||String(v)).join('、')}`});
 }
 return values.map((value:any)=>item?.options?.find((option:any)=>option.value===value)?.label||String(value));
};
export const normalizeInteractionQuestions=(input:any)=>{
 const rawQuestions=Array.isArray(input?.questions)?input.questions:[];
 const singleQuestion=String(input?.question||'').trim();
 if(!rawQuestions.length&&input?.type!=='choice'&&singleQuestion)return [{id:'answer',kind:'question',question:singleQuestion,context:input?.context?String(input.context):'',options:[],multiple:false,placeholder:input?.placeholder?String(input.placeholder):'',allowAgentDefault:input?.allowAgentDefault!==false}];
 const legacy=rawQuestions.length?rawQuestions:[{id:'answer',kind:input?.type==='choice'?((input?.multiple)?'multi':'choice'):'question',question:input?.question||'',options:Array.isArray(input?.options)?input.options:[],multiple:Boolean(input?.multiple)}];
 const questions=rawQuestions.length?rawQuestions.map((entry:any,index:number)=>{
  const options=Array.isArray(entry?.options)?entry.options.filter((option:any)=>option&&typeof option.label==='string'&&typeof option.value==='string').map((option:any)=>({label:option.label,value:option.value})):[];
  const explicitKind=entry?.kind==='choice'||entry?.kind==='multi'||entry?.kind==='question'?entry.kind:null;
  // 显式 multiple=true 时，即使 kind 写的是 choice，也按多选处理（兼容只设置 multiple 的旧客户端/模型）。
  const kind=entry?.multiple?(explicitKind==='question'?'question':'multi'):(explicitKind||(options.length>0?'choice':'question'));
  const resolvedKind=options.length===0?'question':kind;
  return {
   id:String(entry?.id||`q${index+1}`),
   kind:resolvedKind,
   question:String(entry?.question||''),
   context:entry?.context?String(entry.context):'',
   options,
   multiple:Boolean(entry?.multiple)||kind==='multi',
   placeholder:entry?.placeholder?String(entry.placeholder):'',
   allowAgentDefault:entry?.allowAgentDefault!==false,
  };
 }):legacy;
 return questions;
};
export const isInteractionAnswered=(item:any,answer:any)=>{
 if(!Array.isArray(item?.questions)||!item.questions.length)return false;
 if(!answer||typeof answer!=='object'||Array.isArray(answer))return false;
 return item.questions.every((q:any)=>{
  const value=answer[q.id||q.question];
  if(q.kind==='multi')return Array.isArray(value)&&value.length>0;
  if(q.kind==='choice')return typeof value==='string'&&value.length>0;
  return typeof value==='string'&&value.trim().length>0;
 });
};
export const findParagraphIndex=(script:any,target:any)=>{
 const paragraphs=Array.isArray(script?.paragraphs)?script.paragraphs:[];
 let index=Number(target?.index);
 if(Number.isInteger(index)&&index>=0&&index<paragraphs.length){
  const current=paragraphs[index];
  if((!target?.id||!current?.id||current.id===target.id)&&(!target?.sceneId||!current?.sceneId||current.sceneId===target.sceneId))return index;
 }
 index=paragraphs.findIndex((item:any)=>(target?.id&&item?.id===target.id)||(!target?.id&&target?.sceneId&&item?.sceneId===target.sceneId));
 if(index<0&&Number.isInteger(Number(target?.index))&&Number(target.index)>=0&&Number(target.index)<paragraphs.length)return Number(target.index);
 return -1;
};
export const scopeScriptParagraph=(previous:any,incoming:any,target:any)=>{
 assert(previous&&Array.isArray(previous.paragraphs)&&previous.paragraphs.length,'还没有可修改的创作脚本');
 const index=findParagraphIndex(previous,target);
 assert(index>=0,'目标段落不存在或已变化，请刷新页面后重试');
 const before=previous.paragraphs[index];
 const candidates=Array.isArray(incoming?.paragraphs)?incoming.paragraphs:[];
 let after=candidates.find((item:any)=>item&&typeof item==='object'&&((before.id&&item.id===before.id)||(before.sceneId&&item.sceneId===before.sceneId)));
 if(!after&&candidates[index]&&typeof candidates[index]==='object')after=candidates[index];
 assert(after,'Agent 没有返回目标段落的修改');
 const scoped=JSON.parse(JSON.stringify(previous));
 scoped.paragraphs[index]={...before,...after};
 return scoped;
};
export const presetNeedsMotion=(presetId:string)=>{try{return Boolean(assertPreset(presetId).motionSkillId)}catch{return false}};
export const customReport=(skill:any)=>({presetId:'custom',skillId:skill?.id||'custom',available:true,checks:[{id:'custom-config',ok:true,detail:'项目使用自定义 Skill 配置，不套用内置制作预设'}],generatedAt:new Date().toISOString()});
// Style prompt metadata: only tell the agent about the rule doc / poster when
// the files were actually written into this workspace.
export const _stylePromptMeta=(style:any,context:{rules?:boolean;poster?:boolean}|null)=>({...style,_hasStyleDoc:Boolean(context?.rules),_hasPoster:Boolean(context?.poster)});
