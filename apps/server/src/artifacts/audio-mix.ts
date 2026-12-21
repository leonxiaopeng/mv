import path from 'node:path';
import {cp} from 'node:fs/promises';
import {run} from '../agents/process.ts';
import {safeFile} from './collector.ts';
import type {AudioTrack} from '../../../../packages/shared/src/sound.ts';

/** All audio processing remains in FFmpeg. Inputs are task-relative and checked. */
export async function muxAudio(cwd:string,video:string,output:string,tracks:AudioTrack[],{fps,startFrame=0,durationFrames,signal}:{fps:number;startFrame?:number;durationFrames:number;signal?:AbortSignal}){
 const warnings:string[]=[];const args=['-y','-v','error','-i',video];const filters:string[]=[];let inputs=0;
 const duration=durationFrames/fps;
 for(const track of tracks){
  const start=(track.startFrame||0)/fps-startFrame/fps;
  const length=(track.durationFrames??durationFrames+startFrame)/fps;
  if(start>=duration||start+length<=0)continue;
  try{
   const file=await safeFile(cwd,track.file);
   if(!Number.isFinite(track.gainDb??0)||!Number.isFinite(start)||!Number.isFinite(length)||length<=0)throw new Error('时间或音量无效');
   if(track.loop)args.push('-stream_loop','-1');
   args.push('-i',file);inputs++;
   const skip=Math.max(0,-start)+(track.sourceOffsetSeconds||0);
   const seconds=Math.min(length-Math.max(0,-start),duration-Math.max(0,start));
   filters.push(`[${inputs}:a]atrim=start=${skip}:duration=${seconds},asetpts=PTS-STARTPTS,volume=${track.gainDb||0}dB,adelay=${Math.round(Math.max(0,start)*1000)}:all=1[a${inputs}]`);
  }catch(error:any){warnings.push(`音轨降级：${track.file}：${error.message}`)}
 }
 if(!inputs){await cp(video,output);return {warnings}}
 const labels=Array.from({length:inputs},(_,i)=>`[a${i+1}]`).join('');
 const voice=tracks.some(t=>t.kind==='voice'),music=tracks.some(t=>t.kind==='music');
 // A conservative limiter prevents clipping; creative ducking stays in the
 // explicit gains/automation of the authored tracks, rather than guessing speech.
 filters.push(`${labels}amix=inputs=${inputs}:duration=longest:normalize=0,alimiter=limit=0.891:level=0,apad,atrim=duration=${duration}[mix]`);
 args.push('-filter_complex',filters.join(';'),'-map','0:v:0','-map','[mix]','-c:v','copy','-c:a','aac','-b:a','192k','-t',String(duration),'-movflags','+faststart',output);
 try{await run('ffmpeg',args,{cwd,signal,timeout:120000})}
 catch(error:any){if(signal?.aborted)throw error;await cp(video,output);warnings.push('音效混音失败，保留画面继续交审：'+error.message)}
 if(voice&&music)warnings.push('人声与配乐已按显式增益混音；请核对口播区间的配乐压低设置');
 return {warnings};
}
