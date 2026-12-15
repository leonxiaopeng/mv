import type {Timeline,TimelineAudioTrack,TimelineScene,SubtitleCue} from '../../shared/src/timeline.ts';

export interface SceneTiming {
  scene:TimelineScene;
  /** Index in the timeline. */
  index:number;
  /** Absolute start frame in the composition. */
  startFrame:number;
  /** Absolute end frame (exclusive). */
  endFrame:number;
  durationFrames:number;
}

/** Cumulative layout of scenes. It is derived, never stored, so the timeline
 *  has exactly one source of truth: per-scene durations. */
export function sceneTimings(timeline:Timeline):SceneTiming[]{
 let cursor=0;
 return timeline.scenes.map((scene,index)=>{
  const timing={scene,index,startFrame:cursor,endFrame:cursor+scene.durationFrames,durationFrames:scene.durationFrames};
  cursor=scene.durationFrames+cursor;
  return timing;
 });
}

export function totalFrames(timeline:Timeline):number{
 return timeline.scenes.reduce((sum,scene)=>sum+scene.durationFrames,0);
}

export function durationSeconds(timeline:Timeline):number{
 return totalFrames(timeline)/timeline.fps;
}

/** Frame at a given time, clamped into the composition. */
export function frameAtSeconds(timeline:Timeline,seconds:number):number{
 return Math.min(Math.max(0,Math.round(seconds*timeline.fps)),Math.max(0,totalFrames(timeline)-1));
}

export function sceneAtFrame(timeline:Timeline,frame:number):SceneTiming|null{
 const timings=sceneTimings(timeline);
 return timings.find(timing=>frame>=timing.startFrame&&frame<timing.endFrame)||timings.at(-1)||null;
}

/** Audio tracks clipped to the composition. Tracks starting after the last
 *  scene are dropped; a warning is returned instead of silently extending. */
export function audioTracks(timeline:Timeline):{track:TimelineAudioTrack;startFrame:number;endFrame:number;warnings:string[]}[]{
 const total=totalFrames(timeline);
 return (timeline.audio||[]).flatMap(track=>{
  const startFrame=track.startFrame||0;
  if(startFrame>=total)return [];
  const endFrame=Math.min(track.endFrame||total,total);
  const warnings:string[]=[];
  if(track.endFrame&&track.endFrame>total)warnings.push(`音轨 ${track.src} 被裁剪到片长 ${total} 帧`);
  return [{track,startFrame,endFrame,warnings}];
 });
}

/** Subtitle cues clamped to the composition, with overlap detection used by
 *  validation warnings (overlaps are reported, never silently merged). */
export function subtitleCues(timeline:Timeline):{cues:SubtitleCue[];warnings:string[]}{
 const cues=(timeline.subtitles?.cues||[]).map(cue=>({...cue,endFrame:Math.min(cue.endFrame,totalFrames(timeline))})).filter(cue=>cue.endFrame>cue.startFrame&&cue.startFrame<totalFrames(timeline));
 const warnings:string[]=[];
 for(let i=1;i<cues.length;i++)if(cues[i].startFrame<cues[i-1].endFrame)warnings.push(`字幕时间重叠：${cues[i-1].text.slice(0,12)} / ${cues[i].text.slice(0,12)}`);
 return {cues,warnings};
}
