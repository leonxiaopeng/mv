import path from 'node:path';
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import type {Timeline} from '../../../packages/shared/src/timeline.ts';
import {chromiumOptions} from './chromium-options.ts';

// One long-lived Remotion entry for every project. The bundle is built once and
// reused; per-project data arrives as inputProps. Project folders therefore
// only hold data (assets/, storyboard.json, timeline.json) — no React project
// per video, no per-video node_modules install.
const engineRoot=path.resolve(import.meta.dirname,'..');
const repoRoot=path.resolve(engineRoot,'../..');
export const engineEntry=path.join(engineRoot,'src','index.tsx');
export const engineCompositionId='Video';

const candidates=[
  process.env.REMOTION_RUNTIME_PATH,
  path.join(process.env.HOME||'', '.agents/skills/video-talkcraft/runtime/node_modules'),
  path.join(repoRoot,'node_modules'),
  path.join(process.env.HOME||'', '.codex/skills/video-talkcraft/runtime/node_modules'),
].filter(Boolean) as string[];
export const runtimeModules=candidates.find(directory=>fs.existsSync(path.join(directory,'remotion/package.json')))||candidates[0];
export const runtimeRequire=createRequire(path.join(runtimeModules,'../package.json'));

export function browserPath(){
 const paths=[process.env.CHROME_PATH,path.join(runtimeModules,'.remotion/chrome-headless-shell/158.0.8127.2-remotion-v3/mac-arm64/chrome-headless-shell-mac-arm64/chrome-headless-shell'),'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'];
 for(const candidate of paths.filter(Boolean))if(fs.existsSync(candidate))return candidate;
 throw new Error('未找到 Chromium，请设置 CHROME_PATH');
}

/** Stable fingerprint of the engine source: a cached bundle is reused only when
 *  the code that would be bundled is unchanged. */
export function engineFingerprint():string{
 const hash=createHash('sha256');
 const roots=[path.join(engineRoot,'src'),path.join(repoRoot,'packages/timeline-engine/src'),path.join(repoRoot,'packages/motion-library/src'),path.join(repoRoot,'packages/themes/src'),path.join(repoRoot,'packages/shared/src')];
 const walk=(dir:string)=>{
  if(!fs.existsSync(dir))return;
  for(const entry of fs.readdirSync(dir,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name))){
   const full=path.join(dir,entry.name);
   if(entry.isDirectory())walk(full);
   else if(/\.(tsx?|json)$/.test(entry.name)){hash.update(path.relative(engineRoot,full));hash.update(fs.readFileSync(full))}
  }
 };
 for(const root of roots)walk(root);
 return hash.digest('hex').slice(0,16);
}

export interface BundleResult {outDir:string;fingerprint:string;reused:boolean}

export function defaultCacheDir(){
 return path.join(process.env.STUDIO_CACHE_DIR||path.join(repoRoot,'cache'),'remotion-bundles');
}

export async function ensureBundle(cacheDir=defaultCacheDir(),{force=false}={}):Promise<BundleResult>{
 const fingerprint=engineFingerprint();
 const outDir=path.join(cacheDir,fingerprint);
 if(!force&&fs.existsSync(path.join(outDir,'index.html')))return {outDir,fingerprint,reused:true};
 const {bundle}=runtimeRequire('@remotion/bundler');
 await fs.promises.mkdir(cacheDir,{recursive:true});
 const staging=outDir+'.building-'+process.pid;
 await fs.promises.rm(staging,{recursive:true,force:true});
 await bundle({entryPoint:engineEntry,publicDir:null,outDir:staging});
 await fs.promises.rm(outDir,{recursive:true,force:true});
 await fs.promises.rename(staging,outDir);
 // Keep the last two engine versions (a running render may still be serving the
 // previous bundle); everything older is dead weight in cache/.
 const bundles=(await fs.promises.readdir(cacheDir,{withFileTypes:true}))
  .filter(entry=>entry.isDirectory()&&/^[0-9a-f]{16}$/.test(entry.name))
  .map(entry=>({name:entry.name,at:fs.statSync(path.join(cacheDir,entry.name)).mtimeMs}))
  .sort((a,b)=>b.at-a.at);
 for(const stale of bundles.slice(2))await fs.promises.rm(path.join(cacheDir,stale.name),{recursive:true,force:true});
 return {outDir,fingerprint,reused:false};
}

const mimeFor=(file:string)=>{
 const ext=path.extname(file).toLowerCase();
 return ({'.html':'text/html; charset=utf-8','.js':'application/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.json':'application/json','.map':'application/json','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp','.gif':'image/gif','.svg':'image/svg+xml','.woff2':'font/woff2','.woff':'font/woff','.ttf':'font/ttf','.mp4':'video/mp4','.webm':'video/webm','.mp3':'audio/mpeg','.wav':'audio/wav','.m4a':'audio/mp4','.aac':'audio/aac','.srt':'text/plain; charset=utf-8','.ico':'image/x-icon'}[ext]||'application/octet-stream');
};

/** Serve the bundle and one project's public folder from one origin without
 *  copying media into the bundle. Remotion resolves /public/* under the same
 *  origin, so staticFile('assets/...') reaches the project folder directly. */
