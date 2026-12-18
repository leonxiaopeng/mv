import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import path from 'node:path';
import {assert} from '../../../../../packages/shared/src/contracts.ts';
import {analyzeAsset} from '../analyzer.ts';
import {projectAssetLocation} from '../location.ts';
import type {AssetProvider,ProviderCandidate} from '../../../../../packages/shared/src/types.ts';
import {extensionFor,isAllowedDownloadUrl,isPrivateHost,kindFromMime,sanitizeName} from './shared.ts';

const userAgent='AI-Video-Studio/1 local asset fetcher (user-initiated)';
const allowedHosts=()=>process.env.ASSET_WEB_HOSTS?process.env.ASSET_WEB_HOSTS.split(',').map(host=>host.trim()).filter(Boolean):[];

function assertAllowed(url:string){
 const parsed=new URL(url);
 assert(isAllowedDownloadUrl(url),'只允许 http/https 公开地址');
 assert(!isPrivateHost(parsed.hostname),'不允许访问本机或内网地址');
 const hosts=allowedHosts();
 if(hosts.length)assert(hosts.some(host=>parsed.hostname===host||parsed.hostname.endsWith('.'+host)),`该素材来源未获授权：${parsed.hostname}。允许的域名：${hosts.join('、')}`);
 return parsed;
}

// Follow redirects ourselves so every hop is re-checked against the public
// host policy before a request is sent (fetch's redirect:'follow' would contact
// a private address first and only let us inspect the final URL afterwards).
async function fetchAllowed(url:string|URL,init:RequestInit={},maxRedirects=5){
 let current=assertAllowed(typeof url==='string'?url:url.href);
 for(let i=0;i<=maxRedirects;i++){
  const response=await fetch(current,{...init,redirect:'manual'});
  if(![301,302,303,307,308].includes(response.status))return {response,url:current};
  const location=response.headers.get('location');
  assert(location,'重定向缺少 Location 地址');
  current=assertAllowed(new URL(location,current).href);
 }
 throw new Error('重定向次数过多');
}
function stripHtml(html:string){
 return html.replace(/<script[\s\S]*?<\/script>/gi,' ').replace(/<style[\s\S]*?<\/style>/gi,' ').replace(/<[^>]+>/g,' ').replace(/&nbsp;/g,' ').replace(/&amp;/g,'&').replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/\s+/g,' ').trim().slice(0,200000);
}

