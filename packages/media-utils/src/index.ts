import {run} from '../../../apps/server/src/agents/process.ts';
import type {SubtitleCue} from '../../shared/src/timeline.ts';

export interface MediaProbe {
  duration:number|null;
  width?:number;
  height?:number;
  fps?:number;
  hasAudio:boolean;
  hasVideo:boolean;
  codec?:string;
  format?:string;
}

const toSeconds=(h:string,m:string,s:string,ms:string)=>Number(h)*3600+Number(m)*60+Number(s)+Number(ms.padEnd(3,'0'))/1000;

/** SRT/VTT timestamps → cues already expressed in frames at the timeline fps.
 *  Malformed cues are skipped and reported, never repaired by guessing. */
export function parseSubtitleCues(text:string,fps:number):{cues:SubtitleCue[];skipped:number}{
 if(!(fps>0))throw new Error('解析字幕需要有效的 fps');
 const normalized=text.replace(/^﻿/,'').replace(/\r\n?/g,'\n');
 const cues:SubtitleCue[]=[];let skipped=0;
 for(const block of normalized.split(/\n{2,}/)){
  const lines=block.split('\n').filter(line=>line.trim());
  const timing=lines.find(line=>line.includes('-->'));
  if(!timing)continue;
  const match=timing.match(/(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})\s*-->\s*(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})/);
  if(!match){skipped++;continue}
  const content=lines.filter(line=>line!==timing&&!/^\d+$/.test(line)).join(' ').trim();
  if(!content){skipped++;continue}
  const startFrame=Math.round(toSeconds(match[1],match[2],match[3],match[4])*fps);
  const endFrame=Math.round(toSeconds(match[5],match[6],match[7],match[8])*fps);
  if(endFrame<=startFrame){skipped++;continue}
  cues.push({startFrame,endFrame,text:content});
 }
 cues.sort((a,b)=>a.startFrame-b.startFrame);
 return {cues,skipped};
}

/** FFprobe facts used by the timeline builder and render validation. */
export async function probeMedia(file:string):Promise<MediaProbe>{
 const info=JSON.parse(await run('ffprobe',['-v','error','-show_entries','format=duration,format_name:stream=codec_type,codec_name,width,height,r_frame_rate,duration','-of','json',file],{timeout:30000}));
 const streams=info.streams||[];
 const video=streams.find((stream:any)=>stream.codec_type==='video');
 const audio=streams.find((stream:any)=>stream.codec_type==='audio');
 const duration=Number(info.format?.duration??video?.duration??audio?.duration);
 let fps:number|undefined;
 if(video?.r_frame_rate){const [num,den]=String(video.r_frame_rate).split('/').map(Number);if(num&&den)fps=Number((num/den).toFixed(3))}
 return {
  duration:Number.isFinite(duration)&&duration>0?Number(duration.toFixed(3)):null,
  width:video?.width,height:video?.height,fps,
  hasAudio:Boolean(audio),hasVideo:Boolean(video),
  codec:(video||audio)?.codec_name,format:info.format?.format_name,
 };
}
