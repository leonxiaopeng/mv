import {cp,mkdir,readdir,readFile,realpath,stat,writeFile,rm} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import path from 'node:path';
import {run as runProcess} from '../agents/process.ts';
import {hasReferenceBreakdown,injectReferenceBreakdown} from './reference.ts';
import {parseSubtitleCues} from '../../../../packages/media-utils/src/index.ts';
import {assetFingerprint} from '../assets/manifest.ts';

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
 return readReferenceStudy({dir,videoFile,subtitleFile,warnings});
}

// A reference may already have been studied independently. Reading that
// evidence is cheap and never invokes Whisper, FFmpeg or a model.
const inside=async(root:string,relative:string)=>{
 if(!relative||path.isAbsolute(relative))throw new Error('参考文件路径无效');
 const target=await realpath(path.resolve(root,relative));const resolvedRoot=await realpath(root);
 if(!target.startsWith(resolvedRoot+path.sep))throw new Error('参考文件越界');
 return target;
};
async function readReferenceStudy({dir,videoFile,subtitleFile,warnings=[],notBefore=0}:{dir:string;videoFile:string;subtitleFile?:string|null;warnings?:string[];notBefore?:number}){
 const read=async(name:string)=>{const file=await inside(dir,name);const info=await stat(file);if(!info.isFile()||info.mtimeMs<notBefore)throw new Error('缓存参考结果无效或已过期');return readFile(file,'utf8')};
 const parseTimes=(text:string)=>text.split(/\r?\n/).map(line=>line.trim()).filter(Boolean).map(Number).filter((value:number)=>Number.isFinite(value)&&value>=0);
 let cuts:number[]=[];try{cuts=parseTimes(await read('切点.txt'))}catch{}
 let suspected:number[]=[];try{suspected=parseTimes(await read('切点-疑似.txt'))}catch{}
 let transcript:any[]=[];try{const parsed=JSON.parse(await read('逐字稿.json'));if(Array.isArray(parsed))transcript=parsed}catch{}
 let scenes:any[]=[];try{const parsed=JSON.parse(await read('镜头表.json'));if(Array.isArray(parsed))scenes=parsed}catch{}
 let frames:string[]=[];try{const frameDir=await inside(dir,'frames');for(const name of (await readdir(frameDir)).filter(name=>/\.(jpe?g|png|webp)$/i.test(name)).sort()){const relative='frames/'+name;const file=await inside(dir,relative).catch(()=>null);const info=file?await stat(file).catch(()=>null):null;if(info?.isFile()&&info.mtimeMs>=notBefore)frames.push(relative)}}catch{}
 return {dir,videoFile,subtitleFile:subtitleFile||null,meta:{videoFile,subtitleFile:subtitleFile||null,sceneCount:scenes.length,frameCount:frames.length,transcriptCues:transcript.length},cuts,suspected,transcript,scenes,frames,warnings};
}

/** Write the study into the task workdir as read-only research context.
 * Text is written under skills_producer/context/reference/; frames are copied
 * for the LLM to look at. The reference video itself is never copied. */