// Public pages and GitHub: a page becomes a real text document; a direct file
// URL becomes its actual bytes. An HTML page is never stored under a .png name
// and the platform never claims a screenshot it did not take.
export class WebAssetProvider implements AssetProvider{
 id='web';
 title='公开网页与 GitHub 文档';
 description='采集公开网页正文、GitHub 文档或公开图片/视频/音频文件（需要合法用途与授权核对）';
 capabilities=['search','preview','acquire','validate'];
 async available(){
  const reachable=await fetch('https://api.github.com/rate_limit',{headers:{'User-Agent':userAgent},signal:AbortSignal.timeout(4000)}).then(response=>response.ok).catch(()=>false);
  return {ok:true,detail:reachable?'网络可用；GitHub 检索可用':'网络可用；GitHub 检索可能受限'};
 }
 async search({q,kind,limit=10}:{q:string;kind?:string;scene?:string;needId?:string;limit?:number;projectId?:string}){
  const query=(q||'').trim();if(!query)return [];
  const candidates:ProviderCandidate[]=[];
  if(kind==='webpage'||kind==='document'){
   const response=await fetch(`https://api.github.com/search/code?q=${encodeURIComponent(query+' extension:md')}`,{headers:{'User-Agent':userAgent,Accept:'application/vnd.github+json'},signal:AbortSignal.timeout(8000)}).catch(()=>null);
   const data=response?.ok?await response.json():null;
   for(const item of (data?.items||[]).slice(0,limit))candidates.push({
    id:'web:'+item.html_url,provider:this.id,kind:'document',title:item.name,
    description:`GitHub 文档 · ${item.repository?.full_name||''}`,url:item.html_url,pageUrl:item.html_url,
    license:{status:'pending_review',note:'GitHub 文档：需确认仓库许可证与引用范围'},
    metadata:{repository:item.repository?.full_name,path:item.path},
   });
  }
  return candidates;
 }
 async preview(candidate:ProviderCandidate){
  const url=candidate.previewUrl||candidate.url;
  if(candidate.kind==='image')return {kind:'image' as const,url,mime:'image/*'};
  if(candidate.kind==='video'||candidate.kind==='audio')return {kind:'video' as const,url,mime:'video/*'};
  return {kind:'text' as const,text:`${candidate.title}\n${candidate.description||''}`};
 }
 async acquire(candidate,{projectId,project:projectArg,needId,uploadsRoot}){
  const parsed=assertAllowed(candidate.url);
  const {response,url:finalUrl}=await fetchAllowed(parsed,{headers:{'User-Agent':userAgent,Accept:'*/*'},signal:AbortSignal.timeout(30000)});
  assert(response.ok,`下载失败：HTTP ${response.status}`);
  const mime=(response.headers.get('content-type')||'').split(';')[0].trim();
  assert(mime,'响应缺少 Content-Type，无法判断素材类型');
  const buffer=Buffer.from(await response.arrayBuffer());
  assert(buffer.length>0,'下载内容为空');
  assert(buffer.length<=200*1024*1024,'素材超过 200MB 限制');
  const html=/^text\/html/.test(mime);
  // A fetched page is stored as its extracted text document: the raw HTML is
  // not footage and must not be presented as an image or a screenshot.
  const kind=html?'document':kindFromMime(mime,candidate.url);
  const baseName=sanitizeName(path.basename(decodeURIComponent(finalUrl.pathname))||candidate.title||'asset');
  const ext=html?'.txt':(path.extname(baseName)||extensionFor(mime,'.bin'));
  const location=projectAssetLocation({project:{...(projectArg||{}),id:projectId},uploadsRoot,relativePath:path.posix.join('found','web',kind,(path.basename(baseName,path.extname(baseName))||'asset')+ext)});
  const relativePath=location.relativePath,file=location.path;
  const {mkdir,writeFile}=await import('node:fs/promises');
  await mkdir(path.dirname(file),{recursive:true});
  await writeFile(file,html?Buffer.from(stripHtml(buffer.toString('utf8'))):buffer);
  return analyzeAsset({
   name:path.basename(relativePath),relativePath,path:file,needId,
   source:{kind:'provider',provider:this.id,url:finalUrl.origin+finalUrl.pathname,pageUrl:candidate.pageUrl,fetchedAt:new Date().toISOString()},
   license:candidate.license||{status:'pending_review',note:'外部素材：需用户确认商业使用与署名要求'},
  });
 }
 async validate(candidate:ProviderCandidate){
  try{const {response:head}=await fetchAllowed(candidate.url,{method:'HEAD',headers:{'User-Agent':userAgent},signal:AbortSignal.timeout(8000)});return {ok:head.ok,detail:`HTTP ${head.status} · ${head.headers.get('content-type')||'未知类型'}`}}catch(e:any){return {ok:false,detail:e.message}}
 }
}

