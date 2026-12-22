import {readFile,access} from 'node:fs/promises';
import path from 'node:path';
import {compileTimeline,type TimelineSidecar} from '../../../../packages/timeline-engine/src/compile.ts';
import {motionComponents} from '../../../../packages/timeline-engine/src/render-plan.ts';
import {validateTimeline,normalizeTimeline} from '../../../../packages/timeline-engine/src/validate.ts';
import {totalFrames} from '../../../../packages/timeline-engine/src/timing.ts';
import {parseSubtitleCues} from '../../../../packages/media-utils/src/index.ts';
import type {Timeline,TimelineLayer} from '../../../../packages/shared/src/timeline.ts';
import type {Storyboard} from '../../../../packages/shared/src/types.ts';
import {safePreviewFile} from './collector.ts';

// Timeline-first rendering. A Skill may either emit its own Remotion project
// (native fallback) or a storyboard plus an optional timeline sidecar. This
// module turns the storyboard into the project timeline and reports problems
// as warnings: missing material or incomplete scenes are things the agent (and
// the user at review) can fix, so they never abort the whole job.

export interface TimelineProject {
  timeline:Timeline;
  warnings:string[];
  missingAssets:string[];
  placeholderScenes:string[];
  subtitles:Timeline['subtitles'];
}

/** Locate a Skill-provided sidecar. Only a `TimelineSidecar` (`version: 1`)
 *  is accepted; anything else is ignored with a warning. */
export async function readSidecar(cwd:string,relative='timeline.json'):Promise<{sidecar:TimelineSidecar|null;warnings:string[]}>{
 try{
  const safe=await safePreviewFile(cwd,relative);if(!safe)return {sidecar:null,warnings:[]};
  const raw=JSON.parse(await readFile(safe.file,'utf8'));
  if(Array.isArray(raw.scenes)&&raw.version===undefined){
   return {sidecar:null,warnings:['timeline.json 不是 version 1 的 sidecar（缺 version）；本次按分镜生成结构时间轴']};
  }
  if(raw.version!==1||!Array.isArray(raw.scenes))return {sidecar:null,warnings:['timeline.json 不是 version 1 的 sidecar，已忽略']};
  return {sidecar:raw as TimelineSidecar,warnings:[]};
 }catch(error:any){
  if(error.code==='ENOENT')return {sidecar:null,warnings:[]};
  return {sidecar:null,warnings:[`timeline.json 读取失败：${error.message}，本次按分镜生成结构时间轴`]};
 }
}

/** Build subtitles from a subtitle asset the analysis recognised. Parse
 *  problems become warnings; a subtitle file with no usable cues simply means
 *  no subtitles, not a failed render. */
export async function subtitleTrack({cwd,relative,fps}:{cwd:string;relative:string;fps:number}){
 const file=path.join(cwd,'public','assets',relative);
 try{await access(file)}catch{return {subtitles:null,warnings:[`字幕文件不在工作目录：${relative}`]}}
 const text=await readFile(file,'utf8');
 const {cues,skipped}=parseSubtitleCues(text,fps);
 const warnings=skipped?[`字幕有 ${skipped} 条无法解析，已跳过`]:[];
 if(!cues.length)return {subtitles:null,warnings:[...warnings,`字幕文件没有可用条目：${relative}`]};
 return {subtitles:{src:relative,cues} as Timeline['subtitles'],warnings};
}

const mediaSrc=(layer:TimelineLayer)=>layer.kind==='image'||layer.kind==='video'?layer.src:null;

/** Align the compiled timeline with the approved storyboard. A sidecar that
 *  disagrees on scene ids or durations is not fatal: the scene lengths come from
 *  the approval, and the timeline is rebuilt on those boundaries. */
