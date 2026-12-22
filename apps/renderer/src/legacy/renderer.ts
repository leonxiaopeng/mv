import {access,readFile,writeFile,mkdir,cp,realpath,rm,stat,mkdtemp} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {run,renderStallMs} from '../../../server/src/agents/process.ts';
import {sandboxProfile} from '../../../server/src/agents/sandbox.ts';
import {fileURLToPath} from 'node:url';
import {assert} from '../../../../packages/shared/src/contracts.ts';
import {runtimeModules,runtimeRequire} from './runtime.ts';
import {repoNodeModules,repoRoot} from '../../../server/src/runtime/paths.ts';
import {previewPath,safePreviewFile,IndexedArtifactAdapter,fileHash} from '../../../server/src/artifacts/collector.ts';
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
/** The existing native Player build, separated from MP4 rendering so a
 * frozen source snapshot can be viewed without encoding any frames. */
export async function buildNativePlayer({projectDir,artifact:a,playerDir=path.join(projectDir,'player'),publicBase='./public'}:{projectDir:string;artifact:any;playerDir?:string;publicBase?:string}){
 const native=a.source;const cwd=native?path.resolve(projectDir,native.root||'.'):projectDir;
 const component=path.resolve(cwd,native?.componentModule||'src/video.tsx');
 assert(component.startsWith(path.resolve(projectDir)+path.sep),'播放器组件入口越界');
 const componentExport=native?.componentExport||'Video';
 assert(componentExport==='default'||/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(componentExport),'播放器组件导出名无效');
 const duration=a.scenes?.reduce((n:number,scene:any)=>n+Number(scene.durationFrames||0),0);
 assert(Number.isInteger(duration)&&duration>0&&Number.isFinite(a.fps)&&a.fps>0&&Number.isFinite(a.width)&&a.width>0&&Number.isFinite(a.height)&&a.height>0,'播放器缺少真实时长、帧率或画幅');
 await access(component);
 const buildDir=path.join(projectDir,'.studio-render');await mkdir(buildDir,{recursive:true});await mkdir(playerDir,{recursive:true});
 const {build}=runtimeRequire('esbuild');
 await writeFile(path.join(buildDir,'studio-player-manifest.json'),JSON.stringify(a));
 const template=await readFile(new URL('./player-entry.tsx',import.meta.url),'utf8');
 const imported=componentExport==='default'?'Video':'{'+componentExport+' as Video}';
 await writeFile(path.join(buildDir,'player-entry.tsx'),template.replace('{Video}',imported).replace('__STUDIO_VIDEO__',await realpath(component)).replace('__STUDIO_MANIFEST__','./studio-player-manifest.json'));
 const projectRoot=await realpath(projectDir),buildRoot=await realpath(buildDir);
 const runtimeRoots=await Promise.all([runtimeModules,repoNodeModules].map(dir=>realpath(dir).catch(()=>null)));
 const inside=(root:string,file:string)=>file.startsWith(root+path.sep);
 const generated=new Set([path.join(buildRoot,'player-entry.tsx'),path.join(buildRoot,'studio-player-manifest.json')]);
 const trustedRuntime=(file:string)=>runtimeRoots.some(root=>root&&inside(root,file));
 const allowedPath=(file:string)=>generated.has(file)||trustedRuntime(file)||inside(projectRoot,file)&&Boolean(previewPath(path.relative(projectRoot,file)));
 // Install a resolution + load guard before bundling untrusted TS/JS. Path
 // traversal and absolute imports must not let esbuild read arbitrary host
 // files into a browser bundle. The canonical load check also catches links
 // whose targets escape the frozen source or trusted installed modules.
 const sandboxPlugin={name:'studio-player-input-boundary',setup(builder:any){
  builder.onResolve({filter:/.*/},(args:any)=>{
   if(args.kind==='entry-point')return;
   if(path.isAbsolute(args.path)||args.path.startsWith('./')||args.path.startsWith('../')){
    const target=path.resolve(args.resolveDir||projectRoot,args.path);
    if(!allowedPath(target))return {errors:[{text:'播放器依赖超出允许工程和共享运行库：'+path.basename(args.path)}]};
   }
  });
  builder.onLoad({filter:/.*/,namespace:'file'},async(args:any)=>{
   const file=await realpath(args.path).catch(()=>null);
   if(!file||!allowedPath(file)||!generated.has(file)&&!trustedRuntime(file)&&!await safePreviewFile(projectRoot,path.relative(projectRoot,file)))return {errors:[{text:'播放器依赖不存在或超出允许工程和共享运行库：'+path.basename(args.path)}]};
  });
 }};
 await build({absWorkingDir:projectRoot,entryPoints:[path.join(buildDir,'player-entry.tsx')],bundle:true,outfile:path.join(playerDir,'app.js'),nodePaths:[runtimeModules],tsconfigRaw:{compilerOptions:{}},jsx:'automatic',plugins:[sandboxPlugin],define:{'process.env.NODE_ENV':'"production"'}});
 await writeFile(path.join(playerDir,'index.html'),`<!doctype html><style>body{margin:0;background:#10131a}</style><div id="root"></div><script>window.remotion_staticBase=new URL(${JSON.stringify(publicBase)},location.href).pathname;</script><script src="app.js"></script>`);
 return {playerDir,durationFrames:duration};
}
// The existing task Seatbelt profile supplies the controller network block
// and process write boundary. Native bundling executes authored build inputs;
// additionally deny all file reads except frozen inputs, platform modules and
// the macOS loader/browser/tool runtime. The worker cannot see the original
// project, credentials, control database or any other user's workspace.
async function nativeRenderProfile(root:string,chrome:string){
 const canonical=async(value:string)=>realpath(value).catch(()=>path.resolve(value));
 const dirs=['/System','/usr','/bin','/sbin','/dev','/private/etc/ssl','/private/var/db/dyld','/private/var/db/timezone','/private/var/run','/Library/Fonts','/Library/Apple','/opt/homebrew/bin','/opt/homebrew/lib','/opt/homebrew/Cellar','/opt/homebrew/opt','/opt/homebrew/Frameworks','/opt/homebrew/etc/openssl@3',root,runtimeModules,repoNodeModules,path.join(repoRoot,'apps/renderer/src'),path.join(repoRoot,'apps/server/src'),path.join(repoRoot,'packages/shared/src'),path.dirname(chrome)];
 // Chrome.app's framework lives beside Contents/MacOS, not inside it.
 const app=chrome.match(/^(.+?\.app)\//)?.[1];if(app)dirs.push(app);
 const subpaths=[...new Set((await Promise.all(dirs.flatMap(value=>[Promise.resolve(value),canonical(value)]))))];
 const literals=['/','/private/etc/hosts','/private/etc/services','/private/etc/protocols','/private/etc/resolv.conf','/private/etc/localtime',path.join(repoRoot,'package.json'),path.join(repoRoot,'apps/renderer/package.json'),path.join(repoRoot,'apps/server/package.json'),path.join(repoRoot,'packages/shared/package.json'),path.join(runtimeModules,'../package.json'),process.execPath];
 const readable=[...subpaths.map(value=>'(subpath '+JSON.stringify(value)+')'),...literals.map(value=>'(literal '+JSON.stringify(value)+')')].join(' ');
 const writable=[root,await canonical(root)].map(value=>'(subpath '+JSON.stringify(value)+')').join(' ');
 const port=Number(process.env.PORT||5173);
 return sandboxProfile({cwd:root})+'(deny file-read-data)(allow file-read-data '+readable+')'+
  '(deny file-write*)(allow file-write* '+writable+' (literal "/dev/null") (literal "/dev/tty"))'+
  '(deny network-outbound)(allow network-outbound (remote ip "localhost:*"))'+
  (Number.isInteger(port)&&port>0?'(deny network-outbound (remote ip "localhost:'+port+'"))':'');
}
async function freezeNativeInputs(cwd:string,a:any,root:string,manifest:any){
 const entries=manifest?.artifacts||await new IndexedArtifactAdapter().discover(cwd),files=new Map<string,string|null>(entries.filter((item:any)=>previewPath(item.path)).map((item:any)=>[item.path,item.sha256||null]));
 const base=a.source?.root||'.';
 for(const item of [a.source?.entry||a.entry,a.source?.componentModule].filter(Boolean)){
  const file=path.posix.join(base,item);assert(previewPath(file),'原生渲染入口越界');if(!files.has(file))files.set(file,null);
 }
 for(const [relative,sha] of files){
  const safe=await safePreviewFile(cwd,relative);assert(safe,'原生渲染输入缺失或越界：'+relative);
  const target=path.join(root,relative);await mkdir(path.dirname(target),{recursive:true});await cp(safe.file,target);
  if(sha)assert(await fileHash(target)===sha,'原生渲染输入与当前版本不一致：'+relative);
 }
 if(base!=='.'&&await stat(path.join(root,'public/assets')).then(x=>x.isDirectory()).catch(()=>false)){
  const mirror=path.join(root,base,'public/assets');
  if(!await stat(mirror).then(x=>x.isDirectory()).catch(()=>false)){await mkdir(path.dirname(mirror),{recursive:true});await cp(path.join(root,'public/assets'),mirror,{recursive:true})}
 }
}
const WORKER_RESULT='[studio-native-render-result]';
export class RemotionRenderer {
 id='remotion';
 async check(){runtimeRequire('@remotion/bundler');runtimeRequire('@remotion/renderer');return {id:this.id,available:true,browser:await browserPath()}}
 async render(cwd,a,output,quality='preview',options:any={}){
  const signal:AbortSignal|undefined=options.signal;
  if(signal?.aborted)throw new Error('用户取消');
  // Media reuse is handled by the artifact adapter. No authored bundle needs
  // to run for a standalone movie. Source rendering never runs in-controller.
  if(a.previewPath&&!a.source)return this.renderWithinTask(cwd,a,output,quality,options);
  if(process.platform!=='darwin')throw new Error('当前系统没有已验证的原生 Remotion 任务沙箱；拒绝运行未经隔离的作品工程');
  await access('/usr/bin/sandbox-exec');
  const chrome=await browserPath(),scratch=await mkdtemp(path.join(os.tmpdir(),'mv-native-render-'));
  const root=path.join(scratch,'source'),home=path.join(scratch,'home'),tmp=path.join(scratch,'tmp'),movie=path.join(scratch,'output.mp4');
  await mkdir(root,{recursive:true});await mkdir(home,{recursive:true});await mkdir(tmp,{recursive:true});
  try{
   await freezeNativeInputs(cwd,a,root,options.manifest);
   if(signal?.aborted)throw new Error('用户取消');
   const profile=await nativeRenderProfile(scratch,chrome);
   const sanitized=Object.fromEntries(Object.keys(process.env).map(key=>[key,undefined])) as Record<string,string|undefined>;
   Object.assign(sanitized,{PATH:process.env.PATH,LANG:process.env.LANG||'en_US.UTF-8',HOME:home,TMPDIR:tmp,TMP:tmp,TEMP:tmp,XDG_CACHE_HOME:path.join(home,'.cache'),CHROME_PATH:chrome,REMOTION_RUNTIME_PATH:runtimeModules,NODE_PATH:runtimeModules});
   let result:any;
   await run('/usr/bin/sandbox-exec',['-p',profile,process.execPath,fileURLToPath(import.meta.url),'--studio-native-worker'],{
    cwd:root,env:sanitized,processGroup:true,signal,stall:renderStallMs(),onLog:options.onLog,
    input:JSON.stringify({cwd:root,artifact:a,output:movie,quality,frameRange:options.frameRange}),
    onLine:line=>{if(line.startsWith(WORKER_RESULT)){try{const parsed=JSON.parse(line.slice(WORKER_RESULT.length));if(Array.isArray(parsed?.warnings)&&parsed.warnings.every(value=>typeof value==='string'))result=parsed}catch{}}}
   });
   assert(result&&await stat(movie).then(x=>x.isFile()).catch(()=>false),'原生渲染进程未提交有效媒体');
   if(signal?.aborted)throw new Error('用户取消');
   await mkdir(path.dirname(output),{recursive:true});await cp(movie,output);return result;
  }finally{await rm(scratch,{recursive:true,force:true}).catch(()=>{})}
 }
 async renderWithinTask(cwd,a,output,quality='preview',options:any={}){
 const signal:AbortSignal|undefined=options.signal;if(signal?.aborted)throw new Error('用户取消');
 const workDir=cwd;const frameRange=Array.isArray(options?.frameRange)?options.frameRange:null;const buildDir=path.join(workDir,'.studio-render');await mkdir(buildDir,{recursive:true});const native=a.source;cwd=native?path.resolve(workDir,native.root):cwd;


 if(a.previewPath&&(quality==='preview'||quality==='pilot'||!native)&&!frameRange){const preview=path.resolve(workDir,a.previewPath);const warnings:string[]=[];if(quality==='final'){const info=JSON.parse(await run('ffprobe',['-v','error','-select_streams','v:0','-show_entries','stream=width,height','-of','json',preview]));if(info.streams[0]?.width!==a.width||info.streams[0]?.height!==a.height)warnings.push('只有低清预览，缺少高清源码或高清成片，导出分辨率低于标准分镜');}if(quality==='pilot')await run('ffmpeg',['-y','-v','error','-i',preview,'-t',String(a.scenes[0].durationFrames/a.fps),'-c:v','libx264','-crf','28','-c:a','aac',output],{signal});else await cp(preview,output);const checked=await this.validateVideo(output,a,quality==='pilot'?a.scenes[0].durationFrames:undefined);return {warnings:[...warnings,...checked.warnings]}}
 if(a.previewPath&&frameRange&&!native){const preview=path.resolve(workDir,a.previewPath);const start=frameRange[0]/a.fps,length=(frameRange[1]-frameRange[0]+1)/a.fps;await run('ffmpeg',['-y','-v','error','-ss',String(start),'-t',String(length),'-i',preview,'-c:v','libx264','-crf','28','-pix_fmt','yuv420p',output],{signal});const checked=await this.validateVideo(output,{...a,requireAudio:false},frameRange[1]-frameRange[0]+1);return {warnings:checked.warnings}}
 const {bundle}=runtimeRequire('@remotion/bundler');const {selectComposition,renderMedia,makeCancelSignal}=runtimeRequire('@remotion/renderer');
 const {cancelSignal,cancel}=makeCancelSignal();const abort=()=>cancel();signal?.addEventListener('abort',abort,{once:true});
 try{
 const browserExecutable=await browserPath();const chromium=chromiumOptions(workDir);
 const publicDir=path.join(cwd,'public');
 const bundleProject=(entryPoint:string)=>bundle({entryPoint,publicDir,webpackOverride:withRuntimeModules});
 const selectFor=(serveUrl:string)=>selectComposition({serveUrl,id:a.compositionId,browserExecutable,chromiumOptions:chromium,cancelSignal});
 console.log('[原生渲染] 正在构建已冻结的工程');
 let serveUrl=await bundleProject(path.join(cwd,a.entry));
 if(signal?.aborted)throw new Error('用户取消');
 let composition=await selectFor(serveUrl);
 console.log('[原生渲染] 已找到实际 composition '+composition.id);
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
 let lastProgress=-1;
 await renderMedia({onProgress:({progress}:any)=>{const percent=Math.floor(progress*100/5)*5;if(percent>lastProgress){lastProgress=percent;console.log('[原生渲染] '+percent+'%')}},composition,serveUrl,browserExecutable,chromiumOptions:chromium,codec:'h264',outputLocation:output,...(range?{frameRange:range as [number,number]}:{}),scale:quality==='final'?1:0.5,crf:quality==='final'?18:28,concurrency:Math.max(1,Math.min(4,(os.availableParallelism?.()||os.cpus().length)-2)),cancelSignal});const expectedFrames=range?range[1]-range[0]+1:(quality==='pilot'?pilotFrames:undefined);const checked=await this.validateVideo(output,{...a,requireAudio:range?false:a.requireAudio},expectedFrames);return {warnings:[...compositionWarnings,...checked.warnings]};
 }finally{signal?.removeEventListener('abort',abort)}
 }
 async validateVideo(file:string,a:any,expectedFrames?:number){const info=JSON.parse(await run('ffprobe',['-v','error','-show_entries','format=duration:stream=codec_type,width,height,r_frame_rate','-of','json',file]));const video=info.streams?.find(s=>s.codec_type==='video');assert(video,'预览没有视频流');const warnings:string[]=[];const [n,d]=video.r_frame_rate.split('/').map(Number);if(Math.abs(n/d-a.fps)>=.01)warnings.push(`预览帧率 ${n/d} 与标准分镜 ${a.fps} 不一致`);
  // Half-scale previews round to whole pixels, so compare with a one-pixel
  // tolerance instead of a ratio that a 134vs135 rounding can break.
  if(!(Math.abs(video.width/video.height-a.width/a.height)<.01||Math.abs(video.width*video.height-(a.width/2)*(a.height/2))<4*video.width))warnings.push(`预览画幅 ${video.width}x${video.height} 与标准分镜 ${a.width}x${a.height} 不一致`);
  const frames=expectedFrames??a.scenes.reduce((n,s)=>n+s.durationFrames,0);if(Math.abs(Number(info.format.duration)-frames/a.fps)>=.15)warnings.push(`预览时长与标准分镜不一致：实际 ${Number(info.format.duration).toFixed(2)}s，期望 ${(frames/a.fps).toFixed(2)}s`);
  if(a.requireAudio&&!info.streams.some(s=>s.codec_type==='audio'))warnings.push('口播素材已提供，但预览中缺少音轨');return {info,warnings}}

}

// Direct invocation only by the controller's sandbox-exec subprocess.
if(process.argv[2]==='--studio-native-worker'&&process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const controller=new AbortController();const stop=()=>controller.abort();process.once('SIGTERM',stop);process.once('SIGINT',stop);
 try{
  const chunks:Buffer[]=[];for await(const chunk of process.stdin)chunks.push(Buffer.from(chunk));
  const request=JSON.parse(Buffer.concat(chunks).toString('utf8'));
  const result=await new RemotionRenderer().renderWithinTask(request.cwd,request.artifact,request.output,request.quality,{frameRange:request.frameRange,signal:controller.signal});
  if(controller.signal.aborted)throw new Error('用户取消');
  console.log(WORKER_RESULT+JSON.stringify(result));
 }catch(error:any){console.error(error.stack||error.message);process.exitCode=1}
 finally{process.removeListener('SIGTERM',stop);process.removeListener('SIGINT',stop)}
}
