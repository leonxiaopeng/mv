import {assert} from '../../shared/src/contracts.ts';
import type {Timeline,TimelineScene,TimelineLayer,TimelineTheme} from '../../shared/src/timeline.ts';
import {TIMELINE_SCHEMA_VERSION} from '../../shared/src/timeline.ts';

const layerKinds=new Set(['text','image','video','callout','chart','code','motion']);
const transitionKinds=new Set(['cut','fade','wipe-left','slide-up']);
const animations=new Set(['none','fade','slide-up','slide-left','zoom-in','ken-burns','typewriter','count-up']);

export const isTimeline=(value:any):boolean=>Boolean(value&&value.schemaVersion===TIMELINE_SCHEMA_VERSION&&Array.isArray(value.scenes));

/** Project-relative path inside public/. Absolute paths, `..` and Windows
 *  separators are rejected so a timeline can never reach outside the project. */
export function assertTimelineAsset(value:any,label:string){
 assert(typeof value==='string'&&value.trim(),`${label} 缺少路径`);
 assert(!value.startsWith('/')&&!value.includes('\\')&&!value.split('/').includes('..'),`${label} 必须是 public 下的相对路径：${value}`);
}

function assertFrame(value:any,label:string){
 assert(Number.isInteger(value)&&value>=0,`${label} 必须是非负整数帧`);
}

export function validateLayer(layer:TimelineLayer,scene:TimelineScene,index:number){
 const label=`镜头 ${scene.id} 图层 ${index+1}${layer.id?'（'+layer.id+'）':''}`;
 assert(layer&&layerKinds.has(layer.kind),`${label} 类型无效`);
 if(layer.startFrame!==undefined)assertFrame(layer.startFrame,`${label} startFrame`);
 if(layer.durationFrames!==undefined){
  assert(Number.isInteger(layer.durationFrames)&&layer.durationFrames>0,`${label} durationFrames 必须是正整数`);
  const start=layer.startFrame||0;
  assert(start+layer.durationFrames<=scene.durationFrames,`${label} 超出镜头时长`);
 }
 if(layer.opacity!==undefined)assert(typeof layer.opacity==='number'&&layer.opacity>=0&&layer.opacity<=1,`${label} opacity 无效`);
 if(layer.animation){
  assert(animations.has(layer.animation.kind),`${label} 动画类型无效：${layer.animation.kind}`);
  if(layer.animation.delayFrames!==undefined)assertFrame(layer.animation.delayFrames,`${label} 动画 delayFrames`);
  if(layer.animation.durationFrames!==undefined)assert(Number.isInteger(layer.animation.durationFrames)&&layer.animation.durationFrames>0,`${label} 动画 durationFrames 必须是正整数`);
 }
 switch(layer.kind){
  case 'text':assert(typeof layer.text==='string'&&layer.text.trim(),`${label} 缺少文字`);break;
  case 'image':assertTimelineAsset(layer.src,label+' src');break;
  case 'video':assertTimelineAsset(layer.src,label+' src');break;
  case 'callout':assert(typeof layer.text==='string'&&layer.text.trim(),`${label} 缺少说明文字`);break;
  case 'chart':
   assert(layer.variant==='bar'||layer.variant==='progress',`${label} 图表类型无效`);
   assert(Array.isArray(layer.data)&&layer.data.length>0,`${label} 缺少图表数据`);
   for(const datum of layer.data)assert(typeof datum.label==='string'&&Number.isFinite(datum.value),`${label} 图表数据格式无效`);
   break;
  case 'code':assert(typeof layer.code==='string'&&layer.code.length>0,`${label} 缺少代码内容`);break;
  case 'motion':assert(typeof layer.component==='string'&&layer.component.trim(),`${label} 缺少动效组件名`);break;
 }
}