function alignToStoryboard(timeline:Timeline,storyboard:Storyboard,warnings:string[]){
 const byId=new Map(timeline.scenes.map(scene=>[scene.id,scene]));
 const scenes=storyboard.scenes.map(approved=>{
  const built=byId.get(approved.id);
  if(!built){warnings.push(`时间轴缺少镜头 ${approved.id}，已按分镜生成占位`);return null}
  if(built.durationFrames!==approved.durationFrames){warnings.push(`镜头 ${approved.id} 时间轴时长 ${built.durationFrames} 帧与批准分镜 ${approved.durationFrames} 帧不一致，已按分镜时长重建`);return null}
  // Trim layers that would exceed the approved duration instead of failing.
  const layers=built.layers.filter(layer=>{
   const end=(layer.startFrame||0)+(layer.durationFrames??0);
   return end<=approved.durationFrames||layer.durationFrames===undefined;
  });
  if(layers.length!==built.layers.length)warnings.push(`镜头 ${approved.id} 有 ${built.layers.length-layers.length} 个图层超出批准时长，已裁剪`);
  return {...built,layers};
 });
 // Rebuild only the scenes that were missing/mismatched, from the storyboard.
 const rebuilt=scenes.map((scene,index)=>scene||{...compileTimeline({storyboard:{...storyboard,scenes:[storyboard.scenes[index]]}}).scenes[0],placeholder:true} as Timeline['scenes'][number]);
 return {...timeline,scenes:rebuilt};
}

/** Drop layers whose files are not in public/, drop unknown motion components,
 *  and report both. The render still proceeds with the remaining layers: one
 *  missing screenshot must not block the whole film. */
async function reconcileLayers(cwd:string,timeline:Timeline){
 const publicDir=path.join(cwd,'public');
 const missingAssets:string[]=[];
 const warnings:string[]=[];
 const exists=async(relative:string)=>{try{await access(path.join(publicDir,relative));return true}catch{return false}};
 const scenes:Timeline['scenes']=[];
 for(const scene of timeline.scenes){
  const layers:TimelineLayer[]=[];
  for(const layer of scene.layers){
   if(layer.kind==='motion'&&!(motionComponents as any)[layer.component]){
    warnings.push(`镜头 ${scene.id} 引用了未注册动效组件 ${layer.component}，已跳过该图层`);
    continue;
   }
   const src=mediaSrc(layer);
   if(src&&!(await exists(src))){missingAssets.push(src);warnings.push(`镜头 ${scene.id} 的素材不存在，已跳过该图层：${src}`);continue}
   layers.push(layer);
  }
  let background=scene.background;
  if(background?.src&&!(await exists(background.src))){missingAssets.push(background.src);warnings.push(`镜头 ${scene.id} 的背景素材不存在，已回退为纯色背景：${background.src}`);background={...background,kind:'color',src:undefined}}
  scenes.push({...scene,layers,background});
 }
 const audio:NonNullable<Timeline['audio']>=[];
 for(const track of timeline.audio||[]){
  if(await exists(track.src))audio.push(track);
  else{missingAssets.push(track.src);warnings.push(`音轨素材不存在，已跳过：${track.src}`)}
 }
 return {timeline:{...timeline,scenes,audio},warnings:[...new Set(warnings)],missingAssets:[...new Set(missingAssets)]};
}

/** A new component proposed by the agent is not part of the shared engine yet.
 *  It is reported for review and is never silently rendered from the project:
 *  the engine bundle stays one long-lived build, and a new component only
 *  becomes usable after it is tested and added to packages/motion-library. */
async function motionCandidateWarnings(cwd:string){
 try{
  const raw=JSON.parse(await readFile(path.join(cwd,'motion-candidates.json'),'utf8'));
  const list=Array.isArray(raw)?raw:raw?.components||[];
  return list.map((item:any)=>`候选新动效组件「${item?.id||item}」尚未加入公共动效库，本次不会渲染；请先在公共库里实现并测试（${item?.file||'未写文件'}）`);
 }catch{return []}
}

