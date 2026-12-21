import {cp,mkdir,readdir,readFile,stat,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {run as runProcess} from '../agents/process.ts';
import {hasReferenceBreakdown,injectReferenceBreakdown} from './reference.ts';

const exists=async(file:string)=>{try{await stat(file);return true}catch{return false}};

/** Deterministic preprocessing for a directly uploaded reference video:
 * transcript (SRT or local Whisper), cut candidates, frames and contact sheet.
 * It never calls an AI agent and never writes outside `dir`. Missing optional
 * tools (e.g. Whisper) become warnings and an empty transcript. */
export async function runReferenceStudy({dir,videoFile,subtitleFile,skillRoot,runCommand=runProcess,onLog=()=>{}}:{dir:string;videoFile:string;subtitleFile?:string|null;skillRoot:string;runCommand?:any;onLog?:(text:string)=>void}){
 const warnings:string[]=[];const scripts=path.join(skillRoot,'scripts');
 const step=async(script:string,args:string[],optional=false)=>{
  try{
   onLog(`[参考预处理] ${script}\n`);
   await runCommand('python3',[path.join(scripts,script),...args],{cwd:dir,timeout:600000,onLog});
   return true;
  }catch(error:any){
   if(!optional)throw error;
   warnings.push(`${script}：${error.message}`);onLog(`[参考预处理] 跳过 ${script}：${error.message}\n`);return false;
  }
 };
 if(!await exists(path.join(dir,'逐字稿.json'))){
  if(subtitleFile)await step('transcribe.py',['--srt',subtitleFile,'-o','逐字稿.json']);
  else{
   const ok=await step('transcribe.py',[videoFile,'-o','逐字稿.json'],true);
   if(!ok){warnings.push('没有字幕且本地 Whisper 不可用：参考逐字稿为空');await writeFile(path.join(dir,'逐字稿.json'),'[]\n')}
  }
 }
 await step('cuts.py',[videoFile],true);
 const tableExists=await exists(path.join(dir,'镜头表.json'));
 await step('frames.py',[videoFile,...(tableExists?['--replace']:[])],true);
 if(await exists(path.join(dir,'镜头表.json')))await step('sheet.py',['镜头表.json'],true);
 const parseTimes=(text:string)=>text.split(/\r?\n/).map(line=>line.trim()).filter(Boolean).map(Number).filter((value:number)=>Number.isFinite(value)&&value>=0);
 let cuts:number[]=[];try{cuts=parseTimes(await readFile(path.join(dir,'切点.txt'),'utf8'))}catch{}
 let suspected:number[]=[];try{suspected=parseTimes(await readFile(path.join(dir,'切点-疑似.txt'),'utf8'))}catch{}
 let transcript:any[]=[];try{const parsed=JSON.parse(await readFile(path.join(dir,'逐字稿.json'),'utf8'));if(Array.isArray(parsed))transcript=parsed}catch{}
 let scenes:any[]=[];try{const parsed=JSON.parse(await readFile(path.join(dir,'镜头表.json'),'utf8'));if(Array.isArray(parsed))scenes=parsed}catch{}
 let frames:string[]=[];try{frames=(await readdir(path.join(dir,'frames'))).filter(name=>/\.(jpe?g|png|webp)$/i.test(name)).sort().map(name=>'frames/'+name)}catch{}
 return {dir,videoFile,subtitleFile:subtitleFile||null,meta:{videoFile,subtitleFile:subtitleFile||null,sceneCount:scenes.length,frameCount:frames.length,transcriptCues:transcript.length},cuts,suspected,transcript,scenes,frames,warnings};
}

/** Write the study into the task workdir as read-only research context.
 * Text is written under skills_producer/context/reference/; frames are copied
 * for the LLM to look at. The reference video itself is never copied. */
export async function injectReferenceStudy(cwd:string,study:any){
 if(!study)return null;
 const target=path.join(cwd,'skills_producer','context','reference');
 await mkdir(path.join(target,'frames'),{recursive:true});
 const index={
  video:study.videoFile,
  ...(study.videoInfo||study.meta?.videoInfo||{}),
  sceneCount:study.scenes?.length||0,
  transcriptCues:study.transcript?.length||0,
  frames:(study.frames||[]).length,
  note:'原片与截帧只供研究，不随项目复制、不进入成片；借鉴做法、结构与节奏，画面、文字与声音必须来自用户素材与需求。',
 };
 await writeFile(path.join(target,'meta.json'),JSON.stringify({...index,title:study.title||path.basename(study.videoFile||'参考视频'),cuts:study.cuts||[]},null,2));
 await writeFile(path.join(target,'cuts.json'),JSON.stringify({cuts:study.cuts||[],suspected:study.suspected||[]},null,2));
 await writeFile(path.join(target,'transcript.json'),JSON.stringify(study.transcript||[],null,2));
 if(study.scenes?.length)await writeFile(path.join(target,'镜头表.json'),JSON.stringify(study.scenes,null,2));
 for(const frame of study.frames||[]){
  const source=path.join(study.dir,...String(frame).split('/'));
  await cp(source,path.join(target,...String(frame).split('/'))).catch(()=>{});
 }
 return target;
}

/** In one call: inject existing breakdown snapshot (if any) and direct video
 * study (if any) into the task workdir. Returns what was injected. */
export async function prepareProjectReference({project,cwd,breakdown,onLog=()=>{}}:{project:any;cwd:string;breakdown?:any;onLog?:(text:string)=>void}){
 let injected=false,studyPath:string|null=null,studyWarnings:string[]=[];
 if(hasReferenceBreakdown(project.referenceBreakdown)){
  await injectReferenceBreakdown(cwd,project.referenceBreakdown);
  injected=true;
 }
 const source=project.referenceSource;
 if(source?.id&&breakdown){
  try{
   const record=await breakdown.read(String(source.id));
   if(record?.videoFile){
    const study=await runReferenceStudy({dir:breakdown.dirFor(record.id),videoFile:record.videoFile,subtitleFile:record.subtitleFile||null,skillRoot:breakdown.skillRoot,runCommand:breakdown.runCommand||runProcess,onLog});
    studyWarnings=study.warnings;(study as any).title=record.title;(study as any).videoInfo=record.videoInfo||null;
    studyPath=await injectReferenceStudy(cwd,study);
    injected=true;
    for(const warning of studyWarnings)onLog(`\n[参考预处理] ${warning}\n`);
   }
  }catch(error:any){studyWarnings.push('参考视频预处理失败：'+error.message);onLog(`\n[参考预处理] 失败（继续创作）：${error.message}\n`)}
 }
 return {injected,studyPath,warnings:studyWarnings};
}

/** Short prompt note for the material flow's reference context. */
export function materialReferenceNote(project:any){
 const hasStudy=Boolean(project.referenceSource)||hasReferenceBreakdown(project.referenceBreakdown);
 if(!hasStudy)return '';
 const source=project.referenceSource;
 const parts=[source?`参考视频「${source.title||'参考视频'}」的元数据、切点、截帧与逐字稿在 skills_producer/context/reference/（只读研究）。`:'',hasReferenceBreakdown(project.referenceBreakdown)?'已有拆片的镜头表/统计/总结在 skills_producer/context/reference-breakdown/（只读研究）。':''];
 return `\n【参考材料 · 只读】${parts.join('')}请自己查看截帧与文本，在 reference-analysis.json 写出口播/镜头/字幕、动效与节奏、视觉风格与可借鉴做法；只借鉴做法与结构，不要求逐镜复刻，禁止在成片中使用原片画面、文字与声音。\n`;
}