export function validateTimeline(input:any):Timeline{
 assert(input&&input.schemaVersion===TIMELINE_SCHEMA_VERSION,`timeline schemaVersion 必须为 ${TIMELINE_SCHEMA_VERSION}`);
 assert(Number.isInteger(input.fps)&&input.fps>0&&input.fps<=60,'timeline fps 无效');
 assert(Number.isInteger(input.width)&&input.width>0&&input.width<=3840&&Number.isInteger(input.height)&&input.height>0&&input.height<=3840,'timeline 画幅无效');
 assert(Array.isArray(input.scenes)&&input.scenes.length>0,'timeline 缺少镜头');
 assert(input.scenes.length<=200,'timeline 镜头过多');
 const ids=new Set<string>();
 let total=0;
 for(const scene of input.scenes){
  assert(typeof scene.id==='string'&&scene.id&&!ids.has(scene.id),'timeline 镜头 ID 缺失或重复');ids.add(scene.id);
  assert(Number.isInteger(scene.durationFrames)&&scene.durationFrames>0,`镜头 ${scene.id} 时长必须是正整数帧`);
  total+=scene.durationFrames;
  assert(Array.isArray(scene.layers),`镜头 ${scene.id} 缺少 layers`);
  const layerIds=new Set<string>();
  for(const [index,layer] of scene.layers.entries()){
   if(layer?.id){assert(!layerIds.has(layer.id),`镜头 ${scene.id} 图层 ID 重复：${layer.id}`);layerIds.add(layer.id)}
   validateLayer(layer,scene,index);
  }
  if(scene.background?.kind==='image'||scene.background?.kind==='video')assertTimelineAsset(scene.background.src,`镜头 ${scene.id} 背景`);
  if(scene.transitionIn){
   assert(transitionKinds.has(scene.transitionIn.kind),`镜头 ${scene.id} 转场类型无效`);
   if(scene.transitionIn.frames!==undefined)assert(Number.isInteger(scene.transitionIn.frames)&&scene.transitionIn.frames>=0&&scene.transitionIn.frames<=scene.durationFrames,`镜头 ${scene.id} 转场帧数无效`);
  }
  if(scene.assets!==undefined){assert(Array.isArray(scene.assets),`镜头 ${scene.id} assets 必须是数组`);for(const asset of scene.assets)assertTimelineAsset(asset,`镜头 ${scene.id} 素材`)}
 }
 assert(total<=input.fps*600,'V1 单片最长十分钟');
 for(const track of input.audio||[]){
  assertTimelineAsset(track.src,'音轨 src');
  if(track.startFrame!==undefined)assertFrame(track.startFrame,'音轨 startFrame');
  if(track.endFrame!==undefined)assert(Number.isInteger(track.endFrame)&&track.endFrame>0,'音轨 endFrame 无效');
  if(track.volume!==undefined)assert(typeof track.volume==='number'&&track.volume>=0&&track.volume<=4,'音轨 volume 无效');
 }
 for(const cue of input.subtitles?.cues||[]){
  assertFrame(cue.startFrame,'字幕 startFrame');
  assert(Number.isInteger(cue.endFrame)&&cue.endFrame>cue.startFrame,`字幕时间无效：${cue.text}`);
  assert(typeof cue.text==='string'&&cue.text.trim(),'字幕内容不能为空');
 }
 if(input.transition){assert(transitionKinds.has(input.transition.kind),'默认转场类型无效');assert(Number.isInteger(input.transition.frames)&&input.transition.frames>=0,'默认转场帧数无效')}
 return input as Timeline;
}

/** Fill defaults without guessing creative content. Unknown fields are kept so
 *  editors can round-trip a timeline without losing extensions. */
export function normalizeTimeline(input:any):Timeline{
 validateTimeline(input);
 const theme:TimelineTheme={id:'studio',...(input.theme||{})};
 return {
  ...input,
  fps:input.fps,
  width:input.width,
  height:input.height,
  theme,
  transition:input.transition||{kind:'cut',frames:0},
  scenes:input.scenes.map((scene:any)=>({
   ...scene,
   layers:(scene.layers||[]).map((layer:any)=>({...layer,startFrame:layer.startFrame||0,animation:layer.animation||{kind:'none'}})),
  })),
  audio:input.audio||[],
 };
}