export function serveBundle({bundleDir,publicDir}:{bundleDir:string;publicDir:string}){
 return new Promise<{url:string;close:()=>Promise<void>}>((resolve,reject)=>{
  const serve=(req:any,res:any)=>{
   try{
    const url=new URL(String(req.url||'/'),'http://127.0.0.1');
    let file:string;
    if(url.pathname.startsWith('/public/')){
     const relative=path.posix.normalize(decodeURIComponent(url.pathname.slice('/public/'.length)));
     file=path.resolve(publicDir,relative);
     if(!file.startsWith(path.resolve(publicDir)+path.sep))throw new Error('越界');
    }else{
     const relative=path.posix.normalize(decodeURIComponent(url.pathname==='/'?'/index.html':url.pathname));
     file=path.resolve(bundleDir,'.'+relative);
     if(!file.startsWith(path.resolve(bundleDir)+path.sep))throw new Error('越界');
    }
    if(!fs.existsSync(file)||fs.statSync(file).isDirectory()){res.writeHead(404,{'Content-Type':'text/plain'});res.end('Not found');return}
    res.writeHead(200,{'Content-Type':mimeFor(file),'Cache-Control':'no-store'});
    fs.createReadStream(file).pipe(res);
   }catch(e:any){res.writeHead(400,{'Content-Type':'text/plain'});res.end(e.message)}
  };
  import('node:http').then(({default:http})=>{
   const server=http.createServer(serve);
   server.on('error',reject);
   server.listen(0,'127.0.0.1',()=>{
    const address=server.address() as any;
    resolve({url:`http://127.0.0.1:${address.port}`,close:()=>new Promise(done=>server.close(()=>done()))});
   });
  }).catch(reject);
 });
}

export interface TimelineRenderInput {
  projectDir:string;
  timeline:Timeline;
  output:string;
  quality:'pilot'|'preview'|'final';
  frameRange?:[number,number];
  cacheDir?:string;
}

/** Render a timeline through the shared composition. Physical checks
 *  (fps/size/duration) run after the render in renderer.ts. */
export async function renderTimeline({projectDir,timeline,output,quality,frameRange,cacheDir}:TimelineRenderInput):Promise<BundleResult>{
 const publicDir=path.join(projectDir,'public');
 if(!fs.existsSync(publicDir))throw new Error('项目缺少 public 目录（素材必须放在 public/assets 下）');
 const bundle=await ensureBundle(cacheDir||defaultCacheDir());
 const server=await serveBundle({bundleDir:bundle.outDir,publicDir});
 try{
  const {selectComposition,renderMedia}=runtimeRequire('@remotion/renderer');
  const inputProps={timeline};
  const browserExecutable=browserPath();
  const chromium=chromiumOptions(projectDir);
  const composition=await selectComposition({serveUrl:server.url,id:engineCompositionId,inputProps,browserExecutable,chromiumOptions:chromium});
  const expectedFrames=timeline.scenes.reduce((n,scene)=>n+scene.durationFrames,0);
  if(composition.fps!==timeline.fps||composition.width!==timeline.width||composition.height!==timeline.height||composition.durationInFrames!==expectedFrames){
   throw new Error(`Composition 与时间轴的画幅、帧率或时长不一致（${composition.width}x${composition.height}@${composition.fps} ${composition.durationInFrames} 帧）`);
  }
  await fs.promises.mkdir(path.dirname(output),{recursive:true});
  await renderMedia({
   composition,serveUrl:server.url,inputProps,browserExecutable,chromiumOptions:chromium,codec:'h264',outputLocation:output,
   ...(frameRange?{frameRange}:{}),
   scale:quality==='final'?1:0.5,crf:quality==='final'?18:28,concurrency:1,
  });
  return bundle;
 }finally{await server.close()}
}

/** Interactive Player for timeline revisions: bundle the same composition into
 *  cwd/player so the existing /player/<project>/<job>/ route serves it, with
 *  staticBase pointing at the route's public folder. */
export async function buildTimelinePlayer({projectDir,timeline}:{projectDir:string;timeline:Timeline}){
 const playerDir=path.join(projectDir,'player');
 await fs.promises.mkdir(playerDir,{recursive:true});
 // The compiled timeline is kept beside the player build; timeline.json in the
 // project root belongs to the Skill (sidecar input), so it is never overwritten.
 const timelineFile=path.join(projectDir,'.studio-render','timeline.full.json');
 await fs.promises.mkdir(path.dirname(timelineFile),{recursive:true});
 await fs.promises.writeFile(timelineFile,JSON.stringify(timeline,null,2));
 const entry=path.join(projectDir,'.studio-render','player-entry.tsx');
 await fs.promises.writeFile(entry,`import React from 'react';
import {createRoot} from 'react-dom/client';
import {Player} from '@remotion/player';
import {TimelineVideo} from ${JSON.stringify(path.join(engineRoot,'src/TimelineVideo.tsx'))};
import timeline from ${JSON.stringify(timelineFile)};
const player:any=React.createRef();
window.addEventListener('message',(event)=>{if(event.source===parent&&event.data?.type==='seek')player.current?.seekTo(event.data.frame)});
const total=timeline.scenes.reduce((n:number,s:any)=>n+s.durationFrames,0);
createRoot(document.getElementById('root')!).render(<Player ref={player} component={TimelineVideo} inputProps={{timeline}} durationInFrames={total} fps={timeline.fps} compositionWidth={timeline.width} compositionHeight={timeline.height} controls style={{width:'100%',height:'100vh'}}/>);
`);
 const {build}=runtimeRequire('esbuild');
 await build({entryPoints:[entry],bundle:true,outfile:path.join(playerDir,'app.js'),nodePaths:[runtimeModules],jsx:'automatic',define:{'process.env.NODE_ENV':'"production"'}});
 await fs.promises.writeFile(path.join(playerDir,'index.html'),'<!doctype html><style>body{margin:0;background:#10131a}</style><div id="root"></div><script>window.remotion_staticBase=location.pathname.slice(0,location.pathname.lastIndexOf("/"))+"/public";</script><script src="app.js"></script>');
 return {playerDir,timelineFile};
}
