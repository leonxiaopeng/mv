import path from 'node:path';
import os from 'node:os';
import {createServer} from 'node:http';
import {createReadStream} from 'node:fs';
import {mkdir,readFile,writeFile,rename,rm,cp,stat} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {browserPath} from './engine.ts';
import {safeFile,safePreviewFile,fileHash} from '../../server/src/artifacts/collector.ts';
import {run} from '../../server/src/agents/process.ts';
import {mimeForFile} from '../../../packages/shared/src/assets.ts';
import type {NmtProject} from '../../../packages/shared/src/sound.ts';
import {muxAudio} from '../../server/src/artifacts/audio-mix.ts';
import {prepareSoundEvents} from '../../server/src/skills/sound-events.ts';
import {runtimePath} from '../../server/src/workflow/context.ts';

export const NMT_RENDER_VERSION=2;
export async function installHtmlClock(page:any){
 await page.evaluateOnNewDocument(()=>{
  const w=window as any;const NativeDate=Date;let state=1;w.__mvTime=0;
  w.__mvClock=(t:number)=>{w.__mvTime=t;state=1};
  class FixedDate extends NativeDate{constructor(...args:any[]){if(args.length)super(args[0]);else super(w.__mvTime*1000)}static now(){return w.__mvTime*1000}}
  w.Date=FixedDate;Math.random=()=>{state=(Math.imul(state,1664525)+1013904223)>>>0;return state/4294967296};
  w.setInterval=()=>{throw new Error('确定性 HTML 禁止 setInterval 驱动画面，请用 renderAt(t)')};
 });
}

const digest=(value:any)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const quoted=(value:string)=>"'"+value.replace(/'/g,"'\\''")+"'";

const VIDEO_PROXY_VERSION=1;
/** 逐帧渲染会反复 seek 视频；手机录屏/AI 片段通常只有开头一个关键帧，
 *  每帧都从头解码会拖慢整片导出。生成一次全帧关键帧代理，渲染读取它，
 *  审核与导出仍绑定原始素材的哈希。 */
export async function ensureVideoProxy(cwd:string,file:string){
 const sha=await fileHash(file);
 const dir=runtimePath(cwd,'nmt/proxies');await mkdir(dir,{recursive:true});
 const target=path.join(dir,`v${VIDEO_PROXY_VERSION}-${sha}.mp4`);
 const existing=await stat(target).catch(()=>null);
 if(existing&&existing.size>0)return target;
 const tmp=target+'.partial.mp4';
 try{
  await run('ffmpeg',['-y','-v','error','-i',file,'-map','0:v:0','-an','-vf','scale=trunc(iw/2)*2:trunc(ih/2)*2','-c:v','libx264','-preset','ultrafast','-crf','16','-g','1','-keyint_min','1','-sc_threshold','0','-pix_fmt','yuv420p','-movflags','+faststart',tmp],{timeout:600000});
  await rename(tmp,target);
  return target;
 }catch(error){
  await rm(tmp,{force:true}).catch(()=>{});
  throw error;
 }
}

export async function serveHtmlProject(cwd:string,{videoProxy=false}:{videoProxy?:boolean}={}){
 const proxies=new Map<string,Promise<string>>();
 const server=createServer(async(req,res)=>{
  try{
   const relative=decodeURIComponent(new URL(req.url!,'http://localhost').pathname.slice(1));
   const safe=await safePreviewFile(cwd,relative);if(!safe)throw new Error('资源不属于作品依赖');
   let file=safe.file,mime=mimeForFile(file);
   if(videoProxy&&mime.startsWith('video/')&&['.mp4','.mov','.m4v'].includes(path.extname(safe.file).toLowerCase())){
    let pending=proxies.get(safe.file);
    if(!pending){
     pending=ensureVideoProxy(cwd,safe.file).catch(error=>{proxies.delete(safe.file);throw error});
     proxies.set(safe.file,pending);
    }
    try{file=await pending;mime='video/mp4'}catch(error){console.warn('[NMT] 视频新关键帧代理生成失败，回退原始素材：'+String((error as any)?.message||error))}
   }
   const size=(await stat(file)).size;
   const range=/^bytes=(\d+)-(\d*)$/.exec(String(req.headers.range||''));
   const headers={'Content-Type':mime,'Cache-Control':'no-store','Accept-Ranges':'bytes'};
   if(range){
    const start=Number(range[1]),end=Math.min(Number(range[2]||size-1),size-1);
    if(start>end){res.writeHead(416);res.end();return}
    res.writeHead(206,{...headers,'Content-Range':`bytes ${start}-${end}/${size}`,'Content-Length':end-start+1});
    createReadStream(file,{start,end}).pipe(res);
   }else{res.writeHead(200,{...headers,'Content-Length':size});createReadStream(file).pipe(res)}
  }catch{res.writeHead(404);res.end('Not found')}
 });
 await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve)});
 return {url:`http://127.0.0.1:${(server.address() as any).port}`,close:()=>new Promise<void>(resolve=>server.close(()=>resolve()))};
}

