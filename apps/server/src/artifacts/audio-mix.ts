import path from 'node:path';
import {cp,readFile,mkdir,rm} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {run} from '../agents/process.ts';
import {safeFile,safePreviewFile,fileHash,previewPath} from './collector.ts';
import {resolveSoundEvents} from '../skills/sound-events.ts';
import {hash} from '../../../../packages/shared/src/contracts.ts';
import type {AudioTrack} from '../../../../packages/shared/src/sound.ts';

function trackWindow(track:AudioTrack,fps:number,startFrame:number,durationFrames:number){
 const duration=durationFrames/fps;
 const start=(track.startFrame||0)/fps-startFrame/fps,length=(track.durationFrames??durationFrames+startFrame)/fps;
 const offset=track.sourceOffsetSeconds||0;
 return {start,length,offset,skip:Math.max(0,-start)+offset,seconds:Math.min(length-Math.max(0,-start),duration-Math.max(0,start)),gain:track.gainDb||0};
}
const trackFilter=(input:number,label:string,window:ReturnType<typeof trackWindow>)=>`[${input}:a]atrim=start=${window.skip}:duration=${window.seconds},asetpts=PTS-STARTPTS,volume=${window.gain}dB,adelay=${Math.round(Math.max(0,window.start)*1000)}:all=1[${label}]`;
const mixFilter=(labels:string[],duration:number,loudness=false)=>`${labels.map(label=>`[${label}]`).join('')}amix=inputs=${labels.length}:duration=longest:normalize=0,alimiter=limit=0.891:level=0${loudness?',loudnorm=I=-14:TP=-1:LRA=11,aresample=48000':''},apad,atrim=duration=${duration}[mix]`;

/** All audio processing remains in FFmpeg. Inputs are task-relative and checked. */
export async function muxAudio(cwd:string,video:string,output:string,tracks:AudioTrack[],{fps,startFrame=0,durationFrames,signal,normalizeLoudness=false}:{fps:number;startFrame?:number;durationFrames:number;signal?:AbortSignal;normalizeLoudness?:boolean}){
 const warnings:string[]=[];const args=['-y','-v','error','-i',video];const filters:string[]=[];let inputs=0;
 const duration=durationFrames/fps;
 for(const track of tracks){
  const window=trackWindow(track,fps,startFrame,durationFrames),{start,length}=window;
  if(start>=duration||start+length<=0)continue;
  try{
   const file=await safeFile(cwd,track.file);
   if(!Number.isFinite(track.gainDb??0)||!Number.isFinite(start)||!Number.isFinite(length)||length<=0)throw new Error('时间或音量无效');
   if(track.loop)args.push('-stream_loop','-1');
   args.push('-i',file);inputs++;
   filters.push(trackFilter(inputs,'a'+inputs,window));
  }catch(error:any){warnings.push(`音轨降级：${track.file}：${error.message}`)}
 }
 if(!inputs){await cp(video,output);return {warnings}}
 const labels=Array.from({length:inputs},(_,i)=>'a'+(i+1));
 const voice=tracks.some(t=>t.kind==='voice'),music=tracks.some(t=>t.kind==='music');
 // A conservative limiter prevents clipping; creative ducking stays in the
 // explicit gains/automation of the authored tracks, rather than guessing speech.
 filters.push(mixFilter(labels,duration,normalizeLoudness));
 args.push('-filter_complex',filters.join(';'),'-map','0:v:0','-map','[mix]','-c:v','copy','-c:a','aac','-b:a','192k','-t',String(duration),'-movflags','+faststart',output);
 try{await run('ffmpeg',args,{cwd,signal})}
 catch(error:any){if(signal?.aborted)throw error;await cp(video,output);warnings.push('音效混音失败，保留画面继续交审：'+error.message)}
 if(voice&&music)warnings.push('人声与配乐已按显式增益混音；请核对口播区间的配乐压低设置');
 return {warnings};
}