// Real page captures require a browser. When no capture tool is installed the
// provider says so instead of producing a fake screenshot.
export class WebpageCaptureProvider implements AssetProvider{
 id='page-capture';
 title='网页视觉截图';
 description='在真实浏览器中截取公开页面（需安装 puppeteer 或 playwright；失败时明确报告缺口）';
 capabilities=['validate','acquire'];
 async tool(){
  // Resolve optional browser automation at runtime; the tool is not a
  // dependency of the studio, so a missing install is reported, not hidden.
  const require=createRequire(import.meta.url);
  for(const name of ['puppeteer','playwright']){try{require.resolve(name);return name}catch{}}
  return null;
 }
 async available(){
  const tool=await this.tool();
  return tool?{ok:true,detail:`使用 ${tool} 截取页面`}:{ok:false,detail:'未安装 puppeteer/playwright；不能生成真实页面截图，请改用用户提供的截图或安装截图工具'};
 }
 async search(){return []}
 async preview(candidate:ProviderCandidate){return {kind:'text' as const,text:`将用真实浏览器打开 ${candidate.url} 并截取首屏；需要页面公开可访问且允许采集`}}
 async validate(candidate:ProviderCandidate){
  if(!await this.tool())return {ok:false,detail:'未安装截图工具，无法采集真实页面截图'};
  try{
   const {response}=await fetchAllowed(candidate.url,{headers:{'User-Agent':userAgent},signal:AbortSignal.timeout(10000)});
   return {ok:response.ok,detail:`页面 HTTP ${response.status}`};
  }catch(e:any){return {ok:false,detail:e.message}}
 }
 async acquire(candidate:ProviderCandidate,{projectId,project:projectArg,needId,uploadsRoot}:{projectId:string;project?:any;needId?:string;uploadsRoot:string}){
  const tool=await this.tool();
  assert(tool,'未安装 puppeteer/playwright，不能生成真实页面截图；不得用其他图片冒充');
  const parsed=assertAllowed(candidate.url);
  const {mkdir,writeFile}=await import('node:fs/promises');
  const location=projectAssetLocation({project:{...(projectArg||{}),id:projectId},uploadsRoot,relativePath:path.posix.join('found','captures',sanitizeName(new URL(candidate.url).hostname+'-'+(candidate.metadata?.label||'page'))+'.png')});
  const relativePath=location.relativePath,file=location.path;
  await mkdir(path.dirname(file),{recursive:true});
  // Both tools are optional. They are resolved through a computed specifier so
  // the studio compiles without them installed.
  const load=(specifier:string)=>import(specifier);
  if(tool==='puppeteer'){
   const puppeteerModule:any=await load('puppeteer');
   const puppeteer=puppeteerModule.default||puppeteerModule;
   const browser=await puppeteer.launch({headless:'new',args:['--no-sandbox']});
   try{const page=await browser.newPage();await page.setViewport({width:1920,height:1080,deviceScaleFactor:2});await page.goto(parsed.href,{waitUntil:'networkidle2',timeout:45000});await page.screenshot({path:file,fullPage:false})}
   finally{await browser.close()}
  }else{
   const playwright:any=await load('playwright');
   const browser=await playwright.chromium.launch();
   try{const page=await browser.newPage({viewport:{width:1920,height:1080},deviceScaleFactor:2});await page.goto(parsed.href,{waitUntil:'networkidle',timeout:45000});await page.screenshot({path:file,fullPage:false})}
   finally{await browser.close()}
  }
  return analyzeAsset({name:path.basename(relativePath),relativePath,path:file,needId,source:{kind:'provider',provider:this.id,url:parsed.href,pageUrl:parsed.href,fetchedAt:new Date().toISOString()},license:candidate.license||{status:'pending_review',note:'页面截图：需确认页面内容、商标与截图使用范围'}});
 }
}

// Several free-photo sources serve smaller size variants ("photo-12345-640x480.jpg")
// next to the original ("photo-12345.jpg"). Derive the original URL; callers
// still verify it (200 + image type + not smaller) before using it.
export function preferredOriginalUrl(src:string,quality:{width?:number;height?:number}={}){
 let parsed:URL;try{parsed=new URL(src)}catch{return null}
 const ext=path.extname(parsed.pathname).toLowerCase();
 if(!['.jpg','.jpeg','.png','.webp'].includes(ext))return null;
 const base=path.basename(parsed.pathname,ext);
 const match=base.match(/^(.*?)[-_](\d{2,5})x(\d{2,5})$/);
 if(!match)return null;
 const w=Number(match[2]),h=Number(match[3]);
 if(!(w<=Number(quality.width||0)&&h<=Number(quality.height||0)))return null;
 parsed.pathname=path.posix.join(path.posix.dirname(parsed.pathname),match[1]+ext);
 return parsed.href;
}

