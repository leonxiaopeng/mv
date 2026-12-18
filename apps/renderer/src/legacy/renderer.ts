import {access,readFile,writeFile,mkdir,cp} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {createRequire} from 'node:module';
import {run} from '../../../server/src/agents/process.ts';
import {assert,validateArtifact} from '../../../../packages/shared/src/contracts.ts';
import {runtimeModules,runtimeRequire} from './runtime.ts';
import {chromiumOptions} from '../chromium-options.ts';
/** Native projects have no node_modules of their own. The bundler resolves
 *  bare imports (react, remotion, other runtime packages) from the shared
 *  runtime via webpack resolve.modules, and the Player via esbuild nodePaths. */
const withRuntimeModules=(config:any)=>({
 ...config,
 resolve:{...config.resolve,modules:[runtimeModules,...(config.resolve?.modules||[]),'node_modules']},
});

export function compositionMismatchWarnings(composition:any,a:any,quality:string){
 const total=a.scenes.reduce((n:number,scene:any)=>n+scene.durationFrames,0);
 const first=a.scenes[0]?.durationFrames||total;
 const warnings:string[]=[];
 if(composition.fps!==a.fps)warnings.push(`Composition 帧率 ${composition.fps} 与标准分镜 ${a.fps} 不一致`);
 if(composition.width!==a.width||composition.height!==a.height)warnings.push(`Composition 画幅 ${composition.width}x${composition.height} 与标准分镜 ${a.width}x${a.height} 不一致`);
 const durationOk=quality==='pilot'?composition.durationInFrames>=first:composition.durationInFrames===total;
 if(!durationOk)warnings.push(`Composition 时长 ${composition.durationInFrames} 帧与标准分镜${quality==='pilot'?`首镜 ${first} 帧`:`完整 ${total} 帧`}不一致`);
 return warnings;
}
export function shouldUseFullDurationComposition(composition:any,requiredFrames:number){
 return Number.isFinite(requiredFrames)&&requiredFrames>0&&Number.isFinite(composition?.durationInFrames)&&composition.durationInFrames<requiredFrames;
}
export function fullDurationCompositionSource({componentImport,componentExport,compositionId,durationInFrames,fps,width,height}:{componentImport:string;componentExport:string;compositionId:string;durationInFrames:number;fps:number;width:number;height:number}){
 const exportName=componentExport||'default';
 if(exportName!=='default'&&!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(exportName))throw new Error('无法生成整片入口：组件导出名无效 '+exportName);
 const specifier=JSON.stringify(componentImport);
 const importLine=exportName==='default'?`import Target from ${specifier};`:`import { ${exportName} as Target } from ${specifier};`;
 return `import React from 'react';\nimport {registerRoot, Composition} from 'remotion';\n${importLine}\nconst RemotionRoot: React.FC = () => <Composition id=${JSON.stringify(compositionId)} component={Target} durationInFrames={${durationInFrames}} fps={${fps}} width={${width}} height={${height}} />;\nregisterRoot(RemotionRoot);\n`;
}
export async function browserPath(){const candidates=[process.env.CHROME_PATH,path.join(runtimeModules,'.remotion/chrome-headless-shell/158.0.8127.2-remotion-v3/mac-arm64/chrome-headless-shell-mac-arm64/chrome-headless-shell'),'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'];for(const p of candidates.filter(Boolean)){try{await access(p);return p}catch{}}throw new Error('未找到 Chromium，请设置 CHROME_PATH');}
export class RemotionRenderer {
 id='remotion';
 async styleFrames(video:string,firstSceneFrames:number,fps:number,outputDir:string){await mkdir(outputDir,{recursive:true});const files=[];for(const [index,point] of [0.15,0.5,0.85].entries()){const file=path.join(outputDir,`style-${index+1}.jpg`);await run('ffmpeg',['-y','-v','error','-ss',String(firstSceneFrames*point/fps),'-i',video,'-frames:v','1',file]);files.push(file)}return files}
 async check(){runtimeRequire('@remotion/bundler');runtimeRequire('@remotion/renderer');return {id:this.id,available:true,browser:await browserPath()}}
 async render(cwd,a,output,quality='preview',options:any={}){
 const workDir=cwd;const frameRange=Array.isArray(options?.frameRange)?options.frameRange:null;const buildDir=path.join(workDir,'.studio-render');await mkdir(buildDir,{recursive:true});const native=a.source;cwd=native?path.resolve(workDir,native.root):cwd;

 if((quality==='preview'||quality==='pilot')&&(native?.componentModule||(!a.previewPath&&!native))){await access(path.join(cwd,native?.componentModule||'src/video.tsx'));const {build}=runtimeRequire('esbuild');await writeFile(path.join(buildDir,'studio-player-manifest.json'),JSON.stringify(a));const template=await readFile(new URL('./player-entry.tsx',import.meta.url),'utf8');await writeFile(path.join(buildDir,'player-entry.tsx'),template.replace('{Video}',`{${native?.componentExport||'Video'} as Video}`).replace('__STUDIO_VIDEO__',path.join(cwd,native?.componentModule||'src/video.tsx')).replace('__STUDIO_MANIFEST__','./studio-player-manifest.json'));await mkdir(path.join(workDir,'player'),{recursive:true});await build({entryPoints:[path.join(buildDir,'player-entry.tsx')],bundle:true,outfile:path.join(workDir,'player/app.js'),nodePaths:[runtimeModules],jsx:'automatic',define:{'process.env.NODE_ENV':'"production"'}});await writeFile(path.join(workDir,'player/index.html'),'<!doctype html><style>body{margin:0;background:#10131a}</style><div id="root"></div><script>window.remotion_staticBase=location.pathname.slice(0,location.pathname.lastIndexOf(\"/\"))+\"/public\";</script><script src="app.js"></script>');}

 if(a.previewPath&&(quality==='preview'||quality==='pilot'||!native)&&!frameRange){const preview=path.resolve(workDir,a.previewPath);const warnings:string[]=[];if(quality==='final'){const info=JSON.parse(await run('ffprobe',['-v','error','-select_streams','v:0','-show_entries','stream=width,height','-of','json',preview]));if(info.streams[0]?.width!==a.width||info.streams[0]?.height!==a.height)warnings.push('只有低清预览，缺少高清源码或高清成片，导出分辨率低于标准分镜');}if(quality==='pilot')await run('ffmpeg',['-y','-v','error','-i',preview,'-t',String(a.scenes[0].durationFrames/a.fps),'-c:v','libx264','-crf','28','-c:a','aac',output]);else await cp(preview,output);const checked=await this.validateVideo(output,a,quality==='pilot'?a.scenes[0].durationFrames:undefined);return {warnings:[...warnings,...checked.warnings]}}
 if(a.previewPath&&frameRange&&!native){const preview=path.resolve(workDir,a.previewPath);const start=frameRange[0]/a.fps,length=(frameRange[1]-frameRange[0]+1)/a.fps;await run('ffmpeg',['-y','-v','error','-ss',String(start),'-t',String(length),'-i',preview,'-c:v','libx264','-crf','28','-pix_fmt','yuv420p',output]);const checked=await this.validateVideo(output,{...a,requireAudio:false},frameRange[1]-frameRange[0]+1);return {warnings:checked.warnings}}
 const {bundle}=runtimeRequire('@remotion/bundler');const {selectComposition,renderMedia}=runtimeRequire('@remotion/renderer');
 const browserExecutable=await browserPath();const chromium=chromiumOptions(workDir);
 const publicDir=path.join(cwd,'public');
 const bundleProject=(entryPoint:string)=>bundle({entryPoint,publicDir,webpackOverride:withRuntimeModules});
 const selectFor=(serveUrl:string)=>selectComposition({serveUrl,id:a.compositionId,browserExecutable,chromiumOptions:chromium});
 let serveUrl=await bundleProject(path.join(cwd,a.entry));
 let composition=await selectFor(serveUrl);
 // A Skill may hand over a pilot Composition whose duration only covers the
 // first shot, while the storyboard artifact already declares later shots.
 // For single-shot repair or full-film renders, bundle a tiny wrapper that
 // reuses the project's own component but declares the approved full duration.
 const totalFrames=a.scenes.reduce((n:number,s:any)=>n+s.durationFrames,0);
 const pilotRequested=Math.max(1,Math.min(a.scenes[0]?.durationFrames||totalFrames,totalFrames||1));
 const requiredFrames=frameRange?frameRange[1]+1:(quality==='pilot'?pilotRequested:totalFrames);
 if(shouldUseFullDurationComposition(composition,requiredFrames)&&native?.componentModule){
  const modulePath=path.resolve(cwd,native.componentModule);await access(modulePath);
  const wrapperFile=path.join(buildDir,'full-duration-entry.tsx');
  let relative=path.relative(buildDir,modulePath).replace(/\\/g,'/');
  if(!relative.startsWith('.'))relative='./'+relative;
  const durationInFrames=Math.max(totalFrames||requiredFrames,requiredFrames);
  await writeFile(wrapperFile,fullDurationCompositionSource({componentImport:relative,componentExport:native.componentExport||'Video',compositionId:a.compositionId,durationInFrames,fps:a.fps,width:a.width,height:a.height}));
  serveUrl=await bundleProject(wrapperFile);
  composition=await selectFor(serveUrl);
 }
 // Metadata drift is surfaced to the user at review; only a truly unrenderable
 // output (missing video stream, bundle failure) aborts the job.
 const compositionWarnings=compositionMismatchWarnings(composition,a,quality);
 const pilotFrames=Math.max(1,Math.min(a.scenes[0].durationFrames,composition.durationInFrames));
 const range:any=frameRange||(quality==='pilot'?[0,pilotFrames-1]:undefined);
 await renderMedia({composition,serveUrl,browserExecutable,chromiumOptions:chromium,codec:'h264',outputLocation:output,...(range?{frameRange:range as [number,number]}:{}),scale:quality==='final'?1:0.5,crf:quality==='final'?18:28,concurrency:1});const expectedFrames=range?range[1]-range[0]+1:(quality==='pilot'?pilotFrames:undefined);const checked=await this.validateVideo(output,{...a,requireAudio:range?false:a.requireAudio},expectedFrames);return {warnings:[...compositionWarnings,...checked.warnings]};
 }
 async validateVideo(file:string,a:any,expectedFrames?:number){const info=JSON.parse(await run('ffprobe',['-v','error','-show_entries','format=duration:stream=codec_type,width,height,r_frame_rate','-of','json',file]));const video=info.streams?.find(s=>s.codec_type==='video');assert(video,'预览没有视频流');const warnings:string[]=[];const [n,d]=video.r_frame_rate.split('/').map(Number);if(Math.abs(n/d-a.fps)>=.01)warnings.push(`预览帧率 ${n/d} 与标准分镜 ${a.fps} 不一致`);
  // Half-scale previews round to whole pixels, so compare with a one-pixel
  // tolerance instead of a ratio that a 134vs135 rounding can break.
  if(!(Math.abs(video.width/video.height-a.width/a.height)<.01||Math.abs(video.width*video.height-(a.width/2)*(a.height/2))<4*video.width))warnings.push(`预览画幅 ${video.width}x${video.height} 与标准分镜 ${a.width}x${a.height} 不一致`);
  const frames=expectedFrames??a.scenes.reduce((n,s)=>n+s.durationFrames,0);if(Math.abs(Number(info.format.duration)-frames/a.fps)>=.15)warnings.push(`预览时长与标准分镜不一致：实际 ${Number(info.format.duration).toFixed(2)}s，期望 ${(frames/a.fps).toFixed(2)}s`);
  if(a.requireAudio&&!info.streams.some(s=>s.codec_type==='audio'))warnings.push('口播素材已提供，但预览中缺少音轨');return {info,warnings}}

}