export async function injectReferenceStudy(cwd:string,study:any,{copyFrames=true,partial=false}:{copyFrames?:boolean;partial?:boolean}={}){
 if(!study)return null;
 const target=path.join(cwd,'skills_producer','context','reference');
 await mkdir(target,{recursive:true});
 if(copyFrames)await mkdir(path.join(target,'frames'),{recursive:true});
 else if(partial)await rm(path.join(target,'frames'),{recursive:true,force:true});
 const index={
  video:study.videoFile,
  ...(study.sourceVideoPath?{sourceVideoPath:study.sourceVideoPath,sourceSubtitlePath:study.sourceSubtitlePath||null,sourceResearchDir:study.dir,available:{cuts:!!study.cuts?.length,transcript:!!study.transcript?.length,scenes:!!study.scenes?.length,frames:study.frames||[]}}:{}),
  ...(study.videoInfo||study.meta?.videoInfo||{}),
  sceneCount:study.scenes?.length||0,
  transcriptCues:study.transcript?.length||0,
  frames:(study.frames||[]).length,
  note:'原片与截帧只供研究，不随项目复制、不进入成片；借鉴做法、结构与节奏，画面、文字与声音必须来自用户素材与需求。',
 };
 await writeFile(path.join(target,'meta.json'),JSON.stringify({...index,title:study.title||path.basename(study.videoFile||'参考视频'),cuts:study.cuts||[]},null,2));
 const writeOptional=async(name:string,value:any,available:boolean)=>{const file=path.join(target,name);if(available||!partial)await writeFile(file,JSON.stringify(value,null,2));else await rm(file,{force:true});};
 await writeOptional('cuts.json',{cuts:study.cuts||[],suspected:study.suspected||[]},!!(study.cuts?.length||study.suspected?.length));
 await writeOptional('transcript.json',study.transcript||[],!!study.transcript?.length);
 if(study.scenes?.length)await writeFile(path.join(target,'镜头表.json'),JSON.stringify(study.scenes,null,2));
 else if(partial)await rm(path.join(target,'镜头表.json'),{force:true});
 if(copyFrames)for(const frame of study.frames||[]){
  const source=await inside(study.dir,String(frame)).catch(()=>null);
  if(source)await cp(source,path.join(target,...String(frame).split('/'))).catch(()=>{});
 }
 return target;
}

/** In one call: inject existing breakdown snapshot (if any) and direct video
 * study (if any) into the task workdir. Returns what was injected. */