/** NMT-compatible protocol; no factory workflow or upstream project is copied. */
export async function openHtmlPage(browser:any,url:string,width:number,height:number){
 const page=await browser.newPage();await installHtmlClock(page);await page.setViewport({width,height,deviceScaleFactor:1});
 const errors:string[]=[];page.on('pageerror',(e:any)=>errors.push(e.message));
 await page.goto(url+'?render=1',{waitUntil:'networkidle0',timeout:30000});
 await page.evaluate(async()=>{
  const w=window as any;
  if(typeof w.renderAt!=='function')throw new Error('HTML 缺少确定性 renderAt(t)');
  if(!w.ready)throw new Error('HTML 缺少资源就绪 Promise ready');
  await w.ready;await document.fonts.ready;
  await Promise.all(Array.from(document.images).map(img=>img.decode()));
 });
 return {page,errors};
}

export async function seekHtmlPage(page:any,time:number){
 await page.evaluate(async(t:number)=>{
  const w=window as any;
  // Arbitrary-time, repeatable rendering is the authored contract. Any CSS /
  // WAAPI animation is explicitly paused and moved to the same clock.
  w.__mvClock?.(t);await w.renderAt(t);
  for(const animation of document.getAnimations()){animation.pause();animation.currentTime=t*1000}
  await Promise.all(Array.from(document.querySelectorAll('video')).filter(v=>v.getClientRects().length).map(async(video:any)=>{
   video.pause();if(video.frameReady)await video.frameReady;
   if(video.seeking)await new Promise<void>((resolve,reject)=>{
    const timer=setTimeout(()=>reject(new Error('视频帧解码超时')),10000);
    video.addEventListener('seeked',()=>{clearTimeout(timer);resolve()},{once:true});
   });
  }));
  // Commit layout, then let the compositor publish that exact state.
  void document.documentElement.offsetHeight;
  await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
 },time);
}