export async function buildTimelineProject({cwd,storyboard,assetManifest,timelineFile='timeline.json'}:{cwd:string;storyboard:Storyboard;assetManifest?:any;timelineFile?:string}):Promise<TimelineProject>{
 const warnings:string[]=[];
 // A fully authored portable timeline is already the work; don't flatten it
 // back into a storyboard-derived placeholder. Validate the actual data and
 // preserve every real layer and its timing.
 const safe=await safePreviewFile(cwd,timelineFile);
 if(safe){
  let raw:any=null;try{raw=JSON.parse(await readFile(safe.file,'utf8'))}catch{}
  if(raw?.schemaVersion===1&&raw.fps&&raw.width&&raw.height&&Array.isArray(raw.scenes)){
   const actual=normalizeTimeline(validateTimeline(raw));
   if(actual.fps!==storyboard.fps||actual.width!==storyboard.width||actual.height!==storyboard.height||actual.scenes.length!==storyboard.scenes.length||actual.scenes.some((scene,index)=>scene.id!==storyboard.scenes[index]?.id||scene.durationFrames!==storyboard.scenes[index]?.durationFrames))throw new Error('实际时间轴与审核分镜的画幅、帧率或时长不一致，需统一真实作品参数');
   const reconciled=await reconcileLayers(cwd,actual),timeline=normalizeTimeline(reconciled.timeline);
   const placeholderScenes=timeline.scenes.filter(scene=>scene.placeholder||!scene.layers?.length).map(scene=>scene.id);
   for(const scene of storyboard.scenes)scene.implementation={engine:'timeline'};
   return {timeline,warnings:reconciled.warnings,missingAssets:reconciled.missingAssets,placeholderScenes,subtitles:timeline.subtitles||null};
  }
 }
 const sidecarInfo=await readSidecar(cwd,timelineFile);
 warnings.push(...sidecarInfo.warnings);
 warnings.push(...await motionCandidateWarnings(cwd));
 const narrationAsset=storyboard.narrationAsset||null;
 let subtitles:Timeline['subtitles']=null;
 const subtitleAsset=assetManifest?.assets?.find?.((asset:any)=>asset.type==='subtitle');
 if(subtitleAsset){const built=await subtitleTrack({cwd,relative:subtitleAsset.relativePath,fps:storyboard.fps});subtitles=built.subtitles;warnings.push(...built.warnings)}
 let compiled=compileTimeline({storyboard,sidecar:sidecarInfo.sidecar,subtitles,narrationAsset,themes:(storyboard as any).theme});
 let valid:any;
 try{valid=validateTimeline(compiled)}
 catch(error:any){
  // A sidecar layer shape the shared engine does not accept must not abort
  // the film: fall back to the storyboard-derived timeline with a notice.
  warnings.push(`timeline.json 存在引擎无法接受的字段（${error.message}），本次按分镜生成时间轴`);
  compiled=compileTimeline({storyboard,sidecar:null,subtitles,narrationAsset,themes:(storyboard as any).theme});
  try{valid=validateTimeline(compiled)}
  catch(inner:any){warnings.push(`故事板生成的时间轴仍有无效字段（${inner.message}），已按最小结构渲染`);valid={...compiled,scenes:compiled.scenes.map(scene=>({...scene,layers:(scene.layers||[]).filter((layer:any)=>layer&&['text','image','video','callout','chart','code','motion'].includes(layer.kind))}))}}
 }
 const aligned=alignToStoryboard(normalizeTimeline(valid),storyboard,warnings);
 const reconciled=await reconcileLayers(cwd,aligned);
 const timeline=normalizeTimeline(reconciled.timeline);
 warnings.push(...reconciled.warnings);
 for(const scene of storyboard.scenes)scene.implementation={engine:'timeline'};
 const placeholderScenes=timeline.scenes.filter(scene=>scene.placeholder).map(scene=>scene.id);
 if(placeholderScenes.length)warnings.push(`以下镜头只有结构占位，尚无真实画面设计：${placeholderScenes.join('、')}`);
 return {timeline,warnings:[...new Set(warnings)],missingAssets:reconciled.missingAssets,placeholderScenes,subtitles};
}

// The workspace layout the shared engine expects (public/assets + the compiled
// timeline under .studio-render) is produced by the workflow, which already
// copies project material into public/assets before the agent runs.

export {totalFrames};
