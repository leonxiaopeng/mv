import {assert} from '../../shared/src/contracts.ts';
import type {Timeline,TimelineLayer,TimelineScene} from '../../shared/src/timeline.ts';
import type {Storyboard,VideoScene} from '../../shared/src/types.ts';

/** Optional per-scene timeline data a Skill may write next to its storyboard.
 *  `timeline.json` layers are authoritative when present; otherwise the
 *  compiler produces a structural scene from the storyboard's declared assets
 *  and marks it as a placeholder instead of inventing animation. */
export interface TimelineSidecar {
  version:1;
  theme?:Timeline['theme'];
  transition?:Timeline['transition'];
  scenes:{id:string;background?:TimelineScene['background'];layers?:TimelineLayer[];transitionIn?:TimelineScene['transitionIn']}[];
}

export interface CompileInput {
  storyboard:Storyboard;
  /** Parsed sidecar layers keyed by scene id, when the Skill wrote one. */
  sidecar?:TimelineSidecar|null;
  /** Subtitle cues already converted to frames (media-utils). */
  subtitles?:Timeline['subtitles']|null;
  /** Narration audio relative path inside public/ (optional). */
  narrationAsset?:string|null;
  themes?:{id?:string;tokens?:Record<string,unknown>};
}

/** Accept the few path spellings an agent may write and reduce them to a path
 *  relative to public/: `public/assets/x`, `assets/x`, `/assets/x`, `x`. */
export function normalizePublicSrc(src:string):string{
 let value=src.replace(/\\/g,'/').replace(/^\/+/,'');
 while(value.startsWith('public/'))value=value.slice('public/'.length);
 if(!value.startsWith('assets/'))value='assets/'+value;
 return value;
}

const kindFor=(path:string):'image'|'video'|null=>{
 if(/\.(png|jpe?g|webp|gif|svg|heic|bmp|tiff?)$/i.test(path))return 'image';
 if(/\.(mp4|mov|mkv|webm|m4v)$/i.test(path))return 'video';
 return null;
};

/** Convert one approved scene. A scene with sidecar layers is a real design;
 *  a scene without them becomes a labelled placeholder carrying only the
 *  assets the storyboard declared — no guessed text or motion. */
/** Clamp frames so a slightly-off sidecar cannot invalidate the whole render:
 *  layers that start outside the scene are dropped, long ones are trimmed. */
export function sanitizeLayers(layers:TimelineLayer[],durationFrames:number):TimelineLayer[]{
 return layers.flatMap(layer=>{
  const start=Math.max(0,Math.min(Math.round(layer.startFrame||0),durationFrames-1));
  const requested=layer.durationFrames===undefined?durationFrames-start:Math.round(layer.durationFrames);
  const duration=Math.max(1,Math.min(requested,durationFrames-start));
  return [{...layer,startFrame:start,durationFrames:duration}];
 });
}

export function compileScene(scene:VideoScene,sidecarScene?:TimelineSceneSource):TimelineScene{
 const base:TimelineScene={
  id:scene.id,
  narration:scene.narration,
  design:scene.design,
  durationFrames:scene.durationFrames,
  assets:scene.assets,
  layers:[],
 };
 if(sidecarScene?.layers?.length){
  base.layers=sanitizeLayers(sidecarScene.layers.map(layer=>{
   if(layer.kind==='image'||layer.kind==='video')return {...layer,src:normalizePublicSrc(layer.src)};
   return layer;
  }),scene.durationFrames);
  base.background=sidecarScene.background&&sidecarScene.background.src?{...sidecarScene.background,src:normalizePublicSrc(sidecarScene.background.src)}:sidecarScene.background;
  base.transitionIn=sidecarScene.transitionIn;
  return base;
 }
 // Placeholder: one image/video layer per declared asset, tiled across the
 // scene, plus a label. The `placeholder` flag is what the UI shows at review.
 const media=scene.assets.filter(asset=>kindFor(asset));
 let cursor=0;
 const layers:TimelineLayer[]=[];
 const perAsset=media.length?Math.floor(scene.durationFrames/media.length):0;
 for(const [index,asset] of media.entries()){
  const kind=kindFor(asset)!;
  const remaining=scene.durationFrames-cursor;
  const duration=index===media.length-1?remaining:Math.min(perAsset,remaining);
  if(duration<=0)break;
  layers.push({kind,src:normalizePublicSrc(asset),startFrame:cursor,durationFrames:duration,fit:'contain',muted:true,animation:{kind:'fade',durationFrames:Math.min(12,duration)}} as TimelineLayer);
  cursor+=duration;
 }
 base.layers=layers;
 base.placeholder=true;
 return base;
}

/** Build the full timeline. Refuses to silently invent visual design: if no
 *  sidecar exists the timeline is explicitly marked placeholders. */
export function compileTimeline({storyboard,sidecar,subtitles,narrationAsset,themes}:CompileInput):Timeline{
 assert(storyboard&&Array.isArray(storyboard.scenes)&&storyboard.scenes.length,'分镜缺少镜头，不能建立时间轴');
 const byId=new Map((sidecar?.scenes||[]).map(item=>[item.id,item]));
 const scenes=storyboard.scenes.map(scene=>compileScene(scene,byId.get(scene.id)));
 const timeline:Timeline={
  schemaVersion:1,
  fps:storyboard.fps,
  width:storyboard.width,
  height:storyboard.height,
  theme:sidecar?.theme||themes||{id:'studio'},
  transition:sidecar?.transition||{kind:'cut',frames:0},
  scenes,
  subtitles:subtitles||undefined,
  audio:narrationAsset?[{src:normalizePublicSrc(narrationAsset),volume:1}]:[],
 };
 return timeline;
}

/** Project path used by the agent-visible sidecar. */
export const TIMELINE_SIDECAR='timeline.json';

type TimelineSceneSource=TimelineSidecar['scenes'][number];