export const PLAYER_CONTROLS_CSS=`
*{box-sizing:border-box}
nav{display:flex;align-items:center;gap:10px;padding:10px 14px;flex:none;background:#161922;border-top:1px solid rgba(255,255,255,.08);font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;font-size:13px}
button{appearance:none;border:0;border-radius:999px;padding:8px 16px;min-width:64px;background:#f3f5f9;color:#12151c;font-family:inherit;font-size:13px;font-weight:600;line-height:1;cursor:pointer;transition:background .15s,transform .15s}
button:hover:not(:disabled){background:#fff}
button:active:not(:disabled){transform:scale(.97)}
button:disabled{opacity:.45;cursor:default}
select{appearance:none;border:1px solid rgba(255,255,255,.16);border-radius:999px;padding:7px 30px 7px 12px;max-width:180px;background:#222735 url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='10' height='6' viewBox='0 0 10 6'%3E%3Cpath d='M1 1l4 4 4-4' fill='none' stroke='%23b9c2d3' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E") no-repeat right 12px center/10px 6px;color:#e8ecf4;font-family:inherit;font-size:13px;font-weight:500;line-height:1.2;cursor:pointer}
select:hover{border-color:rgba(255,255,255,.28);background-color:#2a3040}
select option{background:#222735;color:#e8ecf4}
select:focus-visible,button:focus-visible,input[type=range]:focus-visible{outline:2px solid #7aa7ff;outline-offset:2px}
input[type=range]{appearance:none;-webkit-appearance:none;flex:1;min-width:0;height:18px;margin:0;background:transparent;cursor:pointer}
input[type=range]::-webkit-slider-runnable-track{height:4px;border-radius:999px;background:rgba(255,255,255,.2)}
input[type=range]::-webkit-slider-thumb{-webkit-appearance:none;width:14px;height:14px;margin-top:-5px;border:0;border-radius:50%;background:#fff;box-shadow:0 1px 4px rgba(0,0,0,.45)}
input[type=range]::-moz-range-track{height:4px;border-radius:999px;background:rgba(255,255,255,.2)}
input[type=range]::-moz-range-thumb{width:14px;height:14px;border:0;border-radius:50%;background:#fff;box-shadow:0 1px 4px rgba(0,0,0,.45)}
input[type=range]:disabled{opacity:.4;cursor:default}
output{min-width:54px;text-align:right;color:#b8c1d2;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px;line-height:1.2;font-variant-numeric:tabular-nums}
`;

export async function buildHtmlPlayer(cwd:string,a:any,{audioSrc='audio.m4a' as string|null}={}){
 await mkdir(path.join(cwd,'player'),{recursive:true});
 const spec=JSON.stringify({nmt:a.nmt,fps:a.fps,width:a.width,height:a.height,scenes:a.scenes}).replace(/</g,'\\u003c');
 await writeFile(path.join(cwd,'player/index.html'),`<!doctype html><meta charset="utf-8"><style>html,body{margin:0;height:100%;background:#151820;color:white;color-scheme:dark;font:14px sans-serif}body{display:flex;flex-direction:column;overflow:hidden}#stage{flex:1;min-height:0;display:flex;align-items:center;justify-content:center;overflow:hidden;background:#0d0f14}#view{position:relative;overflow:hidden;flex:none}iframe{border:0;transform-origin:0 0;position:absolute;left:0;top:0}${PLAYER_CONTROLS_CSS}</style><div id="stage"><div id="view"><iframe id="picture" sandbox="allow-scripts allow-same-origin"></iframe></div></div><audio id="audio"${audioSrc?` src="${audioSrc}"`:''} preload="metadata"></audio><nav><button id="play" type="button">播放</button><select id="scene" aria-label="选择镜头"><option value="">整片</option></select><input id="seek" type="range" min="0" step="1" aria-label="播放进度"><output id="time"></output></nav><script>
const spec=${spec};const picture=document.querySelector('#picture'),slider=document.querySelector('#seek'),select=document.querySelector('#scene');
const audio=document.querySelector('#audio');function stop(){playing=false;audio.pause()}
const total=spec.scenes.reduce((n,s)=>Math.max(n,s.startFrame+s.durationFrames),0);slider.max=total-1;let frame=0,playing=false,last=0,loaded='',pending=Promise.resolve();
for(const s of spec.scenes){const o=document.createElement('option');o.value=s.id;o.textContent=s.id;select.append(o)}
function limits(){const s=spec.scenes.find(s=>s.id===select.value);return s?[s.startFrame,s.startFrame+s.durationFrames]:[0,total]}
async function draw(f){const s=spec.scenes.find(s=>f>=s.startFrame&&f<s.startFrame+s.durationFrames)||spec.scenes.at(-1);const segment=spec.nmt.scenes?.[s.id];const entry=segment?.entry||spec.nmt.entry;
if(entry!==loaded){loaded=entry;await new Promise(resolve=>{picture.onload=resolve;picture.src='project/'+entry.split('/').map(encodeURIComponent).join('/')+'?render=1'});await picture.contentWindow.ready}
const t=(segment&&segment.timeOrigin!=='global'?f-s.startFrame:f)/spec.fps;await picture.contentWindow.renderAt(t);await Promise.all([...picture.contentDocument.querySelectorAll('video')].map(async v=>{v.pause();if(v.frameReady)await v.frameReady}));for(const a of picture.contentDocument.getAnimations()){a.pause();a.currentTime=t*1000}
slider.value=f;document.querySelector('#time').textContent=(f/spec.fps).toFixed(2)+'s';frame=f;}
function seek(f){pending=pending.then(()=>draw(Math.max(0,Math.min(total-1,Math.round(f))))).catch(e=>{document.querySelector('#time').textContent=e.message});return pending}
slider.oninput=()=>{stop();audio.currentTime=+slider.value/spec.fps;seek(+slider.value)};select.onchange=()=>{stop();audio.currentTime=limits()[0]/spec.fps;seek(limits()[0])};document.querySelector('#play').onclick=()=>{if(playing)stop();else{playing=true;last=performance.now();audio.currentTime=frame/spec.fps;audio.play().catch(()=>{})}};
async function tick(now){if(playing&&now-last>=1000/spec.fps){const next=frame+Math.max(1,Math.floor((now-last)*spec.fps/1000));last=now;if(next>=limits()[1])stop();await seek(Math.min(next,limits()[1]-1))}requestAnimationFrame(tick)}
window.addEventListener('message',e=>{if(e.source===parent&&e.data?.type==='seek'){stop();audio.currentTime=e.data.frame/spec.fps;seek(e.data.frame)}});
function fit(){const stage=document.querySelector('#stage'),view=document.querySelector('#view');if(!stage||!view||!spec.width||!spec.height)return;const scale=Math.min(stage.clientWidth/spec.width,stage.clientHeight/spec.height);view.style.width=(spec.width*scale)+'px';view.style.height=(spec.height*scale)+'px';picture.width=spec.width;picture.height=spec.height;picture.style.transform='scale('+scale+')'}
new ResizeObserver(fit).observe(document.querySelector('#stage'));fit();seek(0);requestAnimationFrame(tick);
</script>`);
}

