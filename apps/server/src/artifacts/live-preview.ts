import {cp,mkdir,readFile,readdir,realpath,rename,rm,stat,writeFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {existsSync} from 'node:fs';
import path from 'node:path';
import {buildHtmlPlayer,installHtmlClock,PLAYER_CONTROLS_CSS} from '../../../renderer/src/nmt.ts';
import {previewSoundSeeds,mixNmtPreviewAudio} from './audio-mix.ts';
import {safeFile,fileHash,IndexedArtifactAdapter,previewPath,safePreviewFile} from './collector.ts';
import {buildNativePlayer,RemotionRenderer as NativeRemotionRenderer} from '../../../renderer/src/legacy/renderer.ts';
import {hash} from '../../../../packages/shared/src/contracts.ts';
import {run} from '../agents/process.ts';
import {previewPlayerUrl,startPreviewServer,snapshotFileMap} from './preview-server.ts';
import {browserPath,buildTimelinePlayer} from '../../../renderer/src/engine.ts';
import {buildTimelineProject} from './timeline.ts';

// Live preview publication. A job may publish playable candidates while the
// Agent is still working; the browser loads them from an isolated loopback
// origin, independent of platform revisions and approvals. Revisions are only
// created when a job finishes and the candidate is collected.

const ignoreDirs=new Set(['node_modules','review','skills_producer','public','assets','uploads','materials','input','inputs']);
const posix=(value:string)=>value.replace(/\\/g,'/');

function snapshotRoot(projectDir:string,jobId:string){return path.join(projectDir,'.studio','live-previews',jobId)}
function archivedSnapshotRoot(projectDir:string,jobId:string,contentHash:string){return path.join(projectDir,'.studio','live-previews','.versions',jobId,contentHash)}

async function htmlEntryFile(cwd:string,relative:unknown){
 const safe=await safePreviewFile(cwd,relative);
 return safe&&/\.html?$/i.test(safe.relative)&&(await stat(safe.file)).size>0?safe:null;
}

async function copyClosure(cwd:string,targetDir:string,seeds:string[]){
 const seen=new Set<string>(),visited=new Set<string>();
 const queue=[...seeds];
 while(queue.length){
  const relative=previewPath(queue.shift());if(!relative||visited.has(relative))continue;
  visited.add(relative);
  const safe=await safePreviewFile(cwd,relative);if(!safe)continue;
  const target=path.join(targetDir,...relative.split('/'));
  await mkdir(path.dirname(target),{recursive:true});
  await cp(safe.file,target,{force:true});
  seen.add(relative);
  // Audio cue/index dependencies are resolved by previewSoundSeeds, not by
  // a recursive scan of the entire shared sound asset pool.
  if(['sound-plan.json','audio/sfx-index.json'].includes(relative))continue;
  // Parse only the already-copied, checked file, never a rejected source path.
  if(!/\.(html?|css|js|mjs|json|svg)$/i.test(relative)||(await stat(target)).size>3_000_000)continue;
  const source=await readFile(target,'utf8'),base=path.posix.dirname(relative);
  const patterns=[/(?:src|href)\s*=\s*["']([^"'#?]+)["']/g,/url\(\s*["']?([^"')]+)["']?\s*\)/g,/["']([^"']+\.(?:png|jpe?g|webp|gif|svg|mp4|webm|mov|wav|mp3|m4a|ogg|ttf|otf|woff2?|json|js|css))["']/gi];
  for(const pattern of patterns)for(const match of source.matchAll(pattern)){
   const value=(match[1]||'').trim();
   if(!value||/^(?:https?:|data:|blob:|about:|#|\/\/|javascript:)/i.test(value))continue;
   const candidate=path.posix.normalize(value.startsWith('/')?value.slice(1):path.posix.join(base,value));
   if(!previewPath(candidate))continue;
   if(!visited.has(candidate))queue.push(candidate);
   for(const prefix of ['public/','public/assets/']){const alt=prefix+candidate;if(!visited.has(alt))queue.push(alt)}
  }
 }
 return seen;
}

/** Read the same real CUES that the NMT renderer observes after ready. Each
 * unique frozen entry loads once; global entries map to the scene's time
 * origin, independent scenes use local frames. No screenshots are requested. */
async function collectPreviewNmtCues(staged:string,artifact:any,files:{path:string;sha256:string}[],signal?:AbortSignal){
 let server:Awaited<ReturnType<typeof startPreviewServer>>|undefined,browser:any;
 const abort=()=>{void browser?.close().catch(()=>{})};
 signal?.addEventListener('abort',abort,{once:true});
 try{
  const snapshotFiles=files.map(file=>({path:'project/'+file.path,sha256:file.sha256})).sort((a,b)=>a.path.localeCompare(b.path));
  const snapshot={root:staged,snapshotFiles,snapshotDigest:hash(snapshotFiles)};
  server=await startPreviewServer({resolveSnapshot:(projectId,jobId)=>projectId==='audio-probe'&&jobId==='source'?snapshot:null});
  const {default:puppeteer}=await import('puppeteer-core');
  browser=await puppeteer.launch({executablePath:browserPath(),headless:true,pipe:true,timeout:6000,protocolTimeout:5000});
  if(signal?.aborted)throw new Error('用户取消任务');
  const base=previewPlayerUrl(server,'audio-probe','source')!.replace(/player\/index\.html$/,'project/');
  const entryCache=new Map<string,any[]>();
  const actual:any[]=[];
  const started=Date.now();
  for(const scene of artifact.scenes||[]){
   if(signal?.aborted||Date.now()-started>25000)throw new Error('实际声音 cue 核验超过时间限制或已取消');
   const segment=artifact.nmt.scenes?.[scene.id],entry=segment?.entry||artifact.nmt.entry;
   const local=Boolean(segment&&segment.timeOrigin!=='global');
   let events=entryCache.get(entry);
   if(!events){
    const checked=previewPath(entry);if(!checked)throw new Error('音效动作入口不安全');
    const page=await browser.newPage();
    try{
     const errors:string[]=[];
     await installHtmlClock(page);
     await page.setViewport({width:artifact.width,height:artifact.height,deviceScaleFactor:1});
     page.on('pageerror',(error:any)=>errors.push(String(error.message||error)));
     page.on('response',(response:any)=>{if(response.status()>=400&&!response.url().endsWith('/favicon.ico'))errors.push('动作 cue 依赖加载失败')});
     await page.setRequestInterception(true);
     page.on('request',(request:any)=>{try{const url=new URL(request.url());if(url.origin===server!.origin||['data:','blob:','about:'].includes(url.protocol)){void request.continue();return}}catch{}errors.push('动作 cue 使用未冻结外部资源');void request.abort()});
     await page.goto(base+checked.split('/').map(encodeURIComponent).join('/')+'?render=1',{waitUntil:'networkidle0',timeout:5000});
     events=await page.evaluate(async()=>{
      const w=window as any;if(!w.ready||typeof w.renderAt!=='function')throw new Error('动作 cue 入口缺少 ready/renderAt');
      await w.ready;await document.fonts.ready;await Promise.all(Array.from(document.images).map(img=>img.decode()));
      return (Array.isArray(w.CUES)?w.CUES:[]).slice(0,10000).map((cue:any)=>({id:typeof cue?.id==='string'?cue.id.slice(0,200):null,localFrame:Number.isInteger(cue?.localFrame)?cue.localFrame:null,t:Number(cue?.t??cue?.time)}));
     });
     if(errors.length)throw new Error(errors.join('；'));
     entryCache.set(entry,events||[]);
    }finally{await page.close().catch(()=>{})}
   }
   for(const cue of events||[]){
    const localFrame=Number.isInteger(cue.localFrame)?cue.localFrame:Number.isFinite(cue.t)?Math.round(cue.t*artifact.fps)-(local?0:scene.startFrame):NaN;
    if(cue.id&&Number.isInteger(localFrame)&&localFrame>=0&&localFrame<scene.durationFrames)actual.push({id:cue.id,sceneId:scene.id,localFrame,frame:scene.startFrame+localFrame});
   }
  }
  return {actual,warnings:[] as string[]};
 }catch(error:any){if(signal?.aborted)throw error;return {actual:[],warnings:['实际动作 cue 尚未核验：'+String(error.message||error)]}}
 finally{signal?.removeEventListener('abort',abort);if(browser)await browser.close().catch(()=>{});if(server)await server.close().catch(()=>{})}
}

async function htmlNeedsProtocol(file:string){
 const source=await readFile(file,'utf8').catch(()=> '');
 return {renderAt:/renderAt\s*=/.test(source)||/function\s+renderAt\b/.test(source)||/__seek\s*=/.test(source)||/function\s+__seek\b/.test(source),ready:/(window\.)?ready\s*=/.test(source)||/window\.__ready\s*=/.test(source)||/Object\.defineProperty\s*\(\s*window\s*,\s*['"]ready['"]/.test(source),comp:/__seek/.test(source)};
}

async function probeVideo(file:string){
 try{
  const ext=path.extname(file).toLowerCase(),format=ext==='.webm'?'matroska':ext==='.mp4'||ext==='.mov'?'mov':null;
  if(!format)return null;
  const input=['-protocol_whitelist','file,pipe','-f',format,'-i',file];
  const info=JSON.parse(await run('ffprobe',['-v','error','-show_entries','format=duration:stream=codec_type,width,height,r_frame_rate','-of','json',...input],{timeout:15000}));
  const video=info.streams?.find((stream:any)=>stream.codec_type==='video');
  const duration=Number(info.format?.duration);
  if(!video||!Number.isFinite(duration)||duration<=0.2)return null;
  await run('ffmpeg',['-v','error',...input,'-t','0.3','-f','null','-'],{timeout:15000});
  return {durationSeconds:Number(duration.toFixed(2)),width:Number(video.width)||null,height:Number(video.height)||null,fps:video.r_frame_rate||null,hasAudio:Boolean(info.streams?.some((stream:any)=>stream.codec_type==='audio'))};
 }catch{return null}
}

/** A bounded, final-only browser check against the frozen isolated snapshot.
 *  It samples the real controls, never encodes/captures frames or runs code
 *  from the project's control/runtime directories. */
async function probeSourceSnapshot(staged:string,candidate:any):Promise<{verification:string;sampleSeconds:number[];mediaConfig?:any}|null>{
 let browser:any,server:Awaited<ReturnType<typeof startPreviewServer>>|undefined;
 try{
  server=await startPreviewServer({resolveSnapshot:(projectId,jobId)=>projectId==='probe'&&jobId==='probe'?{root:staged,snapshotFiles:candidate.snapshotFiles,snapshotDigest:candidate.snapshotDigest}:null});
  const {default:puppeteer}=await import('puppeteer-core');
  browser=await puppeteer.launch({executablePath:browserPath(),headless:true,pipe:true,timeout:6000,protocolTimeout:5000});
  const page=await browser.newPage(),url=previewPlayerUrl(server,'probe','probe')!;
  const origin=server.origin;
  const errors:string[]=[];
  page.setDefaultTimeout(3000);
  page.on('pageerror',(error:any)=>errors.push(String(error.message||error)));
  page.on('response',(response:any)=>{if(response.status()>=400&&!response.url().endsWith('/favicon.ico'))errors.push('资源加载失败')});
  await page.setRequestInterception(true);
  page.on('request',(request:any)=>{
   try{const target=new URL(request.url());if(target.origin===origin||['data:','blob:','about:'].includes(target.protocol)){void request.continue();return}}catch{}
   errors.push('外部资源不在冻结预览内');void request.abort();
  });
  await page.goto(url,{waitUntil:'load',timeout:5000});
  if(candidate.kind==='native'||candidate.kind==='timeline'){
   await page.waitForFunction(()=>Boolean((window as any).__studioPreview?.ready?.()&&document.querySelector('#root')?.children.length),{timeout:3000});
   const mediaConfig=await page.evaluate(()=> (window as any).__studioPreview.mediaConfig);
   const total=Math.round(mediaConfig.durationSeconds*mediaConfig.fps);
   if(!Number.isInteger(total)||total<2||errors.length)return null;
   const target=Math.max(1,Math.min(total-1,Math.round(total/2)));
   await page.evaluate((frame)=>{(window as any).__studioPreview.seek(frame)},target);
   await page.waitForFunction(frame=>(window as any).__studioPreview?.frame?.()===frame,{timeout:3000},target);
   // Actually run Player's clock as well as seeking, without encoding.
   await page.evaluate(()=>{const player=(window as any).__studioPreview;player.seek(0);player.play()});
   await page.waitForFunction(()=>Number((window as any).__studioPreview?.frame?.())>0,{timeout:3000});
   await page.evaluate(()=> (window as any).__studioPreview.pause());
   if(errors.length)return null;
   return {verification:'browser-seek',sampleSeconds:[0,target/mediaConfig.fps],mediaConfig};
  }
  // Actual authored DOM must load visibly, not just the generated shell.
  await page.waitForFunction((expectedOrigin)=>{
   const iframe=document.querySelector('iframe'),doc=iframe?.contentDocument;
   if(!doc?.body||doc.location.origin!==expectedOrigin||!doc.location.pathname.includes('/project/'))return false;
   const visible=(element:Element)=>{const style=doc.defaultView!.getComputedStyle(element);const rect=element.getBoundingClientRect();return rect.width>0&&rect.height>0&&style.visibility!=='hidden'&&style.display!=='none'&&Number(style.opacity||1)>0};
   return visible(doc.body)&&Boolean(doc.body.innerText?.trim()||[...doc.body.querySelectorAll('canvas,svg,img,video,div,section,span')].some(visible));
  },{timeout:3000},origin);
  if(candidate.audioReady===false)return null;
  if(candidate.tracks>0){
   await page.waitForFunction(()=>{const audio=document.querySelector('audio');return Boolean(audio?.getAttribute('src')&&audio.readyState>=1&&!audio.error)},{timeout:3000});
  }
  const seekable=await page.evaluate(()=>{
   const w=document.querySelector('iframe')?.contentWindow as any;
   return Boolean(w&&(typeof w.__seek==='function'||typeof w.renderAt==='function'));
  });
  if((candidate.kind==='nmt'||candidate.kind==='comp')&&!seekable)return null;
  if(!seekable)return errors.length?null:{verification:'browser-display',sampleSeconds:[]};
  // Test actual player output before and after seeking (one sample, not a
  // claim of exhaustive quality verification).
  await page.waitForFunction(()=>/^0\.00s$/.test(document.querySelector('#time')?.textContent||''),{timeout:3000});
  const end=await page.$eval('#seek',(el:any)=>Number(el.max));
  if(!(end>0))return null;
  const seek= candidate.kind==='nmt'?Math.max(1,Math.round(end/2)):Math.min(end,Math.max(.01,end/2));
  const initial=await page.$eval('#time',el=>el.textContent||'');
  await page.$eval('#seek',(el:any,target:number)=>{el.value=String(target);el.dispatchEvent(new Event('input'))},seek);
  await page.waitForFunction(before=>{const value=document.querySelector('#time')?.textContent||'';return /^\d+\.\d+s$/.test(value)&&value!==before},{timeout:3000},initial);
  if(errors.length)return null;
  const observed=Number.parseFloat(await page.$eval('#time',el=>el.textContent||''));
  if(!Number.isFinite(observed)||observed<=0)return null;
  await page.$eval('#seek',(slider:any)=>{slider.value='0';slider.dispatchEvent(new Event('input'))});
  await page.waitForFunction(()=>/^0\.00s$/.test(document.querySelector('#time')?.textContent||''),{timeout:3000});
  await page.click('#play');
  await page.waitForFunction(()=>{const time=document.querySelector('#time')?.textContent||'';return /^\d+\.\d+s$/.test(time)&&Number.parseFloat(time)>0},{timeout:3000});
  if(candidate.kind==='nmt'&&candidate.tracks>0){await page.waitForFunction(()=>{const audio=document.querySelector('audio');return Boolean(audio&&!audio.paused&&audio.currentTime>0&&!audio.error)},{timeout:3000})}
  if(await page.$eval('#play',el=>el.textContent)==='暂停')await page.click('#play');
  if(errors.length)return null;
  // Report native comp timing only when it is actually presented by the
  // composition; declared dimensions remain distinct from observed values.
  const mediaConfig=await page.evaluate(()=>{
   const w=document.querySelector('iframe')?.contentWindow as any,m=w?.__meta;
   if(!m)return null;
   const durationSeconds=Number(m.dur??m.duration),fps=Number(m.fps),width=Number(m.w??m.width),height=Number(m.h??m.height);
   return Object.fromEntries(Object.entries({durationSeconds,fps,width,height}).filter(([,value])=>Number.isFinite(value)&&value>0));
  });
  return {verification:'browser-seek',sampleSeconds:[0,observed],...(mediaConfig&&Object.keys(mediaConfig).length?{mediaConfig}:{})};
 }catch{return null}
 finally{
  if(browser)await browser.close().catch(()=>{});
  if(server)await server.close().catch(()=>{});
 }
}

function htmlPlayerShell(entry:string,width=1920,height=1080,duration:number|null=null,audioPath:string|null=null){
 const src='../project/'+entry.split('/').map(encodeURIComponent).join('/');
 const audioSrc=audioPath?'../project/'+audioPath.split('/').map(encodeURIComponent).join('/'):null;
 return `<!doctype html><meta charset="utf-8"><style>html,body{margin:0;background:#10131a;color:#fff;color-scheme:dark;font:14px sans-serif;height:100%;overflow:hidden}body{display:flex;flex-direction:column}#wrap{position:relative;flex:1;overflow:hidden;background:#0d0f14}#frame{position:absolute;inset:0;width:100%;height:100%;border:0}${PLAYER_CONTROLS_CSS}</style><div id="wrap"><iframe id="frame" src="${src}" sandbox="allow-scripts allow-same-origin"></iframe></div><nav><button id="play" type="button" disabled>播放</button><input id="seek" type="range" min="0" step="0.01" max="0" disabled aria-label="播放进度"><output id="time">等待画面</output></nav><audio id="audio"${audioSrc?` src="${audioSrc}"`:''} preload="metadata"></audio><script>
const frame=document.querySelector('#frame'),button=document.querySelector('#play'),slider=document.querySelector('#seek'),time=document.querySelector('#time'),audio=document.querySelector('#audio');
let playing=false,seconds=${JSON.stringify(duration)},at=0,last=0,draw=null,busy=false;
const fit=()=>{const scale=Math.min(frame.parentNode.clientWidth/${Number(width)||1920},frame.parentNode.clientHeight/${Number(height)||1080});frame.style.width=${Number(width)||1920}+'px';frame.style.height=${Number(height)||1080}+'px';frame.style.transformOrigin='top left';frame.style.transform='scale('+scale+')';frame.style.left=(frame.parentNode.clientWidth-${Number(width)||1920}*scale)/2+'px';frame.style.top=(frame.parentNode.clientHeight-${Number(height)||1080}*scale)/2+'px'};
new ResizeObserver(fit).observe(frame.parentNode);fit();
const stop=()=>{playing=false;audio.pause();button.textContent='播放'};
async function seek(t){if(!draw||busy||!Number.isFinite(t))return;busy=true;try{at=Math.max(0,seconds?Math.min(t,seconds):t);await draw(at);slider.value=String(at);time.textContent=at.toFixed(2)+'s'}catch(error){stop();time.textContent=String(error.message||error)}finally{busy=false}}
function setPlaying(value){if(!draw)return;if(!value){stop();return}if(playing)return;playing=true;last=performance.now();button.textContent='暂停';if(audio.src){audio.currentTime=at;audio.play().catch(()=>{})}}
frame.onload=async()=>{try{const w=frame.contentWindow;if(!w)return;if(typeof w.__ready==='function')await w.__ready();else await (w.__ready??w.ready);draw=typeof w.__seek==='function'?t=>w.__seek(t):typeof w.renderAt==='function'?t=>w.renderAt(t):null;if(!draw){time.textContent='原生网页预览';return}const d=Number(w.__meta?.dur??w.__meta?.duration??seconds);seconds=Number.isFinite(d)&&d>0?d:null;button.disabled=false;slider.disabled=!seconds;if(seconds)slider.max=String(seconds);await seek(0)}catch(error){time.textContent=String(error.message||error)}};
button.onclick=()=>setPlaying(!playing);slider.oninput=()=>{stop();if(audio.src)audio.currentTime=Number(slider.value);void seek(Number(slider.value))};
async function tick(now){if(playing&&!busy){const next=at+(now-last)/1000;last=now;if(seconds&&next>=seconds){stop();await seek(seconds)}else await seek(next)}else if(playing)last=now;requestAnimationFrame(tick)}requestAnimationFrame(tick);
window.addEventListener('message',e=>{if(e.source!==parent)return;if(e.data?.type==='seek'){stop();const t=Number(e.data.time??(e.data.frame/30));if(audio.src&&Number.isFinite(t))audio.currentTime=t;void seek(t)}if(e.data?.type==='play')setPlaying(!!e.data.playing)});
</script>`;
}

export async function publishCreativePreview({ctx,project,job,cwd,projectDir,onLog=()=>{},probeHtml=false,onSources}:{ctx:any;project:any;job:any;cwd:string;projectDir:string;onLog?:(text:string)=>void;probeHtml?:boolean;onSources?:(paths:string[])=>void}){
 const target=snapshotRoot(projectDir,job.id);
 const staged=target+'.tmp-'+randomUUID();
 try{
 await mkdir(path.join(staged,'project'),{recursive:true});
 await mkdir(path.join(staged,'player'),{recursive:true});
 let index:any=null;
 for(const name of ['studio-artifacts.json','artifact.json']){
  try{index=JSON.parse(await readFile(await safeFile(cwd,name),'utf8'));if(index&&typeof index==='object'&&!Array.isArray(index))break;return null}catch(error:any){if(error?.code!=='ENOENT')return null}
 }
 let candidate:any=null,sourcePaths:string[]=[],inputFiles:{path:string;sha256:string}[]=[];
 const copiedHashes=async(copied:Set<string>)=>{
  inputFiles=await Promise.all([...copied].sort().map(async relative=>({path:relative,sha256:await fileHash(path.join(staged,'project',...relative.split('/')))})));
  return inputFiles;
 };
 const nmt=index?.nmt;
 const nmtEntry=await htmlEntryFile(cwd,nmt?.entry);
 const compEntry=await htmlEntryFile(cwd,index?.comp);
 const htmlEntry=await htmlEntryFile(cwd,index?.html??(index?.engine==='html'?index.entry:undefined));
 const native=index?.source||index?.remotion;
 if(nmt?.entry&&!nmtEntry||index?.comp&&!compEntry||(index?.html||index?.engine==='html')&&!htmlEntry)return null;
 if(nmtEntry){
  let board=index;
  if(typeof index.storyboard==='string'){
   try{board={...index,...JSON.parse(await readFile(await safeFile(cwd,index.storyboard),'utf8'))}}
   catch{return null}
  }
  const scenes=Array.isArray(board?.scenes)?board.scenes:[];
  const fps=Number(board.fps),width=Number(board.width),height=Number(board.height);
  const durationFrames=scenes.reduce((max:number,scene:any)=>Math.max(max,Number(scene.startFrame||0)+Number(scene.durationFrames||0)),0)||Math.round(Number(board.durationSeconds)*fps);
  // A source candidate can already have real image content; do not invent
  // five seconds or a canvas size for an undeclared time axis.
  if(![fps,width,height,durationFrames].every(v=>Number.isFinite(v)&&v>0)||!Number.isInteger(durationFrames))return null;
  const artifact={schemaVersion:1,fps,width,height,scenes:scenes.length?scenes:[{id:'full',startFrame:0,durationFrames,narration:'',design:'',assets:[]}],nmt:{...nmt,entry:nmtEntry.relative,audioTracks:Array.isArray(nmt.audioTracks)?nmt.audioTracks:[]},narrationAsset:board.narrationAsset||project.revisions?.plan?.plan?.understanding?.narrationAsset||null};
  const soundSeeds=await previewSoundSeeds(cwd,artifact);
  const seeds=[nmt.entry,...(nmt.dependencies||[]),...Object.values(nmt.scenes||{}).flatMap((segment:any)=>[segment?.entry,...(segment?.dependencies||[])]),...soundSeeds.files].filter((item:any)=>typeof item==='string');
  const copied=await copyClosure(cwd,path.join(staged,'project'),seeds);
  sourcePaths=[...new Set([...copied,...seeds])];
  // A declared visual entry or declared scene entry must actually be present.
  if(!copied.has(nmtEntry.relative)||Object.values(nmt.scenes||{}).some((segment:any)=>!previewPath(segment?.entry)||!copied.has(previewPath(segment.entry)!)))return null;
  const frozenFiles=await copiedHashes(copied);
  const audioSourceKey=hash({artifact,files:frozenFiles});
  const previous=job.livePreview;
  const output=path.join(staged,'player','audio.m4a');
  let mix:any=null;
  // Reuse the same independently decoded mix only when its actual source and
  // snapshot bytes have not changed. No per-save visual render or audio encode.
  if(!soundSeeds.warnings.length&&previous?.kind==='nmt'&&!previous.stale&&previous.audioReady===true&&previous.audioSourceKey===audioSourceKey&&previous.audioInputDigest&&await verifySnapshotContents(target,previous)){
   if(previous.tracks===0)mix={audioReady:true,tracks:0,hasAudio:false,inputDigest:previous.audioInputDigest,mixDigest:null,warnings:[]};
   else if(previous.audioMixDigest&&await fileHash(path.join(target,'player','audio.m4a')).catch(()=>null)===previous.audioMixDigest){
    await cp(path.join(target,'player','audio.m4a'),output);
    mix={audioReady:true,tracks:previous.tracks,hasAudio:true,inputDigest:previous.audioInputDigest,mixDigest:previous.audioMixDigest,warnings:[]};
   }
  }
  if(!mix){
   const cueProbe=soundSeeds.requiresCues&&probeHtml&&!soundSeeds.warnings.length?await collectPreviewNmtCues(staged,artifact,frozenFiles,ctx?.abort?.signal):{actual:[],warnings:[]};
   const warnings=[...soundSeeds.warnings,...cueProbe.warnings];
   if(warnings.length)mix={audioReady:false,tracks:Math.max(1,artifact.nmt.audioTracks.length),hasAudio:false,inputDigest:null,mixDigest:null,warnings};
   else mix=await mixNmtPreviewAudio({cwd:path.join(staged,'project'),artifact,actual:cueProbe.actual,output,signal:ctx?.abort?.signal,loudness:Boolean(project?.recipe||project?.recipeId)});
  }
  if(!mix.audioReady)onLog('\n[实时预览音频] 画面可先查看；音轨未完成实际核验：'+mix.warnings.join('；')+'\n');
  await buildHtmlPlayer(staged,artifact,{audioSrc:mix.audioReady&&mix.hasAudio?'audio.m4a':null});
  candidate={kind:'nmt',entry:'player/index.html',source:nmtEntry.relative,contentHash:audioSourceKey,durationSeconds:durationFrames/fps,coverage:{from:0,to:durationFrames/fps,scenes:scenes.length||1},mediaConfig:{fps,width,height,durationSeconds:durationFrames/fps},tracks:mix.tracks,audioReady:mix.audioReady,audioSourceKey,audioInputDigest:mix.inputDigest,audioMixDigest:mix.mixDigest,audioWarnings:mix.warnings};
 }else if(compEntry){
  const copied=await copyClosure(cwd,path.join(staged,'project'),[compEntry.relative,index.audio].filter((item:any)=>typeof item==='string'));
  sourcePaths=[...copied];
  if(!copied.has(compEntry.relative))return null;
  const audio=previewPath(index.audio);
  let board=index;if(index.storyboard){try{board={...index,...JSON.parse(await readFile(await safeFile(cwd,index.storyboard),'utf8'))}}catch{}}
  const duration=Number(board.durationSeconds)||((Array.isArray(board.scenes)?board.scenes.reduce((sum:number,scene:any)=>sum+Number(scene.durationFrames||0),0):0)/Number(board.fps))||null;
  const shell=htmlPlayerShell(compEntry.relative,Number(board.width)||1920,Number(board.height)||1080,duration,audio&&copied.has(audio)?audio:null);
  await writeFile(path.join(staged,'player','index.html'),shell);
  candidate={kind:'comp',entry:'player/index.html',source:compEntry.relative,contentHash:hash({entry:compEntry.relative,duration,files:await copiedHashes(copied)}),durationSeconds:duration,coverage:null,mediaConfig:{fps:Number(board.fps)||null,width:Number(board.width)||null,height:Number(board.height)||null,durationSeconds:duration},tracks:Number(Boolean(index.audio)),audioReady:!index.audio||Boolean(audio&&copied.has(audio))};
 }else if(htmlEntry){
  const entry=htmlEntry.relative;
  const copied=await copyClosure(cwd,path.join(staged,'project'),[entry]);
  sourcePaths=[...copied];
  if(!copied.has(entry))return null;
  const protocol=await htmlNeedsProtocol(path.join(staged,'project',...entry.split('/')));
  if(protocol.comp||protocol.renderAt){
   await writeFile(path.join(staged,'player','index.html'),htmlPlayerShell(entry,Number(index.width)||1920,Number(index.height)||1080));
  }else{
   await writeFile(path.join(staged,'player','index.html'),`<!doctype html><meta charset="utf-8"><style>html,body{margin:0;background:#10131a;height:100%;overflow:hidden}iframe{position:absolute;inset:0;width:100%;height:100%;border:0}</style><iframe src="../project/${entry.split('/').map(encodeURIComponent).join('/')}" sandbox="allow-scripts allow-same-origin"></iframe>`);
  }
  candidate={kind:'html',entry:'player/index.html',source:entry,contentHash:hash({entry,duration:index.durationSeconds||null,files:await copiedHashes(copied)}),durationSeconds:Number(index.durationSeconds)||null,coverage:null};
 }else if(index?.timeline||index?.engine==='timeline'){
  try{
   const manifest=await new IndexedArtifactAdapter().collect(cwd,'production');
   if(manifest.timeline&&manifest.storyboard?.scenes?.length){
    const copied=await copyClosure(cwd,path.join(staged,'project'),manifest.artifacts.map((item:any)=>item.path));
    sourcePaths=[...copied];
    const built=await buildTimelineProject({cwd:path.join(staged,'project'),storyboard:manifest.storyboard,assetManifest:project.assetManifest,timelineFile:manifest.timeline});
    if(!built.placeholderScenes.length&&!built.missingAssets.length){
     const timeline=built.timeline,total=timeline.scenes.reduce((n,scene)=>n+scene.durationFrames,0);
     await buildTimelinePlayer({projectDir:path.join(staged,'project'),timeline,playerDir:path.join(staged,'player'),publicBase:'../project/public'});
     candidate={kind:'timeline',entry:'player/index.html',source:manifest.timeline,contentHash:hash({timeline,files:await copiedHashes(copied)}),durationSeconds:total/timeline.fps,mediaConfig:{fps:timeline.fps,width:timeline.width,height:timeline.height,durationSeconds:total/timeline.fps},coverage:{from:0,to:total/timeline.fps}};
    }
   }
  }catch(error:any){onLog(`\n[实时预览] 时间轴播放器尚不可用：${error.message}\n`)}
 }else if(native||index?.engine==='native'){
  // Reuse the existing native build on a frozen, checked source tree. An
  // unsupported component entry remains previewable only via real media.
  try{
   const manifest=await new IndexedArtifactAdapter().collect(cwd,'production');
   const source=manifest.source;
   if(source?.componentModule&&manifest.storyboard?.scenes?.length){
    const copied=await copyClosure(cwd,path.join(staged,'project'),manifest.artifacts.map((item:any)=>item.path));
    const relative=path.posix.join(source.root||'.',source.componentModule);
    if(!copied.has(relative))throw new Error('原生播放器组件入口不可用');
    sourcePaths=[...copied];
    const artifact={...manifest.storyboard,source};
    // Native public/assets may be the project's existing relative mirror.
    // Reproduce that alias from checked frozen files, never follow an
    // arbitrary external symlink into the published snapshot.
    if(source.root&&source.root!=='.'&&existsSync(path.join(staged,'project','public','assets'))){
     const target=path.join(staged,'project',source.root,'public','assets');
     if(!existsSync(target)){await mkdir(path.dirname(target),{recursive:true});await cp(path.join(staged,'project','public','assets'),target,{recursive:true})}
    }
    const built=await buildNativePlayer({projectDir:path.join(staged,'project'),artifact,playerDir:path.join(staged,'player'),publicBase:'../project/'+(source.root&&source.root!=='.'?source.root.split('/').map(encodeURIComponent).join('/')+'/':'')+'public'});
    candidate={kind:'native',entry:'player/index.html',source:relative,contentHash:hash({source,artifact,files:await copiedHashes(copied)}),durationSeconds:built.durationFrames/artifact.fps,mediaConfig:{fps:artifact.fps,width:artifact.width,height:artifact.height,durationSeconds:built.durationFrames/artifact.fps},coverage:{from:0,to:built.durationFrames/artifact.fps}};
   }else if(source?.entry&&source?.compositionId&&manifest.storyboard?.scenes?.length&&!manifest.preview&&probeHtml){
    // Registered Composition without a separate component export: use the
    // existing sandboxed renderer to select its real composition and encode
    // only a bounded opening clip. It cannot authorize the full source.
    const relative=path.posix.join(source.root||'.',source.entry);
    const copied=await copyClosure(cwd,path.join(staged,'project'),manifest.artifacts.map((item:any)=>item.path));
    if(!copied.has(relative))throw new Error('登记的原生 Composition 入口不可用');
    sourcePaths=[...copied];const files=await copiedHashes(copied);
    const artifact={...manifest.storyboard,source},sourceHash=hash({source,artifact,files});
    if(job.livePreview?.verified&&!job.livePreview?.stale&&job.livePreview.sourceSelection==='native-short-preview'&&job.livePreview.sourceHash===sourceHash&&await verifySnapshotContents(target,job.livePreview)){
     onSources?.(sourcePaths);return job.livePreview;
    }
    const total=artifact.scenes.reduce((n:number,scene:any)=>n+Number(scene.durationFrames||0),0);
    const frames=Math.min(total,Math.max(1,Math.ceil(artifact.fps*1.5)));
    const media=path.join(staged,'media.mp4');
    await new NativeRemotionRenderer().render(path.join(staged,'project'),artifact,media,'preview',{manifest,frameRange:[0,frames-1],signal:ctx?.abort?.signal,onLog});
    const checked=await probeVideo(media);if(!checked)throw new Error('原生 Composition 短预览无法解码');
    const mediaHash=await fileHash(media),[num,den=1]=String(checked.fps||'0/1').split('/').map(Number);
    await writeFile(path.join(staged,'player','index.html'),`<!doctype html><meta charset="utf-8"><style>html,body{margin:0;background:#000;height:100%;overflow:hidden}video{position:absolute;inset:0;width:100%;height:100%;object-fit:contain}</style><video src="../media.mp4" controls autoplay muted playsinline></video>`);
    candidate={kind:'video',entry:'player/index.html',source:relative,sourceSelection:'native-short-preview',sourceHash,contentHash:hash({sourceHash,mediaHash}),durationSeconds:checked.durationSeconds,coverage:{from:0,to:checked.durationSeconds,totalDuration:total/artifact.fps,partial:frames<total},mediaConfig:{fps:num/den,width:checked.width,height:checked.height,durationSeconds:checked.durationSeconds},video:{width:checked.width,height:checked.height,fps:checked.fps,hasAudio:checked.hasAudio}};
   }
  }catch(error:any){onLog(`\n[实时预览] 原生 Remotion 播放器尚不可用：${error.message}\n`)}
 }else if(!index&&await htmlEntryFile(cwd,'index.html')){
  const copied=await copyClosure(cwd,path.join(staged,'project'),['index.html']);
  sourcePaths=[...copied];
  if(!copied.has('index.html'))return null;
  const protocol=await htmlNeedsProtocol(path.join(staged,'project','index.html'));
  if(protocol.comp||protocol.renderAt||protocol.ready){
   await writeFile(path.join(staged,'player','index.html'),htmlPlayerShell('index.html'));
  }else{
   await writeFile(path.join(staged,'player','index.html'),`<!doctype html><meta charset="utf-8"><style>html,body{margin:0;background:#10131a;height:100%;overflow:hidden}iframe{position:absolute;inset:0;width:100%;height:100%;border:0}</style><iframe src="../project/index.html" sandbox="allow-scripts allow-same-origin"></iframe>`);
  }
  candidate={kind:'html',entry:'player/index.html',source:'index.html',contentHash:hash({entry:'index.html',files:await copiedHashes(copied)}),durationSeconds:null,coverage:null};
 }
 if(!candidate){
  // Existing video candidate: explicit index preview/video, or a recently
  // written MP4 outside material folders (Agent previews/final output).
  const declared=typeof index?.preview==='string'?index.preview:(typeof index?.video==='string'?index.video:null);
  const candidates:[string,string][] = declared?[[declared,'indexed']]:[];
  if(!candidates.length){
   const scan=async(dir:string,depth=0)=>{if(depth>2)return;let entries:any[]=[];try{entries=await readdir(dir,{withFileTypes:true})}catch{return}
    for(const item of entries){
     if(ignoreDirs.has(item.name)||item.name.startsWith('.'))continue;
     const full=path.join(dir,item.name),relative=posix(path.relative(cwd,full));
     if(item.isDirectory())await scan(full,depth+1);
     else if(item.isFile()&&/\.(mp4|webm|mov)$/i.test(item.name))candidates.push([relative,'found']);
    }};
   await scan(cwd);
  }
  let best:any=null,validCount=0;
  for(const [relative] of candidates){
   const safe=await safePreviewFile(cwd,relative);if(!safe)continue;
   const file=safe.file;
   const info=await stat(file).catch(()=>null);if(!info?.isFile())continue;
   const meta=await probeVideo(file);if(!meta)continue;
   validCount++;
   const preferred=/preview|draft|final|output|作品/i.test(relative)?1:0;
   const score=preferred*1e12+info.mtimeMs;
   if(!best||score>best.score)best={relative,file,meta,score};
  }
  if(best){
   // Validate the frozen copy, not an earlier mutable version.
   const media=path.join(staged,'media'+path.extname(best.relative).toLowerCase());
   await cp(best.file,media);
   const frozen=await probeVideo(media);if(!frozen)return null;
   const hashed=await fileHash(media);
   best.meta=frozen;sourcePaths=[best.relative];inputFiles=[{path:best.relative,sha256:hashed}];
   await writeFile(path.join(staged,'player','index.html'),`<!doctype html><meta charset="utf-8"><style>html,body{margin:0;background:#000;height:100%;overflow:hidden}video{position:absolute;inset:0;width:100%;height:100%;object-fit:contain}</style><video id="v" src="../${path.basename(media)}" controls autoplay muted playsinline></video>`);
   const [num,den=1]=String(best.meta.fps||'0/1').split('/').map(Number);
   candidate={kind:'video',entry:'player/index.html',source:best.relative,sourceSelection:declared?'indexed':validCount===1?'unique-unindexed':'ambiguous',contentHash:hashed,durationSeconds:best.meta.durationSeconds,coverage:{from:0,to:best.meta.durationSeconds},mediaConfig:{fps:num/den,width:best.meta.width,height:best.meta.height,durationSeconds:best.meta.durationSeconds},video:{width:best.meta.width,height:best.meta.height,fps:best.meta.fps,hasAudio:best.meta.hasAudio}};
  }
 }
 if(!candidate)return null;
 candidate.inputFiles=inputFiles;
 // The source association and the actual served player bytes are independent
 // facts. Preserve both so later approval can verify the exact frozen review.
 const snapshotFiles:{path:string;sha256:string}[]=[];
 const listSnapshot=async(relative='')=>{
  for(const entry of await readdir(path.join(staged,relative),{withFileTypes:true})){
   const file=relative?relative+'/'+entry.name:entry.name;
   if(!previewPath(file))continue; // Generated internal build scratch is never served.
   if(entry.isDirectory())await listSnapshot(file);
   else if(entry.isFile()){
    const safe=await safePreviewFile(staged,file);if(!safe)throw new Error('预览冻结文件不安全：'+file);
    snapshotFiles.push({path:file,sha256:await fileHash(safe.file)});
   }else throw new Error('预览冻结文件不是普通文件：'+file);
  }
 };
 await listSnapshot();
 snapshotFiles.sort((a,b)=>a.path.localeCompare(b.path));
 candidate.snapshotFiles=snapshotFiles;candidate.snapshotDigest=hash(snapshotFiles);
 if(candidate.kind!=='video'){candidate.sourceHash=candidate.contentHash;candidate.contentHash=hash({source: candidate.sourceHash,snapshot:candidate.snapshotDigest})}
 onSources?.(sourcePaths);
 const previous=job.livePreview;
 // HTML snapshots are observable candidates, not proof that their scripts,
 // audio and seek API have executed successfully in a browser.
 // A previously confirmed identical frozen candidate need not be probed
 // again; in particular polling must not downgrade a verified result.
 if(previous?.contentHash===candidate.contentHash&&previous?.publishedAt&&previous?.verified&&!previous?.stale&&previous?.verification&&previous?.sourceSelection===candidate.sourceSelection&&previous?.source===candidate.source&&previous?.audioReady===candidate.audioReady&&existsSync(path.join(target,'player/index.html'))&&await verifySnapshotContents(target,previous))return previous;
 const checked=candidate.kind!=='video'&&probeHtml&&ctx?.previewServer?await probeSourceSnapshot(staged,candidate):null;
 const verified=candidate.kind==='video'?candidate.sourceSelection!=='ambiguous':Boolean(checked);
 const verification=candidate.kind==='video'?(verified?'video-probe':'ambiguous-video'):checked?.verification||'source-snapshot';
 // Keep the last verified snapshot instead of replacing it with new source
 // which has not actually played. Mark it historical/stale so its old
 // verification cannot authorize the newer authored content.
 if(!verified&&previous?.verified&&previous?.contentHash!==candidate.contentHash&&existsSync(path.join(target,'player/index.html'))&&await verifySnapshotContents(target,previous)){
  const stale={...previous,stale:true,staleReason:'新源码尚未通过播放核验，当前展示上一有效版本',attemptedContentHash:candidate.contentHash,...(candidate.kind==='nmt'?{attemptedAudioReady:candidate.audioReady,attemptedAudioWarnings:candidate.audioWarnings}: {})};
  job.livePreview=stale;
  if(ctx?.store)ctx.store.job(job);
  onLog('\n[实时预览] 新候选未通过播放核验，保留上一已核验快照（不代表新作品已通过）。\n');
  return stale;
 }

 if(previous?.contentHash===candidate.contentHash&&previous?.publishedAt&&previous?.verification===verification&&!previous?.stale&&previous?.sourceSelection===candidate.sourceSelection&&previous?.source===candidate.source&&previous?.audioReady===candidate.audioReady&&existsSync(path.join(target,'player/index.html'))&&await verifySnapshotContents(target,previous))return previous;
 const backup=target+'.previous-'+randomUUID();
 let replaced=false;
 try{
  try{await rename(target,backup);replaced=true}catch(error:any){if(error?.code!=='ENOENT')throw error}
  await rename(staged,target);
 }catch(error){
  if(replaced)await rename(backup,target);
  throw error;
 }
 if(replaced){
  const referenced=previous?.contentHash&&[...Object.values(project.revisions||{}),...(project.revisionHistory||[]).map((entry:any)=>entry.revision)].some((revision:any)=>revision?.jobId===job.id&&revision?.livePreview?.contentHash===previous.contentHash);
  if(referenced&&previous.contentHash!==candidate.contentHash&&/^[a-f0-9]{64}$/.test(previous.contentHash)){
   const archive=archivedSnapshotRoot(projectDir,job.id,previous.contentHash);
   try{await mkdir(path.dirname(archive),{recursive:true});if(!existsSync(archive))await rename(backup,archive);else await rm(backup,{recursive:true,force:true})}
   catch(error:any){onLog(`\n[实时预览] 历史快照归档失败，旧快照保留未清理：${error.message}\n`)}
  }else await rm(backup,{recursive:true,force:true}).catch(()=>{});
 }
 const meta:any={...candidate,verified,verification,...(checked?{sampleSeconds:checked.sampleSeconds,...(checked.mediaConfig?{mediaConfig:{...candidate.mediaConfig,...checked.mediaConfig},durationSeconds:checked.mediaConfig.durationSeconds??candidate.durationSeconds}:{} )}:{}),snapshotJobId:job.id,publishedAt:new Date().toISOString(),playerPath:'player/index.html'};
 if(ctx?.previewServer)meta.url=previewPlayerUrl(ctx.previewServer,project.id,job.id,meta.contentHash);
 job.livePreview=meta;
 if((verification==='video-probe'||verification==='browser-seek')&&!job.firstPlayableAt)job.firstPlayableAt={at:meta.publishedAt,kind:candidate.kind,durationSeconds:meta.durationSeconds||null,coverage:meta.coverage||null};

 // A job-level metric snapshot so benchmarks do not need the whole log.
 job.previewMetrics||={};
 job.previewMetrics.published=job.previewMetrics.published||[];
 job.previewMetrics.published.push({at:meta.publishedAt,kind:meta.kind,contentHash:meta.contentHash,durationSeconds:meta.durationSeconds||null,verification});
 if(ctx?.store)ctx.store.job(job);
 onLog(`\n[实时预览] 已发布${verification==='video-probe'?'解码核验通过的视频':verification==='browser-seek'?'浏览器寻址抽验通过的源码':verification==='browser-display'?'浏览器页面显示核验通过的源码':'待浏览器播放验证的源码'}候选（${candidate.kind}）${candidate.durationSeconds?`，${candidate.durationSeconds}s`:''}\n`);
 return meta;
 }finally{await rm(staged,{recursive:true,force:true}).catch(()=>{})}
}

/** Only a verified, current snapshot of the same concrete source inputs can
 * replace encoded review media. Ordinary standalone preview videos must be
 * the explicitly indexed media (or unique unindexed video normalized by the
 * collector). An old movie is not proof of an updated source composition. */
export function previewMatchesManifest(preview:any,manifest:any){
 if(!preview?.verified||preview.stale===true||!preview.snapshotDigest||!manifest||!Array.isArray(preview.inputFiles)||!preview.inputFiles.length)return false;
 const normalize=(value:any)=>typeof value==='string'?posix(value).replace(/^\.\//,''):null;
 const manifestFiles=new Map((manifest.artifacts||[]).map((item:any)=>[normalize(item.path),item.sha256]));
 const frozen=new Map(preview.inputFiles.map((item:any)=>[normalize(item.path),item.sha256]));
 for(const [file,sha] of frozen)if(!file||!sha||manifestFiles.get(file)!==sha)return false;
 if(preview.kind==='video')return manifest.engine==='preview'&&preview.sourceSelection!=='ambiguous'&&normalize(preview.source)===normalize(manifest.preview)&&frozen.get(normalize(manifest.preview))===preview.contentHash;
 if(manifest.engine!==preview.kind)return false;
 const required:any[]=[];
 if(manifest.engine==='nmt'&&(preview.audioReady===false||((preview.audioSourceKey||manifestFiles.has('sound-plan.json'))&&(!preview.audioInputDigest||preview.tracks>0&&!preview.audioMixDigest))))return false;
 if(manifest.engine==='nmt'&&manifestFiles.has('sound-plan.json'))required.push('sound-plan.json');
 if(manifest.engine==='nmt'&&manifestFiles.has('audio/sfx-index.json'))required.push('audio/sfx-index.json');
 if(manifest.engine==='nmt')required.push(manifest.nmt?.entry,...(manifest.nmt?.dependencies||[]),...Object.values(manifest.nmt?.scenes||{}).flatMap((item:any)=>[item.entry,...(item.dependencies||[])]),...(manifest.nmt?.audioTracks||[]).map((item:any)=>item.file));
 if(manifest.engine==='comp')required.push(manifest.comp,manifest.audio);
 if(manifest.engine==='html')required.push(manifest.htmlEntry);
 if(manifest.engine==='native'){const root=manifest.source?.root||'.';for(const value of [manifest.source?.entry,manifest.source?.componentModule])if(value)required.push(path.posix.join(root,value))}
 if(manifest.engine==='timeline')required.push(manifest.timeline);
 const entryPaths=required.filter(value=>typeof value==='string'&&value.length).map(normalize);
 if(!entryPaths.length||entryPaths.some(file=>!file||!frozen.has(file)))return false;
 // A collector-discovered source script is a real dependency; a separately
 // stored plan, storyboard or other optional decision is not a visual input.
 for(const item of manifest.artifacts||[])if(item.type==='source'&&/\.(?:html?|css|m?js|cjs|tsx?|jsx?)$/i.test(item.path)&&!frozen.has(normalize(item.path)))return false;
 const board=manifest.storyboard,media=preview.mediaConfig;
 if(board&&media){
  if(Number.isFinite(media.fps)&&Number(board.fps)!==media.fps||Number.isFinite(media.width)&&Number(board.width)!==media.width||Number.isFinite(media.height)&&Number(board.height)!==media.height)return false;
  const duration=(board.scenes||[]).reduce((n:number,scene:any)=>Math.max(n,Number(scene.startFrame||0)+Number(scene.durationFrames||0)),0)/Number(board.fps);
  if(Number.isFinite(media.durationSeconds)&&Number.isFinite(duration)&&Math.abs(duration-media.durationSeconds)>.15)return false;
 }
 return true;
}

/** Recheck the immutable reviewed media/player bytes rather than trusting
 * persisted metadata. Use the archived hash-specific directory when needed. */
export async function verifyPublishedPreview(projectDir:string,preview:any){
 if(!preview?.verified||preview.stale||!preview.snapshotDigest||!Array.isArray(preview.snapshotFiles)||!preview.snapshotFiles.length||!/^[\w-]{1,100}$/.test(String(preview.snapshotJobId||''))||!/^[a-f0-9]{64}$/.test(String(preview.contentHash||'')))return false;
 const roots=[snapshotRoot(projectDir,preview.snapshotJobId),archivedSnapshotRoot(projectDir,preview.snapshotJobId,preview.contentHash)];
 for(const root of roots)if(await verifySnapshotContents(root,preview))return true;
 return false;
}
async function verifySnapshotContents(root:string,preview:any){
 const registered=snapshotFileMap(preview);if(!registered)return false;
 try{
  for(const [relative,sha256] of registered){
   const safe=await safePreviewFile(root,relative);if(!safe||await fileHash(safe.file)!==sha256)return false;
  }
  return true;
 }catch{return false}
}

/** Poll the workspace while the Agent works. Only a stable candidate whose
 *  files verify is published; failures keep the last playable snapshot. */
export function watchCreativePreview({ctx,project,job,cwd,projectDir,onLog=()=>{},intervalMs=2500}:{ctx:any;project:any;job:any;cwd:string;projectDir:string;onLog?:(text:string)=>void;intervalMs?:number}){
 let closed=false,busy=false,lastKey='',lastSourceKey='',timer:any=null,pending:Promise<void>|null=null;
 let sources:string[]=[],lastProbe=0;
 const poll=async()=>{
  if(closed||busy)return;busy=true;
  try{
   // Cheap signature: index mtime + candidate entry mtimes; only publish when
   // the signature has been stable for one interval.
   const signature=async()=>{
    const parts:string[]=[],indexed:string[]=[];
    // The manifest may stay unchanged while the Agent edits nested entries or
    // previously observed CSS/JS/media. Observe those paths without rescanning
    // the entire project tree on every poll.
    for(const name of ['studio-artifacts.json','artifact.json']){
     try{
      const file=await safeFile(cwd,name),info=await stat(file);
      parts.push(`${name}:${info.size}:${info.mtimeMs}`);
      const index=JSON.parse(await readFile(file,'utf8'));
      indexed.push(...[index?.html,index?.comp,index?.entry,index?.preview,index?.video,index?.audio,index?.storyboard,index?.timeline,index?.remotion?.entry&&path.posix.join(index.remotion.root||'.',index.remotion.entry),index?.remotion?.componentModule&&path.posix.join(index.remotion.root||'.',index.remotion.componentModule),index?.nmt?.entry,...(Array.isArray(index?.nmt?.dependencies)?index.nmt.dependencies:[]),...Object.values(index?.nmt?.scenes||{}).flatMap((scene:any)=>[scene?.entry,...(Array.isArray(scene?.dependencies)?scene.dependencies:[])]),...(Array.isArray(index?.nmt?.audioTracks)?index.nmt.audioTracks:[]).map((track:any)=>track?.file)].filter((item:any)=>typeof item==='string'));
      if(index?.nmt)indexed.push('sound-plan.json','audio/sfx-index.json');
      break;
     }catch{}
    }
    for(const relative of new Set(['index.html','preview.mp4','preview/draft.mp4',...indexed,...sources])){
     const safe=await safePreviewFile(cwd,relative);if(!safe)continue;
     const info=await stat(safe.file).catch(()=>null);
     if(info)parts.push(`${safe.relative}:${info.size}:${info.mtimeMs}`);
    }
    // Directories where agents commonly leave rendered drafts.
    for(const dir of ['preview','previews','out','output','video','videos','draft']){
     const directory=await realpath(path.join(cwd,dir)).catch(()=>null);
     if(!directory||!previewPath(posix(path.relative(await realpath(cwd),directory))))continue;
     const entries=await readdir(directory).catch(()=>[] as string[]);
     for(const name of entries)if(/\.(mp4|webm|mov)$/i.test(name)){
      const safe=await safePreviewFile(cwd,dir+'/'+name);if(!safe)continue;
      const info=await stat(safe.file).catch(()=>null);if(info)parts.push(`${safe.relative}:${info.size}:${info.mtimeMs}`);
     }
    }
    return parts.sort().join('|');
   };
   const current=await signature();
   if(current&&current===lastKey&&current!==lastSourceKey){
    // Probe only stable, changed sources; bound Chromium attempts rather than
    // relaunching on every file save. A new edit does not erase a verified old version.
    if(Date.now()-lastProbe<Math.max(4000,intervalMs*2))return;
    lastProbe=Date.now();
    const published=await publishCreativePreview({ctx,project,job,cwd,projectDir,onLog,probeHtml:true,onSources:paths=>{sources=paths}});
    if(published&&published.contentHash)lastSourceKey=current;
    return;
   }
   lastKey=current;
  }catch(error:any){
   if(!closed&&error?.message&&!String(error.message).includes('ENOENT'))onLog(`\n[实时预览] 候选检查失败（保留上一有效版本）：${error.message}\n`);
  }finally{busy=false}
 };
 const kick=()=>{if(closed||pending)return;pending=poll().finally(()=>{pending=null})};
 timer=setInterval(kick,intervalMs);timer.unref?.();
 kick();
 return {
  async close(){if(closed)return;closed=true;clearInterval(timer);await pending}
 };
}

export async function publishFinalPreview({ctx,project,job,cwd,projectDir,onLog=()=>{}}:{ctx:any;project:any;job:any;cwd:string;projectDir:string;onLog?:(text:string)=>void}){
 try{return await publishCreativePreview({ctx,project,job,cwd,projectDir,onLog,probeHtml:true})}
 catch(error:any){onLog(`\n[实时预览] 最终发布失败（不影响任务结果）：${error.message}\n`);return null}
}
