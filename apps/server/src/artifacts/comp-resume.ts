import {mkdir,readdir,link,open,rename,readFile,rm} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {hash} from '../../../../packages/shared/src/contracts.ts';
import {fileHash,safeFile} from './collector.ts';

export const manifestDigest=(manifest:any)=>hash((manifest.artifacts||[]).map(({path,sha256})=>({path,sha256})).sort((a,b)=>a.path.localeCompare(b.path)));
// The comp renderer muxes the indexed audio stream after recording the image
// sequence. Only omit it from the frame fingerprint when the visual source
// has no audio dependency; the full artifact/approval hash still covers it.
async function muxOnlyAudio(manifest:any,artifact:any){
 const audio=artifact.compAudio;
 if(typeof audio!=='string'||!audio||manifest.audio!==audio||typeof manifest.workDir!=='string')return null;
 const name=path.basename(audio).toLowerCase();
 try{
  for(const file of manifest.artifacts||[]){
   if(file.path==='studio-artifacts.json'||! /\.(html?|css|js|mjs|cjs|jsx|ts|tsx|svg|json)$/i.test(file.path))continue;
   const source=await readFile(await safeFile(manifest.workDir,file.path),'utf8');
   const lower=source.toLowerCase();
   if(lower.includes(name)||lower.includes(encodeURIComponent(name))||/AudioContext|decodeAudioData|new\s+Audio\b|AudioBuffer|HTMLAudioElement|<audio\b/i.test(source))return null;
  }
  return audio;
 }catch{return null}
}
export async function compRenderKey(manifest:any,artifact:any,quality:string){
 const mux=await muxOnlyAudio(manifest,artifact);
 const files=(manifest.artifacts||[]).filter(file=>file.path!==mux&&path.basename(file.path)!=='.DS_Store');
 return hash({version:2,files:manifestDigest({artifacts:files}),comp:artifact.compPath,audio:artifact.compAudio||null,fps:artifact.fps,width:artifact.width,height:artifact.height,quality,renderer:await fileHash(artifact.compRenderer.script)});
}
// onetake's render.py auto_workers() derives free memory from vm_stat's
// free+inactive+speculative pages. On macOS with a running desktop/IDE that
// value is ~4 GB, so the 4 GB reserve makes it collapse to a single browser
// worker even on a 10-core machine. The platform passes an explicit worker
// count instead: cores − 2 (max 8), capped by total memory after a 6 GB
// reserve (leave room for macOS, the studio server and the user's desktop).
export function compRenderWorkers(quality:'pilot'|'preview'|'final',env:Record<string,string|undefined>=process.env,machine={cores:Math.max(1,os.availableParallelism?.()||os.cpus().length),totalGb:os.totalmem()/2**30}){
 const raw=env.STUDIO_COMP_RENDER_WORKERS;
 if(raw!==undefined&&String(raw).trim()!==''){
  const value=Number(raw);
  if(!Number.isInteger(value)||value<1||value>32)throw new Error('STUDIO_COMP_RENDER_WORKERS 必须是 1–32 的整数');
  return value;
 }
 const coresCap=Math.min(8,Math.max(1,machine.cores-2));
 const perWorkerGb=quality==='final'?2:1;
 const memoryCap=Math.max(1,Math.floor((machine.totalGb-6)/perWorkerGb));
 return Math.max(1,Math.min(coresCap,memoryCap));
}
// Only interruptions can be retried from complete frames. A normal nonzero
// exit can be the Skill's own verification rejecting the composition, and
// must return to the Agent with the original error and existing files.
export function isCompRenderInterruption(message:string){
 return /无新进展|执行超时|退出 (?:SIGTERM|SIGKILL|SIGINT|130|137|143)\b/.test(message);
}
export function compRenderTimeoutMs(value=process.env.STUDIO_COMP_RENDER_TIMEOUT_MINUTES){
 const minutes=value===undefined||value.trim()===''?360:Number(value);
 if(!Number.isFinite(minutes)||minutes<=0||minutes>1440)throw new Error('STUDIO_COMP_RENDER_TIMEOUT_MINUTES 必须大于 0 且不超过 1440');
 return Math.round(minutes*60000);
}
// Parse the onetake render.py progress lines so a stalled render can report
// exactly how many frames were produced and kept.
export function renderProgressOf(text:string){
 let total=0,done=0;
 for(const line of String(text||'').split(/\r?\n/)){
  const p=line.trim().match(/^(\d+)\/(\d+)\s+\d+s$/);
  if(p){done=Number(p[1]);total=Number(p[2]);continue}
  const h=line.trim().match(/^(\d+) frames on (\d+) workers?/);
  if(h){total=Number(h[1]);done=0}
 }
 return total?`渲染进度 ${done}/${total} 帧（完整帧已保留）`:`已有 ${done} 帧`;
}
// Keep only the newest comp frame caches; resumed runs reuse the matching key
// and old unreferenced caches would otherwise grow without bound.
export async function pruneCompRenderCaches(runtimeRoot:string,keep=3){
 const base=path.join(runtimeRoot,'comp-render');
 const entries=await readdir(base,{withFileTypes:true}).catch(()=>[] as any[]);
 const dirs=entries.filter(entry=>entry.isDirectory());
 const dated=await Promise.all(dirs.map(async entry=>{
  const dir=path.join(base,entry.name);
  const frames=path.join(dir,'_frames');
  const names=await readdir(frames).catch(()=>[] as string[]);
  let newest=0;
  for(const name of names){try{const info=await (await open(path.join(frames,name))).stat();newest=Math.max(newest,info.mtimeMs)}catch{}}
  return {dir,mtime:newest,count:names.length};
 }));
 dated.sort((a,b)=>b.mtime-a.mtime);
 for(const item of dated.slice(Math.max(0,keep)))await rm(item.dir,{recursive:true,force:true});
 return dated.slice(Math.max(0,keep)).length;
}
export async function frameCount(dir:string){
 const names=await readdir(path.join(dir,'_frames')).catch(()=>[] as string[]);
 return names.filter(name=>/^\d{5}\.png$/.test(name)).length;
}
async function completePng(file:string,width:number,height:number){
 const fd=await open(file,'r').catch(()=>null);if(!fd)return false;
 try{
  const size=(await fd.stat()).size;if(size<45)return false;
  const header=Buffer.alloc(24),end=Buffer.alloc(12);
  await fd.read(header,0,24,0);await fd.read(end,0,12,size-12);
  return header.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex'))&&header.readUInt32BE(16)===width&&header.readUInt32BE(20)===height&&end.equals(Buffer.from('0000000049454e44ae426082','hex'));
 }finally{await fd.close()}
}
export async function prepareCompFrames(dir:string,width:number,height:number,backup?:string){
 const frames=path.join(dir,'_frames');
 await mkdir(frames,{recursive:true});
 const names=async(where:string)=>(await readdir(where).catch(()=>[] as string[])).filter(name=>/^\d{5}\.png$/.test(name));
 for(const name of await names(frames)){
  const file=path.join(frames,name);
  if(!await completePng(file,width,height))await rename(file,path.join(dir,name+'.partial'));
 }
 if(backup&&path.resolve(backup)!==path.resolve(frames)){
  for(const name of await names(backup)){
   const source=path.join(backup,name);
   if(await completePng(source,width,height))await link(source,path.join(frames,name)).catch(error=>{if(error.code!=='EEXIST')throw error});
  }
 }
 return (await names(frames)).length;
}
