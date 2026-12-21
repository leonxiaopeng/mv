import {renderHtml} from '../../../renderer/src/nmt.ts';
import path from 'node:path';
import {access,cp,mkdir,stat} from 'node:fs/promises';
import {renderStallMs,run} from '../agents/process.ts';
import {assert} from '../../../../packages/shared/src/contracts.ts';
import {runtimePath} from '../workflow/context.ts';
import {safeFile,fileHash} from './collector.ts';
import {compRenderKey,compRenderTimeoutMs,compRenderWorkers,isCompRenderInterruption,prepareCompFrames,renderProgressOf,pruneCompRenderCaches} from './comp-resume.ts';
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
 run:typeof run=run;
 constructor(options:{run?:typeof run}={}){if(options.run)this.run=options.run}
 async check(options?:{engine?:string;python?:string;script?:string}){
  if(options?.engine==='nmt'){
   await access((await import('../../../renderer/src/engine.ts')).browserPath());
   await this.run('ffmpeg',['-version'],{timeout:10000});
   return {id:this.id,available:true,modes:['nmt']};
  }
  if(options?.engine==='comp'){
   assert(options.python&&options.script,'缺少 Skill 原生渲染命令');
   await access(options.script);
   await this.run(options.python,['-c','import playwright, numpy, PIL'],{timeout:10000});
   await this.run('ffmpeg',['-version'],{timeout:10000});
   return {id:this.id,available:true,modes:['comp']};
  }
  const {checkEngine}=await import('../../../../apps/server/src/artifacts/engine-check.ts');
  const engine=await checkEngine();
  await this.native.check();
  return {id:this.id,available:true,modes:['timeline','native','comp'],engine};
 }
 async styleFrames(video:string,firstSceneFrames:number,fps:number,outputDir:string){
  return this.native.styleFrames(video,firstSceneFrames,fps,outputDir);
 }
 /** Pick the engine from what the artifact actually contains. A revision with a
  *  timeline renders with the shared engine; only native-only projects use
  *  their own entry. */
 async render(cwd:string,a:any,output:string,quality:'pilot'|'preview'|'final'='preview',options:any={}){
  if(a.renderEngine==='nmt'||a.nmt){
   try{
    const result=await renderHtml({cwd,artifact:a,output,quality,signal:options.signal,onLog:options.onLog,partial:Boolean(options.partial),forceSingleSample:Boolean(options.forceSingleSample),onlyScenes:options.onlyScenes});
    if(result.partial){
     // 局部预览：只校验能验证的通用属性，失败镜头由调用方列入问题清单。
     const checked=await this.validateVideo(output,{...a,scenes:a.scenes.filter((s:any)=>!result.failedScenes?.includes(s.id))},undefined).catch(()=>({warnings:[]}));
     return {...result,warnings:[...result.warnings,...checked.warnings]};
    }
    const checked=await this.validateVideo(output,a,quality==='pilot'?a.scenes[0].durationFrames:undefined);return {...result,warnings:[...result.warnings,...checked.warnings]};
   }
   catch(error:any){
    // 局部预览失败不回退到别的引擎；普通失败仍按原逻辑回退索引的 Remotion 工程。
    if(options.partial||options.signal?.aborted||!a.source||!options.manifest?.source)throw error;
    options.onLog?.('[NMT] 渲染失败，回退索引的 Remotion 工程：'+error.message+'\n');
    const result=await this.native.render(cwd,{...a,previewPath:null},output,quality);return {...result,warnings:[...(result?.warnings||[]),'NMT 渲染失败，已回退 Remotion：'+error.message]};
   }
  }
  if(quality!=='final'&&!a.timeline&&options.nativePreviewSince&&a.previewPath){
   const reused=await this.reuseSkillPreview(cwd,a,output,options,quality==='pilot'?a.scenes[0]?.durationFrames:undefined);
   if(reused)return reused;
  }
  if(a.renderEngine==='comp'||a.compPath)return this.renderComp(cwd,a,output,quality,options);
  if(a.timeline)return this.renderTimeline(cwd,a,output,quality);
  // A source-backed revision must render the current source after edits; a
  // previously indexed movie may still be present from an older review.
  return this.native.render(cwd,a.source?{...a,previewPath:null}:a,output,quality);
 }
 // A fresh, explicitly indexed native preview saves a second identical
 // render. Approval still binds the actual video and composition source
 // through the collected manifest, and final export still runs the renderer.
 async reuseSkillPreview(cwd:string,a:any,output:string,options:any,expectedFrames?:number){
  try{
   const preview=await safeFile(cwd,a.previewPath);
   const entry=options.manifest?.artifacts?.find((file:any)=>file.path===a.previewPath);
   if(!entry||await fileHash(preview)!==entry.sha256)return null;
   const previewTime=(await stat(preview)).mtimeMs;
   if(previewTime<options.nativePreviewSince)return null;
   const renderInputs=new Set<string>([a.compPath,a.compAudio].filter(Boolean));
   if(a.source?.entry)renderInputs.add(path.join(a.source.root||'.',a.source.entry));
   if(a.source?.componentModule)renderInputs.add(path.join(a.source.root||'.',a.source.componentModule));
   for(const file of options.manifest.artifacts){
    if(file.type==='source'||file.type==='audio'||/\.(html|css|png|jpe?g|webp|svg|woff2?|ttf|otf|mp4|webm|mov)$/i.test(file.path)){
     if(file.path!==a.previewPath)renderInputs.add(file.path);
    }
   }
   for(const relative of renderInputs)if((await stat(await safeFile(cwd,relative))).mtimeMs>previewTime)return null;
   const checked=await this.validateVideo(preview,{...a,requireAudio:Boolean(a.requireAudio||a.compAudio)},expectedFrames);
   if(checked.warnings.length)return null;
   await cp(preview,output);
   options.onLog?.('\n[原生预览] 复用 Skill 本轮生成并已核验的审核视频。\n');
   return {warnings:[]};
  }catch(error:any){
   options.onLog?.('\n[原生预览] '+error.message+'，继续使用 Skill 原生渲染命令。\n');
   return null;
  }
 }
 // A comp artifact is one HTML composition (window.__seek(t)) rendered by the
 // Skill's own Python/Playwright pipeline with its real shutter blur. The
 // platform only chooses draft vs 4K60 final, supplies the audio mix, runs it
 // inside the project workdir and validates the output against the storyboard.
 async renderComp(cwd:string,a:any,output:string,quality:'pilot'|'preview'|'final',options:any={}){
  assert(a.compRenderer?.script&&a.compRenderer?.python,'comp 产物缺少 Skill 渲染脚本信息');
  assert(typeof a.compPath==='string'&&a.compPath.trim(),'comp 产物缺少 comp 路径');
  const key=options.manifest?await compRenderKey(options.manifest,a,quality):null;
  const dir=key?runtimePath(cwd,path.join('comp-render',key)):path.join(cwd,'.studio-render');
  await mkdir(dir,{recursive:true});
  const tmp=path.join(dir,quality==='final'?'final-comp.mp4':'preview-comp.mp4');
  const args=[a.compRenderer.script,path.resolve(cwd,a.compPath),'--out',tmp,'--workers',String(compRenderWorkers(quality))];
  if(quality==='final')args.push('--final');
  if(a.compAudio)args.push('--sfx',path.resolve(cwd,a.compAudio));
  if(key){
   const count=await prepareCompFrames(dir,a.width*(quality==='final'?2:1),a.height*(quality==='final'?2:1),options.resumeFrames);
   if(count){args.push('--resume');options.onLog?.(`\n[渲染恢复] 已找到 ${count} 张完整帧，继续补齐剩余帧。\n`)}
  }
  try{
   await this.run(a.compRenderer.python,args,{cwd,timeout:compRenderTimeoutMs(),stall:renderStallMs(),progress:renderProgressOf,signal:options.signal,onLog:options.onLog||(()=>{}),processGroup:true});
  }catch(error:any){
   const message=String(error?.message||error);
   const err:any=new Error('comp 渲染失败：'+message+'；原生渲染现场保留于 '+path.relative(cwd,dir));
   // A stall, timeout or interrupted render left complete frames in `dir`; the
   // retry path resumes from them without invoking the model again.
   err.renderRetryable=isCompRenderInterruption(message);
   err.renderDir=dir;err.renderFrames=renderProgressOf(message);
   throw err;
  }
  await cp(tmp,output);
  // render.py --final uses fps 60 and scale 2 over the composition's authored size (1920x1080 → 4K).
  const override=quality==='final'?{fps:60,width:a.width*2,height:a.height*2}:{fps:a.fps,width:a.width,height:a.height};
  const checked=await this.validateVideo(output,a,undefined,override);
  if(key)await pruneCompRenderCaches(runtimePath(cwd,'')).catch(()=>{});
  return {warnings:checked.warnings};
 }
 /** Re-render one scene only and write it to a standalone clip. Used by the
  *  review desk after a Codex repair; the rest of the film is not re-rendered. */
 async renderScene(cwd:string,a:any,output:string,{sceneId,quality='preview',forceSingleSample}:{sceneId:string;quality?:'pilot'|'preview'|'final';forceSingleSample?:boolean}={} as any){
  if(a.renderEngine==='nmt'||a.nmt){const result=await renderHtml({cwd,artifact:a,output,quality,sceneId,forceSingleSample:Boolean(forceSingleSample)});const scene=a.scenes.find((s:any)=>s.id===sceneId);const checked=await this.validateVideo(output,{...a,requireAudio:false},scene.durationFrames);return {...result,warnings:[...result.warnings,...checked.warnings]}}
  assert(a.renderEngine!=='comp'&&!a.compPath,'一镜到底的 comp 成片不支持按镜头单独重渲');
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
 async validateVideo(file:string,a:any,expectedFrames?:number,override?:{fps?:number;width?:number;height?:number}){
  const info=JSON.parse(await run('ffprobe',['-v','error','-show_entries','format=duration:stream=codec_type,width,height,r_frame_rate','-of','json',file]));
  const video=info.streams?.find((stream:any)=>stream.codec_type==='video');
  assert(video,'预览没有视频流');
  const warnings:string[]=[];
  const [numerator,denominator]=video.r_frame_rate.split('/').map(Number);
  const expectFps=override?.fps??a.fps,expectWidth=override?.width??a.width,expectHeight=override?.height??a.height;
  if(Math.abs(numerator/denominator-expectFps)>=.01)warnings.push(`预览帧率 ${numerator/denominator} 与标准分镜 ${expectFps} 不一致`);
  // Half-scale previews round to whole pixels, so compare with a one-pixel
  // tolerance instead of a ratio that a 134vs135 rounding can break.
  if(!(Math.abs(video.width/video.height-expectWidth/expectHeight)<.01||Math.abs(video.width*video.height-(expectWidth/2)*(expectHeight/2))<4*video.width))warnings.push(`预览画幅 ${video.width}x${video.height} 与标准分镜 ${expectWidth}x${expectHeight} 不一致`);
  const frames=expectedFrames??a.scenes.reduce((sum:number,scene:any)=>sum+scene.durationFrames,0);
  if(Math.abs(Number(info.format.duration)-frames/a.fps)>=.15)warnings.push(`预览时长与标准分镜不一致：实际 ${Number(info.format.duration).toFixed(2)}s，期望 ${(frames/a.fps).toFixed(2)}s`);
  if(a.requireAudio&&!info.streams.some((stream:any)=>stream.codec_type==='audio'))warnings.push('口播素材已提供，但预览中缺少音轨');
  return {info,warnings};
 }
 /** Report what a render would use, without rendering. Used by the review UI. */
 async describeRevision(_cwd:string,a:any){
  const placeholderScenes=(a.timeline?.scenes||[]).filter((scene:any)=>scene.placeholder).map((scene:any)=>scene.id);
  return {engine:a.nmt?'nmt':a.timeline?'timeline':a.renderEngine==='comp'?'comp':a.source?'native':'none',placeholderScenes,previewOnly:Boolean(a.previewPath&&!a.source&&!a.timeline&&a.renderEngine!=='comp')};
 }
}