// Preview uses only declared, safe input files and the same cue alignment and
// FFmpeg filters as export. The temporary frozen tree is read-only; no
// legacy .runtime cue file may represent fresh browser timing.
async function readPreviewSoundPlan(cwd:string,artifact:any){
 const files=new Set<string>(),warnings:string[]=[];
 const read=async(relative:string)=>{
  const checked=await safePreviewFile(cwd,relative);
  if(!checked){if(existsSync(path.join(cwd,relative)))warnings.push('音频依赖不安全或不可读：'+relative);return null}
  files.add(relative);
  try{return JSON.parse(await readFile(checked.file,'utf8'))}catch{warnings.push('音频依赖 JSON 无效：'+relative);return null}
 };
 const plan=await read('sound-plan.json');
 const embedded=(artifact.scenes||[]).flatMap((scene:any)=>(Array.isArray(scene.soundEvents)?scene.soundEvents:[]).map((event:any)=>({...event,sceneId:scene.id})));
 const legacy=!plan&&!embedded.length?await read('audio/sfx-cues.json'):null;
 const planned=Array.isArray(plan?.events)?plan.events:embedded.length?embedded:Array.isArray(legacy?.events)?legacy.events:[];
 if(plan&&!Array.isArray(plan.events))warnings.push('sound-plan.json 缺少有效 events');
 const needsIndex=planned.some((cue:any)=>cue?.sfxId);
 const index=needsIndex?await read('audio/sfx-index.json'):null;
 const addFile=async(relative:any,label:string)=>{
  const checked=await safePreviewFile(cwd,relative);
  if(!checked){const candidate=previewPath(relative);if(candidate)files.add(candidate);warnings.push(label+' 缺少安全可读音频：'+String(relative||'（空）'));return null}
  files.add(checked.relative);return checked.relative;
 };
 const resolvedPlan:any[]=[];
 for(const cue of planned){
  if(!cue||typeof cue!=='object'||typeof cue.id!=='string'||typeof cue.sceneId!=='string'){warnings.push('sound-plan 存在无效 cue');continue}
  const asset=cue.sfxId?index?.assets?.[cue.sfxId]:null;
  const relative=cue.sfxId?asset?.file:cue.file;
  const file=await addFile(relative,'音效 '+cue.id);
  resolvedPlan.push({...cue,file:file||undefined});
 }
 const tracks:AudioTrack[]=[];
 for(const track of artifact?.nmt?.audioTracks||[]){
  const file=await addFile(track?.file,'显式音轨');
  if(file)tracks.push({...track,file});
 }
 // Match the final render's voice-track inference without duplicating an
 // explicit recorded narration track.
 const narration=previewPath(artifact.narrationAsset);
 if(artifact.narrationAsset&&!narration)warnings.push('口播素材路径无效');
 if(narration&&!tracks.some(track=>track.kind==='voice'||[narration,'public/assets/'+narration,'public/'+narration].includes(track.file))){
  let found:string|null=null;
  for(const relative of [narration,'public/assets/'+narration,'public/'+narration]){const checked=await safePreviewFile(cwd,relative);if(checked){found=checked.relative;break}}
  if(found){files.add(found);tracks.push({file:found,startFrame:0,kind:'voice'})}
  else warnings.push('口播素材无法读取：'+narration);
 }
 return {files:[...files].sort(),warnings,planned:resolvedPlan,tracks,requiresCues:planned.length>0};
}
export async function previewSoundSeeds(cwd:string,artifact:any){
 const {files,warnings,requiresCues,planned}=await readPreviewSoundPlan(cwd,artifact);
 return {files,warnings,requiresCues,plannedCount:planned.length};
}