// Openverse aggregates openly licensed images/audio with machine-readable
// licenses. Downloads are still license-checked; anything non-commercial or
// unknown is recorded as "pending review", never silently accepted.
export class OpenverseAssetProvider implements AssetProvider{
 id='openverse';
 title='开放授权图片与音频';
 description='检索 Openverse 上标注 CC 授权或公有领域的图片/音频';
 capabilities=['search','preview','acquire','validate'];
 base='https://api.openverse.org/v1';
 async available(){const ok=await fetch(this.base+'/images/?q=test&page_size=1',{signal:AbortSignal.timeout(5000)}).then(response=>response.ok).catch(()=>false);return {ok,detail:ok?'Openverse API 可用':'Openverse API 不可达（网络限制）；不能声称已获得授权素材'}}
 async search({q,kind='image',limit=10}:{q:string;kind?:string;scene?:string;needId?:string;limit?:number;projectId?:string}){
  if(!q?.trim())return [];
  const type=kind==='audio'?'audio':'images';
  const response=await fetch(`${this.base}/${type}/?q=${encodeURIComponent(q)}&page_size=${Math.min(limit,20)}`,{headers:{Accept:'application/json'},signal:AbortSignal.timeout(10000)});
  if(!response.ok)throw new Error('Openverse 检索失败：HTTP '+response.status);
  const data=await response.json();
  return (data.results||[]).map((item:any)=>({
   id:'openverse:'+item.id,provider:this.id,kind:type==='audio'?'audio':'image',title:item.title||item.id,
   description:[item.creator,item.source].filter(Boolean).join(' · '),url:item.url,pageUrl:item.foreign_landing_url,previewUrl:item.thumbnail,author:item.creator,
   license:{status:'pending_review',note:`${item.license||'未知'} ${item.license_version||''}${item.license_url?' · '+item.license_url:''}`,url:item.license_url,attribution:item.attribution},
   metadata:{license:item.license,width:item.width,height:item.height,duration:item.duration,source:item.source,query:q},
   quality:{width:item.width,height:item.height,durationSeconds:item.duration},
  }));
 }
 async preview(candidate:ProviderCandidate){return {kind:candidate.kind==='audio'?'video' as any:candidate.kind,url:candidate.previewUrl||candidate.url}}
 async acquire(candidate,{projectId,project:projectArg,needId,uploadsRoot}){
  const url=assertAllowed(candidate.url);
  const {response,url:finalUrl}=await fetchAllowed(url,{headers:{'User-Agent':userAgent},signal:AbortSignal.timeout(60000)});
  assert(response.ok,'下载失败：HTTP '+response.status);
  let buffer=Buffer.from(await response.arrayBuffer());assert(buffer.length,'下载内容为空');
  let mime=(response.headers.get('content-type')||'').split(';')[0].trim();
  let chosenUrl=finalUrl.href;
  // The search result can point at a small thumbnail while the provider knows
  // a much larger original exists (e.g. "photo-12345-640x480.jpg" vs the
  // original). Try the original-size URL and keep it only when it is bigger.
  const quality=candidate.quality||{};
  if(candidate.kind!=='audio'&&quality.width&&quality.height&&Math.max(quality.width,quality.height)>=900){
   const original=preferredOriginalUrl(candidate.url,candidate.quality||{});
   if(original){
    try{const {response:orig,url:origFinal}=await fetchAllowed(original,{headers:{'User-Agent':userAgent},signal:AbortSignal.timeout(60000)});if(orig.ok){const next=Buffer.from(await orig.arrayBuffer());const origMime=(orig.headers.get('content-type')||'').split(';')[0].trim();if(next.length>=buffer.length&&/^image\//.test(origMime)){buffer=next;mime=origMime;chosenUrl=origFinal.href;}}}catch{}
   }
  }
  const html=/^text\/html/.test(mime);
  const kind=html?'document':kindFromMime(mime||(candidate.kind==='audio'?'audio/mpeg':'image/jpeg'),chosenUrl);
  const ext=html?'.txt':(path.extname(new URL(chosenUrl).pathname)||extensionFor(mime||'image/jpeg','.bin'));
  const nameBase=sanitizeName(String(candidate.id.split(':').pop()));
  const location=projectAssetLocation({project:{...(projectArg||{}),id:projectId},uploadsRoot,relativePath:path.posix.join('found','openverse',kind,(path.basename(nameBase,path.extname(nameBase))||nameBase)+ext)});
  const relativePath=location.relativePath,file=location.path;
  const {mkdir,writeFile}=await import('node:fs/promises');
  await mkdir(path.dirname(file),{recursive:true});await writeFile(file,html?Buffer.from(stripHtml(buffer.toString('utf8'))):buffer);
  const license=html?{status:'pending_review',note:'公开网页正文（检索结果指向网页）：引用时需注明来源、作者与授权'}:candidate.license;
  return analyzeAsset({name:path.basename(relativePath),relativePath,path:file,needId,source:{kind:'provider',provider:this.id,url:candidate.url,pageUrl:candidate.pageUrl,author:candidate.author,query:String(candidate.metadata?.query||''),fetchedAt:new Date().toISOString()},license});
 }
 async validate(candidate:ProviderCandidate){
  if(!candidate.license?.note)return {ok:false,detail:'缺少授权信息，不能直接采用'};
  if(/nc|noncommercial|非商业/i.test(candidate.license.note))return {ok:false,detail:'该授权含非商业限制，商业视频不可直接使用：'+candidate.license.note};
  return {ok:true,detail:candidate.license.note+'（下载后仍需用户确认署名与使用范围）'};
 }
}
export const __test={stripHtml,allowedHosts};