export async function prepareProjectReference({project,cwd,breakdown,onLog=()=>{}}:{project:any;cwd:string;breakdown?:any;onLog?:(text:string)=>void}){
 let injected=false,studyPath:string|null=null,studyWarnings:string[]=[],readDirs:string[]=[];
 if(hasReferenceBreakdown(project.referenceBreakdown)){
  const marker=path.join(cwd,'skills_producer','context','reference-breakdown','.snapshot-hash');
  const hash=String(project.referenceBreakdown.snapshotHash||'');
  let cached='';try{cached=await readFile(marker,'utf8')}catch{}
  if(hash&&cached===hash)injected=true;
  else{await injectReferenceBreakdown(cwd,project.referenceBreakdown);if(hash)await writeFile(marker,hash).catch(()=>{});injected=true}
 }
 const source=project.referenceSource;
 if(source?.id&&breakdown){
  try{
   const record=await breakdown.read(String(source.id));
   if(!record||!source.videoFile)throw new Error('冻结的参考视频来源不存在');
   const dir=await realpath(breakdown.dirFor(String(source.id)));
   // Resolve only the filenames frozen at project creation; never silently
   // substitute a later replacement from the mutable breakdown record.
   const sourceFile=await inside(dir,String(source.videoFile));
   const info=await stat(sourceFile);if(!info.isFile())throw new Error('参考视频不是文件');
   const subtitleFile=source.subtitleFile?await inside(dir,String(source.subtitleFile)):null;
   const subInfo=subtitleFile?await stat(subtitleFile):null;
   if(subInfo&&!subInfo.isFile())throw new Error('参考字幕不是文件');
   const marker=path.join(cwd,'skills_producer','context','reference','.study-fingerprint.json');
   let cached:any=null;try{cached=JSON.parse(await readFile(marker,'utf8'))}catch{}
   const videoIdentity=await assetFingerprint(sourceFile,cached?.videoIdentity);
   const subtitleIdentity=subtitleFile?await assetFingerprint(subtitleFile,cached?.subtitleIdentity):null;
   const frozenFingerprint=createHash('sha256').update(JSON.stringify({video:videoIdentity.fingerprint,subtitle:subtitleIdentity?.fingerprint||null})).digest('hex');
   if(source._fingerprint&&source._fingerprint!==frozenFingerprint)throw new Error('参考原片或字幕已变更，需重新选择参考');
   source._fingerprint=frozenFingerprint;
   const matching=record.videoFile===source.videoFile&&((record.subtitleFile||null)===(source.subtitleFile||null));
   const sidecars=matching?await Promise.all(['切点.txt','切点-疑似.txt','逐字稿.json','镜头表.json','frames'].map(async(name)=>{const file=await inside(dir,name).catch(()=>null);const meta=file?await stat(file).catch(()=>null):null;return [name,meta?.size||0,meta?.mtimeMs||0,meta?.ctimeMs||0]})):[];
   const fingerprint=createHash('sha256').update(JSON.stringify({version:3,id:source.id,frozenFingerprint,sidecars})).digest('hex');
   readDirs=[dir];
   if(breakdown.skillRoot&&await exists(breakdown.skillRoot))readDirs.push(breakdown.skillRoot);
   const index=await stat(path.join(cwd,'skills_producer','context','reference','meta.json')).catch(()=>null);
   if(cached?.fingerprint===fingerprint&&index){studyPath=path.join(cwd,'skills_producer','context','reference');injected=true}
   else{
    const study:any=await readReferenceStudy({dir,videoFile:String(source.videoFile),subtitleFile:source.subtitleFile||null,notBefore:matching?Math.max(info.mtimeMs,subInfo?.mtimeMs||0):Infinity});
    if(subtitleFile){const parsed=parseSubtitleCues(await readFile(subtitleFile,'utf8'),1000);if(parsed.cues.length)study.transcript=parsed.cues.map(cue=>({start:cue.startFrame/1000,end:cue.endFrame/1000,text:cue.text}));if(parsed.skipped)studyWarnings.push(`参考字幕有 ${parsed.skipped} 条无法解析`)}
    study.title=source.title||'参考视频';study.videoInfo=source.videoInfo||null;
    study.sourceVideoPath=sourceFile;study.sourceSubtitlePath=subtitleFile;
    studyPath=await injectReferenceStudy(cwd,study,{copyFrames:false,partial:true});
    await writeFile(marker,JSON.stringify({fingerprint,videoIdentity:{_statKey:videoIdentity.statKey,_fingerprint:videoIdentity.fingerprint},subtitleIdentity:subtitleIdentity?{_statKey:subtitleIdentity.statKey,_fingerprint:subtitleIdentity.fingerprint}:null,at:new Date().toISOString()}));
    injected=true;
    if(!study.scenes.length)onLog('\n[参考材料] 仅登记原片及已有研究；需要拆解时由 Agent 按需调用工具。\n');
   }
  }catch(error:any){studyWarnings.push('参考视频预处理失败：'+error.message);onLog(`\n[参考预处理] 失败（继续创作）：${error.message}\n`)}
 }
 return {injected,studyPath,warnings:studyWarnings,readDirs};
}

/** Short prompt note for the material flow's reference context. */
export function materialReferenceNote(project:any){
 const hasStudy=Boolean(project.referenceSource)||hasReferenceBreakdown(project.referenceBreakdown);
 if(!hasStudy)return '';
 const source=project.referenceSource;
 const parts=[source?`参考视频「${source.title||'参考视频'}」的冻结来源及实际已有研究见 skills_producer/context/reference/meta.json（只读，部分资料可能尚未生成；需要时按需分析原片）。`:'',hasReferenceBreakdown(project.referenceBreakdown)?'已有拆片的镜头表/统计/总结在 skills_producer/context/reference-breakdown/（只读研究）。':''];
 return `\n【参考材料 · 只读】${parts.join('')}参考材料只用于研究，原片画面、文字与声音不进入成片；成片使用用户素材与需求创作。可选的参考分析写在 reference-analysis.json（口播/镜头/字幕、动效与节奏、视觉风格与可借鉴做法）。\n`;
}