async function inputHashes(cwd:string,files:string[]){
 return Promise.all([...new Set(files)].sort().map(async file=>{const safe=await safePreviewFile(cwd,file);if(!safe)throw new Error('渲染依赖越界或属于运行时目录：'+file);return {file:safe.relative,sha256:await fileHash(safe.file)}}));
}

async function verifySceneClip(clip:string,artifact:any,scene:any,signal?:AbortSignal){
 const media=JSON.parse(await run('ffprobe',['-v','error','-select_streams','v:0','-count_frames','-show_entries','stream=width,height,nb_read_frames','-of','json',clip],{signal,timeout:120000}));
 const stream=media.streams?.[0];
 if(!stream||Number(stream.nb_read_frames)!==scene.durationFrames||stream.width!==artifact.width||stream.height!==artifact.height)throw new Error('镜头媒体解码帧数或尺寸与工程不一致：'+scene.id);
 return {verified:true,frames:Number(stream.nb_read_frames),width:stream.width,height:stream.height};
}

export async function renderHtml({cwd,artifact:a,output,quality='preview',sceneId,signal,onLog=()=>{},partial=false,forceSingleSample=false,onlyScenes,loudness=false}:{cwd:string;artifact:any;output:string;quality?:string;sceneId?:string;signal?:AbortSignal;onLog?:(s:string)=>void;partial?:boolean;forceSingleSample?:boolean;onlyScenes?:string[];loudness?:boolean}){
 const spec:NmtProject=a.nmt;if(!spec?.entry)throw new Error('NMT 产物缺少 HTML 入口');
 // 素材创作固定每帧只截图一次：忽略产物里的运动模糊多采样声明。
 const samples=forceSingleSample||quality!=='final'?1:(spec.motionBlurSamples??1);
 const scale=quality==='final'?1:.5;
 if(!Number.isInteger(samples)||samples<1||samples>8)throw new Error('motionBlurSamples 必须为 1–8，默认 1');
 const only=Array.isArray(onlyScenes)?new Set(onlyScenes):null;
 const scenes=(sceneId?a.scenes.filter((s:any)=>s.id===sceneId):quality==='pilot'?a.scenes.slice(0,1):a.scenes).filter((s:any)=>!only||only.has(s.id));
 if(!scenes.length)throw new Error('没有可渲染片段');
 const root=runtimePath(cwd,'nmt');await mkdir(root,{recursive:true});await mkdir(path.dirname(output),{recursive:true});
 const server=await serveHtmlProject(cwd,{videoProxy:true});
 const {default:puppeteer}=await import('puppeteer-core');let browser:any;
 const sceneResults:any[]=[];
 const clips:string[]=[],actual:any[]=[],renderedScenes:string[]=[],reusedScenes:string[]=[],failed:Array<{sceneId:string;error:string}>=[],renderedSceneIds:string[]=[];let captures=0;
 const started=Date.now(),renderInputs=new Map<string,string>();
 const remember=(inputs:{file:string;sha256:string}[])=>{for(const item of inputs)renderInputs.set(item.file,item.sha256)};
 const abort=()=>{if(browser)void browser.close().catch(()=>{})};signal?.addEventListener('abort',abort,{once:true});
 try{
  for(const scene of scenes){
   if(signal?.aborted)throw new Error('用户取消');
   try{
     const segment=spec.scenes?.[scene.id];const entry=segment?.entry||spec.entry;
     const local=Boolean(segment&&segment.timeOrigin!=='global');
     const recordFile=path.join(root,digest({scene:scene.id,entry,quality})+'.json');
     let prior:any;try{prior=JSON.parse(await readFile(recordFile,'utf8'))}catch{}
     // Required declarations cover dependencies that aren't requested by the
     // browser (e.g. data in workers); requested local assets are also tracked.
     const files=[entry,...(spec.dependencies||[]),...(segment?.dependencies||[]),...(prior?.dependencies||[])];
     const settings={version:NMT_RENDER_VERSION,entry,local,offset:local?0:scene.startFrame,frames:scene.durationFrames,fps:a.fps,width:a.width,height:a.height,quality,samples,scale};
     const knownInputs=await inputHashes(cwd,files);
     let key=digest({settings,files:knownInputs});
     let clip=path.join(root,key+'.mp4');
     if(prior?.key===key&&prior.clipSha===await fileHash(clip).catch(()=>null)){
      const evidence=prior.evidence||await verifySceneClip(clip,a,scene,signal);
      sceneResults.push({sceneId:scene.id,status:'reused',...evidence});
      remember(knownInputs);clips.push(clip);actual.push(...(prior.events||[]).map((e:any)=>({...e,sceneId:scene.id,frame:scene.startFrame+e.localFrame})));reusedScenes.push(scene.id);renderedSceneIds.push(scene.id);onLog(`[NMT 缓存] ${scene.id}\n`);continue;
     }
     if(!browser)browser=await puppeteer.launch({executablePath:browserPath(),headless:true,pipe:true,args:['--force-color-profile=srgb','--hide-scrollbars','--disable-background-timer-throttling']});
     const dependencies=new Set(files),pages:any[]=[],errors:string[]=[];
     const frames=path.join(root,'frames-'+digest(scene.id));await rm(frames,{recursive:true,force:true});await mkdir(frames);
     // PNG encoding dominates frame capture at 1080p (~7x slower than JPEG).
     // Capture high-quality JPEG frames; the final H.264 encode is lossy anyway.
     const jpegQuality=quality==='final'?98:92;
     try{
      const count=scene.durationFrames*samples,requested=Number(process.env.STUDIO_NMT_WORKERS||0);
      const workers=Math.min(count,requested?Math.max(1,Math.min(6,Math.trunc(requested)||1)):count<48?1:Math.max(1,Math.min(6,(os.availableParallelism?.()||os.cpus().length)-2,Math.floor((os.totalmem()/2**30-6)/1.5))));
      onLog(`[NMT] ${scene.id}: ${count} captures on ${workers} workers (jpeg q${jpegQuality})\n`);
      const openPage=async()=>{
       if(signal?.aborted)throw new Error('用户取消');
       const page=await browser.newPage();pages.push(page);await installHtmlClock(page);
       await page.setViewport({width:a.width,height:a.height,deviceScaleFactor:scale});
       page.on('pageerror',(error:any)=>errors.push(error.message));
       page.on('response',(response:any)=>{if(response.status()>=400&&!response.url().endsWith('/favicon.ico'))errors.push('渲染依赖加载失败：'+response.status())});
       await page.setRequestInterception(true);
       page.on('request',(request:any)=>{
        const url=new URL(request.url());
        if(url.origin===server.url){const relative=decodeURIComponent(url.pathname.slice(1));if(relative!=='favicon.ico')dependencies.add(relative);void request.continue()}
        else if(['data:','blob:','about:'].includes(url.protocol))void request.continue();
        else{errors.push('导出禁止未固定的外部资源：'+url.origin);void request.abort()}
       });
       await page.goto(server.url+'/'+entry.split('/').map(encodeURIComponent).join('/')+'?render=1',{waitUntil:'networkidle0',timeout:30000});
       await page.evaluate(async()=>{const w=window as any;if(!w.ready||typeof w.renderAt!=='function')throw new Error('HTML 必须提供 ready 和 renderAt(t)');await w.ready;await document.fonts.ready;await Promise.all(Array.from(document.images).map(img=>img.decode()))});
       return page;
      };
      const opened=await Promise.allSettled(Array.from({length:workers},openPage));
      const failedOpen=opened.find(item=>item.status==='rejected');if(failedOpen?.status==='rejected')throw failedOpen.reason;
      const available=opened.map(item=>(item as PromiseFulfilledResult<any>).value);
      const events=await available[0].evaluate(()=>Array.isArray((window as any).CUES)?(window as any).CUES:[]);
      const normalized=events.map((e:any)=>({...e,sceneId:scene.id,localFrame:Number.isInteger(e.localFrame)?e.localFrame:Math.round(Number(e.t??e.time)*a.fps)-(local?0:scene.startFrame)})).filter((e:any)=>e.localFrame>=0&&e.localFrame<scene.durationFrames);
      actual.push(...normalized.map((e:any)=>({...e,frame:scene.startFrame+e.localFrame})));
      let next=0,finished=0,workerError:any=null;
      await Promise.all(available.map(async page=>{
       try{
        for(;;){
         if(signal?.aborted)throw new Error('用户取消');if(workerError)return;
         const index=next++;if(index>=count)return;
         const frame=Math.floor(index/samples),sub=index%samples;
         const t=((local?0:scene.startFrame)+frame+(samples===1?0:(sub+.5)/samples))/a.fps;
         await seekHtmlPage(page,t);
         if(errors.length)throw new Error(errors.join('；'));
         await page.screenshot({type:'jpeg',quality:jpegQuality,path:path.join(frames,String(index).padStart(6,'0')+'.jpg')});captures++;finished++;
         if(finished%samples===0)onLog(`[NMT] ${scene.id} ${Math.floor(finished/samples)}/${scene.durationFrames} 帧\n`);
        }
       }catch(error){workerError||=error}
      }));
      if(workerError)throw workerError;
      // Include real resources discovered by any worker in the approval input
      // list and cache key, not only those listed in the original manifest.
      const inputs=await inputHashes(cwd,[...dependencies]);remember(inputs);
      key=digest({settings,files:inputs});clip=path.join(root,key+'.mp4');
      const tmp=clip+'.partial.mp4';
      const args=['-y','-v','error','-framerate',String(a.fps*samples),'-i',path.join(frames,'%06d.jpg')];
      const filters:string[]=[];
      if(samples>1)filters.push(`tmix=frames=${samples},select=eq(mod(n\\,${samples})\\,${samples-1}),setpts=N/(${a.fps}*TB)`);
      if(scale!==1)filters.push(`scale=${a.width}:${a.height}`);
      if(filters.length)args.push('-vf',filters.join(','));
      args.push('-r',String(a.fps),'-frames:v',String(scene.durationFrames),'-an','-c:v','libx264','-preset',quality==='final'?'fast':'veryfast','-crf',quality==='final'?'18':'26','-pix_fmt','yuv420p',tmp);
      await run('ffmpeg',args,{cwd,signal});await rename(tmp,clip);
      const evidence=await verifySceneClip(clip,a,scene,signal);
      await writeFile(recordFile,JSON.stringify({key,clipSha:await fileHash(clip),dependencies:[...dependencies],events:normalized,evidence}));
      sceneResults.push({sceneId:scene.id,status:'rendered',...evidence});
     }finally{await Promise.allSettled(pages.map(page=>page.close()));await rm(frames,{recursive:true,force:true})}

   clips.push(clip);renderedScenes.push(scene.id);renderedSceneIds.push(scene.id);
   }catch(sceneError:any){
    if(signal?.aborted)throw sceneError;
    sceneResults.push({sceneId:scene.id,status:'failed',verified:false,error:String(sceneError?.message||sceneError)});
    if(!partial)throw Object.assign(sceneError,{failedScenes:[scene.id],sceneResults,renderRetryable:true});
    failed.push({sceneId:scene.id,error:String(sceneError?.message||sceneError)});onLog(`[NMT] 镜头 ${scene.id} 渲染失败：${sceneError?.message||sceneError}\n`);
   }
  }
  if(!clips.length&&failed.length)throw Object.assign(new Error(`所有镜头渲染失败：${failed.map(f=>`${f.sceneId} ${f.error}`).join('；')}`),{failedScenes:failed.map(f=>f.sceneId),renderErrors:failed});
 }finally{signal?.removeEventListener('abort',abort);if(browser)await browser.close().catch(()=>{});await server.close()}
 const concat=path.join(root,'concat-'+digest(clips)+'.txt');await writeFile(concat,clips.map(clip=>'file '+quoted(clip)).join('\n'));
 const silent=path.join(root,'silent-'+digest(clips)+'.mp4');
 await run('ffmpeg',['-y','-v','error','-f','concat','-safe','0','-i',concat,'-c','copy',silent],{cwd,signal});
 const sound=await prepareSoundEvents(cwd,a,{actual,changedSceneIds:scenes.map((s:any)=>s.id)});
 const tracks=[...(spec.audioTracks||[]),...sound.events.filter(e=>e.status==='resolved'&&e.file&&Number.isInteger(e.frame)).map(e=>({file:e.file!,startFrame:e.frame-(e.anchorOffsetFrames||0),durationFrames:e.durationFrames,gainDb:e.gainDb,sourceOffsetSeconds:e.sourceOffsetSeconds,kind:'sfx' as const}))];
 const renderedScenesList=scenes.filter((s:any)=>renderedSceneIds.includes(s.id));
 const mixed=await muxAudio(cwd,silent,output,tracks,{fps:a.fps,startFrame:renderedScenesList[0]?.startFrame||0,durationFrames:renderedScenesList.reduce((n:number,s:any)=>n+s.durationFrames,0),signal,normalizeLoudness:loudness});
 for(const relative of [...tracks.map(track=>track.file),'sound-plan.json','audio/sfx-index.json']){const safe=await safePreviewFile(cwd,relative);if(safe)renderInputs.set(safe.relative,await fileHash(safe.file))}
 const result={engine:'nmt',sceneResults,renderInputs:[...renderInputs].sort(([a],[b])=>a.localeCompare(b)).map(([path,sha256])=>({path,sha256})),soundEvents:sound.events,captures,renderedScenes,reusedScenes,durationMs:Date.now()-started,warnings:[...sound.warnings,...mixed.warnings],...(failed.length?{partial:true,failedScenes:failed.map(f=>f.sceneId),renderErrors:failed}:{})};
 await writeFile(path.join(root,'last-render.json'),JSON.stringify(result,null,2));return result;
}
