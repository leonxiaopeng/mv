import {readFile,writeFile,mkdir} from 'node:fs/promises';
import path from 'node:path';
import {safeFile} from '../artifacts/collector.ts';
import type {SoundEvent} from '../../../../packages/shared/src/sound.ts';

export function resolveSoundEvents(planned:SoundEvent[],actual:any[],scenes:any[],previous:SoundEvent[]=[],changedSceneIds?:string[]){
 const warnings:string[]=[];const byScene=new Map(scenes.map(s=>[s.id,s]));
 const changed=changedSceneIds?new Set(changedSceneIds):null;
 const events:SoundEvent[]=[];
 for(const cue of planned){
  if(changed&&!changed.has(cue.sceneId)){
   const old=previous.find(x=>x.id===cue.id&&x.sceneId===cue.sceneId);if(old){events.push(old);continue}
  }
  const scene=byScene.get(cue.sceneId);
  if(!scene){warnings.push(`音效 ${cue.id} 的片段 ${cue.sceneId} 不存在`);continue}
  const hits=actual.filter(x=>x.sceneId===cue.sceneId&&x.id===(cue.eventId||cue.id));
  const event=hits.length===1?hits[0]:null;
  const local=event?.localFrame;
  const frame=event?(Number.isFinite(event.frame)?event.frame:scene.startFrame+local):undefined;
  if(!Number.isInteger(frame)||frame<scene.startFrame||frame>=scene.startFrame+scene.durationFrames){
   warnings.push(`音效 ${cue.id} 尚无有效实际动作帧，保留规划，不进入混音`);events.push({...cue,status:'planned',frame:undefined});continue;
  }
  events.push({...cue,frame,localFrame:frame-scene.startFrame,status:cue.file?'resolved':'missing'});
 }
 if(changed)for(const old of previous)if(!changed.has(old.sceneId)&&!events.some(e=>e.id===old.id&&e.sceneId===old.sceneId))events.push(old);
 return {events,warnings};
}

export async function prepareSoundEvents(cwd:string,artifact:any,{actual,changedSceneIds}:{actual?:any[];changedSceneIds?:string[]}={}){
 const read=async(file:string,fallback:any)=>{try{return JSON.parse(await readFile(await safeFile(cwd,file),'utf8'))}catch{return fallback}};
 const plan=await read('sound-plan.json',null);
 const previous=await read('.runtime/sound/sfx-cues.json',await read('audio/sfx-cues.json',{events:[]}));
 const embedded=artifact.scenes.flatMap((s:any)=>(s.soundEvents||[]).map((e:any)=>({...e,sceneId:s.id})));
 const legacy=!plan&&!embedded.length?await read('audio/sfx-cues.json',null):null;
 const planned=Array.isArray(plan?.events)?plan.events:embedded.length?embedded:Array.isArray(legacy?.events)?legacy.events:[];
 // An intentionally removed cue plan is not permission to replay derived
 // runtime cues from an earlier render, including a replaced mix.
 if(!planned.length){await mkdir(path.join(cwd,'.runtime/sound'),{recursive:true});await writeFile(path.join(cwd,'.runtime/sound/sfx-cues.json'),JSON.stringify({schemaVersion:1,fps:artifact.fps,events:[],warnings:[]},null,2));return {events:[],warnings:[]}}
 const motion=actual||((await read('motion-events.json',{events:[]})).events||[]);
 // 素材创作：cue 可引用共享音效资源（sfxId → audio/sfx-index.json），
 // 资源文件只在项目内保存一份。渲染前补齐 cue 的 file 与状态。
 const sfxIndex=await read('audio/sfx-index.json',null);
 const withSfx=(planned||[]).map((cue:any)=>{
  if(!cue?.sfxId||!sfxIndex?.assets?.[cue.sfxId])return cue;
  const asset=sfxIndex.assets[cue.sfxId];
  return {...cue,file:asset.file,source:cue.source||{kind:'library',id:asset.source?.id||cue.sfxId,license:asset.source?.license||asset.source?.licenseNote,url:asset.source?.url,tool:asset.source?.tool,parameters:asset.source?.parameters}};
 });
 const result=resolveSoundEvents(withSfx,motion,artifact.scenes,previous.events,changedSceneIds);
 for(const cue of result.events)if(cue.file){try{await safeFile(cwd,cue.file)}catch{cue.status='missing';result.warnings.push(`音效 ${cue.id} 文件不可用：${cue.file}`)}}
 await mkdir(path.join(cwd,'.runtime/sound'),{recursive:true});
 await writeFile(path.join(cwd,'.runtime/sound/sfx-cues.json'),JSON.stringify({schemaVersion:1,fps:artifact.fps,...result},null,2));
 return result;
}
