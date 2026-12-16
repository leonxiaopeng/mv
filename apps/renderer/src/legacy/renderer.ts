import {access,readFile,writeFile,realpath,mkdir,cp,symlink} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {createRequire} from 'node:module';
import {run} from '../../../server/src/agents/process.ts';
import {assert,validateArtifact} from '../../../../packages/shared/src/contracts.ts';
import {runtimeModules,runtimeRequire} from './runtime.ts';
import {chromiumOptions} from '../chromium-options.ts';
/** Native projects resolve react/remotion from a node_modules next to their
 *  entry. Only the shared runtime is linked, once per work directory; nothing
 *  is installed or copied per video. Timeline projects never need this. */
async function ensureRuntimeModules(cwd:string){
 try{await access(path.join(cwd,'node_modules','remotion','package.json'));return}
 catch{}
 try{await symlink(runtimeModules,path.join(cwd,'node_modules'),'dir')}catch(e:any){
  if(e.code==='EEXIST'){
   // A linked parent workspace may already provide node_modules; do not
   // create an empty node_modules directory or overwrite package.json.
   try{await access(path.join(cwd,'node_modules','remotion','package.json'));return}catch{}
  }
  if(e.code!=='EEXIST'&&e.code!=='ENOENT')throw e
 }
}

export async function browserPath(){const candidates=[process.env.CHROME_PATH,path.join(runtimeModules,'.remotion/chrome-headless-shell/158.0.8127.2-remotion-v3/mac-arm64/chrome-headless-shell-mac-arm64/chrome-headless-shell'),'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'];for(const p of candidates.filter(Boolean)){try{await access(p);return p}catch{}}throw new Error('未找到 Chromium，请设置 CHROME_PATH');}
export class RemotionRenderer {
 id='remotion';
 async styleFrames(video:string,firstSceneFrames:number,fps:number,outputDir:string){await mkdir(outputDir,{recursive:true});const files=[];for(const [index,point] of [0.15,0.5,0.85].entries()){const file=path.join(outputDir,`style-${index+1}.jpg`);await run('ffmpeg',['-y','-v','error','-ss',String(firstSceneFrames*point/fps),'-i',video,'-frames:v','1',file]);files.push(file)}return files}
 async check(){runtimeRequire('@remotion/bundler');runtimeRequire('@remotion/renderer');return {id:this.id,available:true,browser:await browserPath()}}
 async render(cwd,a,output,quality='preview',options:any={}){
 const workDir=cwd;const frameRange=Array.isArray(options?.frameRange)?options.frameRange:null;const buildDir=path.join(workDir,'.studio-render');await mkdir(buildDir,{recursive:true});const native=a.source;cwd=native?path.resolve(workDir,native.root):cwd;

 if((quality==='preview'||quality==='pilot')&&(native?.componentModule||(!a.previewPath&&!native))){await access(path.join(cwd,native?.componentModule||'src/video.tsx'));const {build}=runtimeRequire('esbuild');await writeFile(path.join(buildDir,'studio-player-manifest.json'),JSON.stringify(a));const template=await readFile(new URL('./player-entry.tsx',import.meta.url),'utf8');await writeFile(path.join(buildDir,'player-entry.tsx'),template.replace('{Video}',`{${native?.componentExport||'Video'} as Video}`).replace('__STUDIO_VIDEO__',path.join(cwd,native?.componentModule||'src/video.tsx')).replace('__STUDIO_MANIFEST__','./studio-player-manifest.json'));await mkdir(path.join(workDir,'player'),{recursive:true});await build({entryPoints:[path.join(buildDir,'player-entry.tsx')],bundle:true,outfile:path.join(workDir,'player/app.js'),jsx:'automatic',define:{'process.env.NODE_ENV':'"production"'}});await writeFile(path.join(workDir,'player/index.html'),'<!doctype html><style>body{margin:0;background:#10131a}</style><div id="root"></div><script>window.remotion_staticBase=location.pathname.slice(0,location.pathname.lastIndexOf(\"/\"))+\"/public\";</script><script src="app.js"></script>');}

 if(a.previewPath&&(quality==='preview'||quality==='pilot'||!native)&&!frameRange){const preview=path.resolve(workDir,a.previewPath);if(quality==='final'){const info=JSON.parse(await run('ffprobe',['-v','error','-select_streams','v:0','-show_entries','stream=width,height','-of','json',preview]));assert(info.streams[0]?.width===a.width&&info.streams[0]?.height===a.height,'只有低清预览，缺少高清源码或高清成片，不能导出');}if(quality==='pilot')await run('ffmpeg',['-y','-v','error','-i',preview,'-t',String(a.scenes[0].durationFrames/a.fps),'-c:v','libx264','-crf','28','-c:a','aac',output]);else await cp(preview,output);await this.validateVideo(output,a,quality==='pilot'?a.scenes[0].durationFrames:undefined);return;}
 if(a.previewPath&&frameRange&&!native){const preview=path.resolve(workDir,a.previewPath);const start=frameRange[0]/a.fps,length=(frameRange[1]-frameRange[0]+1)/a.fps;await run('ffmpeg',['-y','-v','error','-ss',String(start),'-t',String(length),'-i',preview,'-c:v','libx264','-crf','28','-pix_fmt','yuv420p',output]);await this.validateVideo(output,{...a,requireAudio:false},frameRange[1]-frameRange[0]+1);return;}
 const {bundle}=runtimeRequire('@remotion/bundler');const {selectComposition,renderMedia}=runtimeRequire('@remotion/renderer');
 await ensureRuntimeModules(cwd);
 const serveUrl=await bundle({entryPoint:path.join(cwd,a.entry),publicDir:path.join(cwd,'public')});
 const browserExecutable=await browserPath();const chromium=chromiumOptions(workDir);const composition=await selectComposition({serveUrl,id:a.compositionId,browserExecutable,chromiumOptions:chromium});
 assert(composition.fps===a.fps&&composition.width===a.width&&composition.height===a.height&&composition.durationInFrames===a.scenes.reduce((n,s)=>n+s.durationFrames,0),'Composition 与标准分镜的画幅、帧率或时长不一致');
 const range:any=frameRange||(quality==='pilot'?[0,a.scenes[0].durationFrames-1]:undefined);
 await renderMedia({composition,serveUrl,browserExecutable,chromiumOptions:chromium,codec:'h264',outputLocation:output,...(range?{frameRange:range as [number,number]}:{}),scale:quality==='final'?1:0.5,crf:quality==='final'?18:28,concurrency:1});await this.validateVideo(output,{...a,requireAudio:range?false:a.requireAudio},range?range[1]-range[0]+1:(quality==='pilot'?a.scenes[0].durationFrames:undefined));
 }
 async validateVideo(file:string,a:any,expectedFrames?:number){const info=JSON.parse(await run('ffprobe',['-v','error','-show_entries','format=duration:stream=codec_type,width,height,r_frame_rate','-of','json',file]));const video=info.streams?.find(s=>s.codec_type==='video');assert(video,'预览没有视频流');const [n,d]=video.r_frame_rate.split('/').map(Number);assert(Math.abs(n/d-a.fps)<.01,'预览帧率与分镜不一致');// Half-scale previews round to whole pixels, so compare with a one-pixel
  // tolerance instead of a ratio that a 134vs135 rounding can break.
  assert(Math.abs(video.width/video.height-a.width/a.height)<.01||Math.abs(video.width*video.height-(a.width/2)*(a.height/2))<4*video.width,'预览画幅比例不一致');assert(Math.abs(Number(info.format.duration)-(expectedFrames??a.scenes.reduce((n,s)=>n+s.durationFrames,0))/a.fps)<.15,'预览时长与分镜不一致');if(a.requireAudio)assert(info.streams.some(s=>s.codec_type==='audio'),'口播素材已提供，但预览中缺少音轨');return info}

}
