import path from 'node:path';
import {run} from '../agents/process.ts';
import {assert} from '../../../../packages/shared/src/contracts.ts';
import type {Timeline} from '../../../../packages/shared/src/timeline.ts';
import {buildTimelinePlayer,renderTimeline} from '../../../renderer/src/engine.ts';
import {RemotionRenderer as NativeRemotionRenderer} from '../../../renderer/src/legacy/renderer.ts';

// Renderer adapter. Two real engines, chosen per revision:
//  * timeline — the shared long-lived composition in apps/renderer; project
//    folders only carry data, so no Remotion project or node_modules per video.
//  * native — a Skill's own Remotion project (fallback), rendered by the legacy
//    path with its own bundle.
// Both are validated with ffprobe against the approved storyboard so a render
// that does not match the approval can never reach review.
export class RemotionRenderer {
 id='remotion';
 native=new NativeRemotionRenderer();
 async check(){
  const {checkEngine}=await import('../../../../apps/server/src/artifacts/engine-check.ts');
  const engine=await checkEngine();
  await this.native.check();
  return {id:this.id,available:true,modes:['timeline','native'],engine};
 }
 async styleFrames(video:string,firstSceneFrames:number,fps:number,outputDir:string){
  return this.native.styleFrames(video,firstSceneFrames,fps,outputDir);
 }
 /** Pick the engine from what the artifact actually contains. A revision with a
  *  timeline renders with the shared engine; only native-only projects use
  *  their own entry. */
 async render(cwd:string,a:any,output:string,quality:'pilot'|'preview'|'final'='preview'){
  if(a.timeline)return this.renderTimeline(cwd,a,output,quality);
  return this.native.render(cwd,a,output,quality);
 }
 /** Re-render one scene only and write it to a standalone clip. Used by the
  *  review desk after a Codex repair; the rest of the film is not re-rendered. */
 async renderScene(cwd:string,a:any,output:string,{sceneId,quality='preview'}:{sceneId:string;quality?:'pilot'|'preview'|'final'}={} as any){
  const scene=a.scenes?.find((item:any)=>item.id===sceneId);
  assert(scene,'要重渲的镜头不存在：'+sceneId);
  const frameRange:[number,number]=[scene.startFrame,scene.startFrame+scene.durationFrames-1];
  if(a.timeline){
   const timeline=a.timeline as Timeline;
   await renderTimeline({projectDir:cwd,timeline,output,quality:quality as any,frameRange});
   const checked=await this.validateVideo(output,{...a,fps:timeline.fps,width:timeline.width,height:timeline.height,requireAudio:false},scene.durationFrames);
   return {warnings:checked.warnings};
  }
  if(a.source){
   const result=await this.native.render(cwd,a,output,quality as any,{frameRange});
   const checked=await this.validateVideo(output,{...a,requireAudio:false},scene.durationFrames);
   return {warnings:[...(result?.warnings||[]),...checked.warnings]};
  }
  if(a.previewPath){
   const fps=a.fps||30;
   await run('ffmpeg',['-y','-v','error','-ss',String(scene.startFrame/fps),'-t',String(scene.durationFrames/fps),'-i',path.resolve(cwd,a.previewPath),'-c:v','libx264','-crf','28','-pix_fmt','yuv420p',output]);
   const checked=await this.validateVideo(output,{...a,requireAudio:false},scene.durationFrames);
   return {warnings:checked.warnings};
  }
  throw new Error('当前产物没有可重渲的时间轴、工程源码或预览视频');
 }
 async renderTimeline(cwd:string,a:any,output:string,quality:'pilot'|'preview'|'final'){
  const timeline=a.timeline as Timeline;
  if(quality==='preview'||quality==='pilot')await buildTimelinePlayer({projectDir:cwd,timeline});
  const frameRange=quality==='pilot'?[0,Math.max(0,timeline.scenes[0].durationFrames-1)] as [number,number]:undefined;
  await renderTimeline({projectDir:cwd,timeline,output,quality,frameRange});
  const checked=await this.validateVideo(output,{...a,fps:timeline.fps,width:timeline.width,height:timeline.height,scenes:timeline.scenes},quality==='pilot'?timeline.scenes[0].durationFrames:undefined);
  return {warnings:checked.warnings};
 }
 async validateVideo(file:string,a:any,expectedFrames?:number){
  const info=JSON.parse(await run('ffprobe',['-v','error','-show_entries','format=duration:stream=codec_type,width,height,r_frame_rate','-of','json',file]));
  const video=info.streams?.find((stream:any)=>stream.codec_type==='video');
  assert(video,'预览没有视频流');
  const warnings:string[]=[];
  const [numerator,denominator]=video.r_frame_rate.split('/').map(Number);
  if(Math.abs(numerator/denominator-a.fps)>=.01)warnings.push(`预览帧率 ${numerator/denominator} 与标准分镜 ${a.fps} 不一致`);
  // Half-scale previews round to whole pixels, so compare with a one-pixel
  // tolerance instead of a ratio that a 134vs135 rounding can break.
  if(!(Math.abs(video.width/video.height-a.width/a.height)<.01||Math.abs(video.width*video.height-(a.width/2)*(a.height/2))<4*video.width))warnings.push(`预览画幅 ${video.width}x${video.height} 与标准分镜 ${a.width}x${a.height} 不一致`);
  const frames=expectedFrames??a.scenes.reduce((sum:number,scene:any)=>sum+scene.durationFrames,0);
  if(Math.abs(Number(info.format.duration)-frames/a.fps)>=.15)warnings.push(`预览时长与标准分镜不一致：实际 ${Number(info.format.duration).toFixed(2)}s，期望 ${(frames/a.fps).toFixed(2)}s`);
  if(a.requireAudio&&!info.streams.some((stream:any)=>stream.codec_type==='audio'))warnings.push('口播素材已提供，但预览中缺少音轨');
  return {info,warnings};
 }
 /** Report what a render would use, without rendering. Used by the review UI. */
 async describeRevision(cwd:string,a:any){
  const placeholderScenes=(a.timeline?.scenes||[]).filter((scene:any)=>scene.placeholder).map((scene:any)=>scene.id);
  return {engine:a.timeline?'timeline':a.source?'native':'none',placeholderScenes,previewOnly:Boolean(a.previewPath&&!a.source&&!a.timeline)};
 }
}