const audioFormats:Record<string,string>={'.wav':'wav','.mp3':'mp3','.m4a':'mov','.aac':'aac','.flac':'flac','.ogg':'ogg','.opus':'ogg','.mp4':'mov','.mov':'mov','.webm':'matroska'};
export async function mixNmtPreviewAudio({cwd,artifact,actual,output,signal,loudness=false}:{cwd:string;artifact:any;actual:any[];output:string;signal?:AbortSignal;loudness?:boolean}){
 await rm(output,{force:true});
 const inputs=await readPreviewSoundPlan(cwd,artifact);
 const fps=Number(artifact?.fps),durationFrames=(artifact?.scenes||[]).reduce((n:number,s:any)=>Math.max(n,Number(s.startFrame||0)+Number(s.durationFrames||0)),0);
 const warnings=[...inputs.warnings],planned=inputs.planned;
 const resolved=resolveSoundEvents(planned,Array.isArray(actual)?actual:[],artifact.scenes||[]);
 warnings.push(...resolved.warnings);
 if(resolved.events.length!==planned.length||resolved.events.some((cue:any)=>cue.status!=='resolved'||!cue.file||!Number.isInteger(cue.frame)))warnings.push('存在未与实际动作帧及真实素材绑定的音效');
 const tracks:AudioTrack[]=[...inputs.tracks,...resolved.events.filter(cue=>cue.status==='resolved'&&cue.file&&Number.isInteger(cue.frame)).map(cue=>({file:cue.file!,startFrame:cue.frame!-(cue.anchorOffsetFrames||0),durationFrames:cue.durationFrames,gainDb:cue.gainDb,sourceOffsetSeconds:cue.sourceOffsetSeconds,kind:'sfx' as const}))];
 const pending=()=>({audioReady:false,tracks:inputs.tracks.length+planned.length,hasAudio:false,inputDigest:null,mixDigest:null,warnings});
 if(!Number.isFinite(fps)||fps<=0||!Number.isInteger(durationFrames)||durationFrames<=0){warnings.push('无法核验音频时间轴');return pending()}
 if(warnings.length)return pending();
 const duration=durationFrames/fps;
 const fingerprints=async()=>Promise.all(inputs.files.map(async relative=>{const safe=await safePreviewFile(cwd,relative);if(!safe)throw new Error('音频依赖失效：'+relative);return {path:relative,sha256:await fileHash(safe.file)}}));
 let digest:string|null=null;
 try{
  const before=await fingerprints();
  digest=hash({files:before,fps,durationFrames,tracks,events:resolved.events});
  if(!tracks.length)return {audioReady:true,tracks:0,hasAudio:false,inputDigest:digest,mixDigest:null,warnings};
  const args=['-y','-v','error'],filters:string[]=[],labels:string[]=[];
  for(const track of tracks){
   if(signal?.aborted)throw new Error('用户取消任务');
   const safe=await safePreviewFile(cwd,track.file),format=safe&&audioFormats[path.extname(safe.file).toLowerCase()];
   if(!safe||!format)throw new Error('不支持的安全音频输入：'+track.file);
   const window=trackWindow(track,fps,0,durationFrames);
   if(![window.start,window.length,window.offset,window.skip,window.seconds,window.gain].every(Number.isFinite)||window.offset<0||window.seconds<=0)throw new Error('音轨时序或增益无效：'+track.file);
   const input=['-protocol_whitelist','file,pipe','-f',format,'-i',safe.file];
   const meta=JSON.parse(await run('ffprobe',['-v','error','-show_entries','format=duration:stream=codec_type,duration','-of','json',...input],{signal,timeout:5000}));
   const stream=meta.streams?.find((item:any)=>item.codec_type==='audio');
   const streamDuration=Number(stream?.duration);const length=Number.isFinite(streamDuration)&&streamDuration>0?streamDuration:Number(meta.format?.duration);
   if(!stream||!Number.isFinite(length)||length<=0||!track.loop&&window.skip>=length)throw new Error('音轨缺少可解码的实际区间：'+track.file);
   if(track.loop)args.push('-stream_loop','-1');
   args.push(...input);
   const label='a'+labels.length;filters.push(trackFilter(labels.length,label,window));labels.push(label);
  }
  filters.push(mixFilter(labels,duration,loudness));
  await mkdir(path.dirname(output),{recursive:true});
  args.push('-filter_complex',filters.join(';'),'-map','[mix]','-vn','-c:a','aac','-b:a','192k','-t',String(duration),output);
  await run('ffmpeg',args,{signal});
  const meta=JSON.parse(await run('ffprobe',['-v','error','-show_entries','format=duration:stream=codec_type','-of','json',output],{signal,timeout:5000}));
  if(!meta.streams?.some((stream:any)=>stream.codec_type==='audio')||meta.streams.some((stream:any)=>stream.codec_type==='video')||Math.abs(Number(meta.format?.duration)-duration)>Math.max(.1,1/fps))throw new Error('实际混音缺少正确的音频覆盖范围');
  await run('ffmpeg',['-v','error','-xerror','-i',output,'-t','0.3','-f','null','-'],{signal,timeout:5000});
  if(hash(before)!==hash(await fingerprints()))throw new Error('音频输入在合成期间发生变化');
  return {audioReady:true,tracks:tracks.length,hasAudio:true,inputDigest:digest,mixDigest:await fileHash(output),warnings};
 }catch(error:any){await rm(output,{force:true});if(signal?.aborted)throw error;warnings.push('音频预览尚未核验：'+error.message);return pending()}
}

/** Full-film encoded review/export must not promote a silent or partially
 * aligned render when its actual authored NMT sound input requires audio. */
export async function assertNmtReviewAudio(cwd:string,artifact:any,result:any,video:{hasAudio?:boolean}){
 if(!artifact?.nmt)return;
 const sound=await previewSoundSeeds(cwd,artifact);
 if(sound.warnings.length)throw new Error('音轨输入未就绪：'+sound.warnings.join('；'));
 if((sound.requiresCues||artifact.nmt.audioTracks?.length||artifact.narrationAsset)&&video.hasAudio!==true)throw new Error('审核视频缺少作品声明的真实音轨');
 if(sound.requiresCues&&(!Array.isArray(result?.soundEvents)||result.soundEvents.length!==sound.plannedCount||result.soundEvents.some((cue:any)=>cue.status!=='resolved'||!cue.file||!Number.isInteger(cue.frame))))throw new Error('当前渲染未核验全部实际声音 cue，不可进入成片审核');
}
