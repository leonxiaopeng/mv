#!/usr/bin/env node
// Agent-callable material finder. It only downloads public media into the
// current task workspace (public/assets/found) and records source/license
// metadata in found-assets.json; the platform ingests those files into the
// project asset library after the stage. It never writes the controller DB or
// approval records.
import {mkdir,readFile,writeFile,rm,mkdtemp,stat} from 'node:fs/promises';
import {existsSync,readdirSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';

const userAgent='AI-Video-Studio/1 asset-finder (user-authorized)';
const MAX_BYTES=150*1024*1024;
const extByMime={'image/png':'.png','image/jpeg':'.jpg','image/webp':'.webp','image/gif':'.gif','image/svg+xml':'.svg','video/mp4':'.mp4','video/webm':'.webm','video/quicktime':'.mov','audio/mpeg':'.mp3','audio/wav':'.wav','audio/x-wav':'.wav','audio/mp4':'.m4a','audio/aac':'.aac','audio/ogg':'.ogg'};
const kindByExt={'.png':'image','.jpg':'image','.jpeg':'image','.webp':'image','.gif':'image','.svg':'image','.mp4':'video','.webm':'video','.mov':'video','.mp3':'audio','.wav':'audio','.m4a':'audio','.aac':'audio','.ogg':'audio'};
export const isPrivateHost=(hostname)=>{
 const host=String(hostname||'').toLowerCase();
 if(!host||host==='localhost'||host.endsWith('.localhost')||host.endsWith('.local'))return true;
 if(/^\d+\.\d+\.\d+\.\d+$/.test(host)){const p=host.split('.').map(Number);return p[0]===10||p[0]===127||p[0]===0||(p[0]===169&&p[1]===254)||(p[0]===192&&p[1]===168)||(p[0]===172&&p[1]>=16&&p[1]<=31)}
 if(host==='::1'||host==='[::1]')return true;
 return false;
};
export function assertPublicUrl(value){
 let parsed;try{parsed=new URL(String(value||''))}catch{throw new Error('无效 URL：'+value)}
 if(!['http:','https:'].includes(parsed.protocol))throw new Error('只允许 http/https 公开地址');
 if(parsed.username||parsed.password)throw new Error('URL 不能包含用户名或密码');
 if(isPrivateHost(parsed.hostname))throw new Error('不允许访问本机或内网地址：'+parsed.hostname);
 return parsed;
}
async function fetchPublic(url,init={},maxRedirects=5){
 let current=assertPublicUrl(url);
 for(let i=0;i<=maxRedirects;i++){
  let response;try{response=await fetch(current,{...init,redirect:'manual',signal:init.signal||AbortSignal.timeout(30000),headers:{'User-Agent':userAgent,...(init.headers||{})}})}catch(error){throw new Error(`网络请求失败（${current.hostname}）：${error.message}`)}
  if(![301,302,303,307,308].includes(response.status))return {response,url:current};
  const location=response.headers.get('location');if(!location)throw new Error('重定向缺少 Location');
  current=assertPublicUrl(new URL(location,current).href);
 }
 throw new Error('重定向次数过多');
}
const slug=(value)=>String(value||'asset').normalize('NFKC').replace(/[^\p{L}\p{N}._-]+/gu,'-').replace(/^-+|-+$/g,'').slice(0,48)||'asset';
const extOf=(url)=>path.extname(new URL(url).pathname.split('?')[0]).toLowerCase();
const kindFrom=(mime,url)=>{const m=String(mime||'').split(';')[0].trim().toLowerCase();if(m.startsWith('image/'))return 'image';if(m.startsWith('video/'))return 'video';if(m.startsWith('audio/'))return 'audio';return kindByExt[extOf(url)]||null};
const extFrom=(mime,url)=>{const m=String(mime||'').split(';')[0].trim().toLowerCase();return extByMime[m]||(kindByExt[extOf(url)]?extOf(url):null)};

const metaDir=cwd=>{const ctx=path.join(cwd,'skills_producer','context');return existsSync(ctx)?ctx:cwd};
async function loadFound(cwd){try{const value=JSON.parse(await readFile(path.join(metaDir(cwd),'found-assets.json'),'utf8'));return Array.isArray(value)?value:[]}catch{return []}}
async function loadPrefix(cwd){for(const name of ['asset-finder.json','.asset-finder.json']){try{const value=JSON.parse(await readFile(path.join(metaDir(cwd),name),'utf8'));const prefix=String(value?.prefix||'').replace(/\\/g,'/').replace(/^\/+|\/+$/g,'');if(!prefix||prefix.split('/').some(part=>part==='..'||part==='.'))return '';return prefix}catch{}}return ''}
async function saveFound(cwd,record){
 const current=await loadFound(cwd);const next=current.filter(item=>item.relativePath!==record.relativePath);next.push(record);
 await mkdir(metaDir(cwd),{recursive:true});
 await writeFile(path.join(metaDir(cwd),'found-assets.json'),JSON.stringify(next,null,2));
 return record;
}
export async function saveMedia(cwd,{buffer,mime,url,provider='web',kind,title,pageUrl,license,author,query,needId,width,height,ext,iconify,sourceMime}){
 const inferredKind=kind||kindFrom(mime,url);if(!inferredKind)throw new Error('无法判断素材类型：'+(mime||url));
 const finalExt=ext||extFrom(mime,url);if(!finalExt)throw new Error('无法判断素材扩展名：'+(mime||url));
 const hash=createHash('sha256').update(buffer).digest('hex').slice(0,8);
 const prefix=await loadPrefix(cwd);
 const relativePath=path.posix.join(...(prefix?prefix.split('/'):[]),'found',slug(provider),`${slug(title||path.basename(new URL(url).pathname)||'asset')}-${hash}${finalExt}`);
 const file=path.join(cwd,'public/assets',...relativePath.split('/'));
 await mkdir(path.dirname(file),{recursive:true});await writeFile(file,buffer);
 const record={
  relativePath,title:String(title||path.basename(relativePath)),provider,kind:inferredKind,url:String(url),pageUrl:String(pageUrl||''),
  query:String(query||''),needId:needId?String(needId):undefined,author:author?String(author):undefined,
  license:license&&typeof license==='object'?{status:license.status||'pending_review',note:String(license.note||'外部素材：需确认授权与署名')}:{status:'pending_review',note:String(license||'外部素材：需确认授权与署名')},
  width:Number.isFinite(Number(width))?Number(width):undefined,height:Number.isFinite(Number(height))?Number(height):undefined,
  ...(iconify?{iconify:String(iconify)}:{}),...(sourceMime?{sourceMime:String(sourceMime)}:{}),
  size:buffer.length,acquiredAt:new Date().toISOString(),
 };
 return saveFound(cwd,record);
}
async function downloadToFound(cwd,{url,provider,kind,title,pageUrl,license,author,query,needId,width,height,headers,iconify}){
 const {response,finalUrl}=await fetchPublic(url,{headers});
 if(!response.ok)throw new Error(`下载失败：HTTP ${response.status} ${url}`);
 const contentType=response.headers.get('content-type')||'';
 const mime=contentType.split(';')[0].trim().toLowerCase();
 if(/^text\/html/.test(mime))throw new Error('目标是网页 HTML 而不是媒体文件；网页请用 capture 截图或提供直链媒体 URL');
 const len=Number(response.headers.get('content-length')||0);if(len>MAX_BYTES)throw new Error('素材超过 150MB 限制');
 const buffer=Buffer.from(await response.arrayBuffer());if(!buffer.length)throw new Error('下载内容为空');if(buffer.length>MAX_BYTES)throw new Error('素材超过 150MB 限制');
 let resolvedKind=kind||kindFrom(mime,finalUrl.href);let ext=extFrom(mime,finalUrl.href);
 // Iconify's ".svg" URL serves a PNG raster unless SVG is negotiated; ask for the vector original.
 if(provider==='iconify'&&/^image\/svg/.test(mime)===false&&ext===null){ext='.png';resolvedKind=resolvedKind||'image'}
 if(!resolvedKind||!ext)throw new Error(`不支持的媒体类型：${mime||'未知'} ${finalUrl.href}`);
 return saveMedia(cwd,{buffer,mime,url:finalUrl.href,provider:provider||'web',kind:resolvedKind,title,pageUrl:pageUrl||url,license,author,query,needId,width,height,ext,iconify:iconify||candidateIconify({provider,pageUrl,url})});
}
function candidateIconify({provider,pageUrl,url}){
 const match=String(pageUrl||'').match(/icon-sets\.iconify\.design\/([^/]+)\/([^/?#]+)/);
 if(match)return `${match[1]}:${decodeURIComponent(match[2])}`;
 const api=String(url||'').match(/api\.iconify\.design\/([^/]+)\/([^/?#]+)\.(svg|png|webp)/);
 if(api)return `${api[1]}:${decodeURIComponent(api[2])}`;
 return provider==='iconify'?String(pageUrl||''):undefined;
}
const flagsToObj=(argv)=>{const positional=[],flags={};for(let i=0;i<argv.length;i++){const arg=argv[i];if(arg.startsWith('--')){const key=arg.slice(2);const next=argv[i+1];if(next===undefined||next.startsWith('--'))flags[key]=true;else{flags[key]=next;i++}}else positional.push(arg)}return {positional,flags}};

async function searchOpenverse(query,{kind='image',limit=8}={}){
 const type=kind==='audio'?'audio':'images';
 const {response}=await fetchPublic(`https://api.openverse.org/v1/${type}/?q=${encodeURIComponent(query)}&page_size=${Math.min(Number(limit)||8,20)}`,{headers:{Accept:'application/json'}});
 if(!response.ok)throw new Error('Openverse 检索失败：HTTP '+response.status);
 const data=await response.json();
 return (data.results||[]).map((item,index)=>({
  index,id:'openverse:'+item.id,provider:'openverse',kind:type==='audio'?'audio':'image',title:item.title||item.id,
  description:[item.creator,item.source].filter(Boolean).join(' · '),url:item.url,pageUrl:item.foreign_landing_url,previewUrl:item.thumbnail,author:item.creator,
  license:{status:'pending_review',note:`${item.license||'unknown'} ${item.license_version||''}`.trim()+(item.license_url?' · '+item.license_url:'')},
  width:item.width,height:item.height,query,
 }));
}
async function searchPexels(query,{kind='image',limit=8}={}){
 const key=process.env.PEXELS_API_KEY;if(!key)throw new Error('未配置 PEXELS_API_KEY，请改用 openverse 或配置环境变量');
 const per=Math.min(Number(limit)||8,20);
 if(kind==='video'){
  const {response}=await fetchPublic(`https://api.pexels.com/videos/search?query=${encodeURIComponent(query)}&per_page=${per}`,{headers:{Authorization:key}});
  if(!response.ok)throw new Error('Pexels 检索失败：HTTP '+response.status);const data=await response.json();
  return (data.videos||[]).map((video,index)=>{const files=(video.video_files||[]).filter(f=>f.link).sort((a,b)=>(b.height||0)-(a.height||0));const chosen=files.find(f=>(f.height||0)>=1080)||files.find(f=>(f.height||0)>=720)||files[0];return {index,id:'pexels:'+video.id,provider:'pexels',kind:'video',title:`Pexels video ${video.id}`,description:video.user?.name||'',url:chosen?.link,pageUrl:video.url,previewUrl:video.image,author:video.user?.name,license:{status:'pending_review',note:'Pexels License（免署名；遵守 Pexels API 条款）'},width:chosen?.width,height:chosen?.height,query}}).filter(item=>item.url);
 }
 const {response}=await fetchPublic(`https://api.pexels.com/v1/search?query=${encodeURIComponent(query)}&per_page=${per}`,{headers:{Authorization:key}});
 if(!response.ok)throw new Error('Pexels 检索失败：HTTP '+response.status);const data=await response.json();
 return (data.photos||[]).map((photo,index)=>({index,id:'pexels:'+photo.id,provider:'pexels',kind:'image',title:photo.alt||`Pexels photo ${photo.id}`,description:photo.photographer||'',url:photo.src?.original||photo.src?.large2x,pageUrl:photo.url,previewUrl:photo.src?.medium,author:photo.photographer,license:{status:'pending_review',note:'Pexels License（免署名；遵守 Pexels API 条款）'},width:photo.width,height:photo.height,query})).filter(item=>item.url);
}
async function searchPixabay(query,{kind='image',limit=8}={}){
 const key=process.env.PIXABAY_API_KEY;if(!key)throw new Error('未配置 PIXABAY_API_KEY，请改用 openverse 或配置环境变量');
 const per=Math.min(Number(limit)||8,20);
 if(kind==='video'){
  const {response}=await fetchPublic(`https://pixabay.com/api/videos/?key=${encodeURIComponent(key)}&q=${encodeURIComponent(query)}&per_page=${per}&safesearch=true`);
  if(!response.ok)throw new Error('Pixabay 检索失败：HTTP '+response.status);const data=await response.json();
  return (data.hits||[]).map((hit,index)=>{const v=hit.videos?.large||hit.videos?.medium||hit.videos?.small;return {index,id:'pixabay:'+hit.id,provider:'pixabay',kind:'video',title:hit.tags||`Pixabay video ${hit.id}`,description:hit.user||'',url:v?.url,pageUrl:hit.pageURL,previewUrl:hit.picture_id?`https://i.vimeocdn.com/video/${hit.picture_id}_640x360.jpg`:'',author:hit.user,license:{status:'pending_review',note:'Pixabay Content License（免署名；遵守 Pixabay API 条款）'},width:v?.width,height:v?.height,query}}).filter(item=>item.url);
 }
 const {response}=await fetchPublic(`https://pixabay.com/api/?key=${encodeURIComponent(key)}&q=${encodeURIComponent(query)}&image_type=photo&per_page=${per}&safesearch=true`);
 if(!response.ok)throw new Error('Pixabay 检索失败：HTTP '+response.status);const data=await response.json();
 return (data.hits||[]).map((hit,index)=>({index,id:'pixabay:'+hit.id,provider:'pixabay',kind:'image',title:hit.tags||`Pixabay image ${hit.id}`,description:hit.user||'',url:hit.largeImageURL||hit.webformatURL,pageUrl:hit.pageURL,previewUrl:hit.previewURL,author:hit.user,license:{status:'pending_review',note:'Pixabay Content License（免署名；遵守 Pixabay API 条款）'},width:hit.imageWidth,height:hit.imageHeight,query})).filter(item=>item.url);
}
async function searchIconify(query,{limit=12}={}){
 const {response}=await fetchPublic(`https://api.iconify.design/search?query=${encodeURIComponent(query)}&limit=${Math.min(Number(limit)||12,32)}`,{headers:{Accept:'application/json'}});
 if(!response.ok)throw new Error('Iconify 检索失败：HTTP '+response.status);const data=await response.json();
 return (data.icons||[]).map(icon=>{const [prefix,name]=String(icon).split(':');
  return {index,id:'iconify:'+icon,provider:'iconify',kind:'image',title:icon,description:'Iconify 矢量图标/logo',url:`https://api.iconify.design/${prefix}/${name}.svg`,pageUrl:`https://icon-sets.iconify.design/${prefix}/${name}/`,previewUrl:`https://api.iconify.design/${prefix}/${name}.svg`,license:{status:'pending_review',note:`Iconify 图标集 ${prefix}（请核对具体集合授权；品牌 logo 仅作指代使用）`},query};});
}
export async function searchProvider(provider,query,options={}){
 const q=String(query||'').trim();if(!q)throw new Error('检索词不能为空');
 if(provider==='openverse')return searchOpenverse(q,options);
 if(provider==='pexels')return searchPexels(q,options);
 if(provider==='pixabay')return searchPixabay(q,options);
 if(provider==='iconify')return searchIconify(q,options);
 throw new Error('未知检索来源：'+provider+'（可用：openverse、pexels、pixabay、iconify、fetch、capture）');
}
function findChrome(){
 const direct=[process.env.ASSET_CAPTURE_CHROME,process.env.CHROME_PATH,process.env.REMOTION_CHROME_EXECUTABLE,'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','/Applications/Chromium.app/Contents/MacOS/Chromium'].filter(Boolean);
 for(const file of direct)if(existsSync(file))return file;
 const roots=[path.join(os.homedir(),'.codex/skills/video-talkcraft/runtime/node_modules/.remotion/chrome-headless-shell'),path.join(os.homedir(),'.agents/skills/video-talkcraft/runtime/node_modules/.remotion/chrome-headless-shell')];
 const walk=(dir,depth)=>{if(depth<0||!existsSync(dir))return null;let entries;try{entries=readdirSync(dir,{withFileTypes:true})}catch{return null};for(const entry of entries){const full=path.join(dir,entry.name);if(entry.isFile()&&/^chrome-headless-shell$/i.test(entry.name))return full;if(entry.isDirectory()){const found=walk(full,depth-1);if(found)return found}}return null};
 for(const root of roots){const found=walk(root,5);if(found)return found}
 return null;
}
async function capturePage(cwd,{url,name,width=1280,height=1600,query,needId}){
 const parsed=assertPublicUrl(url);const chrome=findChrome();if(!chrome)throw new Error('本机没有可用的 Chrome/Chromium，无法生成真实网页截图；请改用已有截图或手动补充');
 const slugName=slug(name||parsed.hostname);
 const prefix=await loadPrefix(cwd);
 const relativePath=path.posix.join(...(prefix?prefix.split('/'):[]),'found','captures',`${slugName}-${createHash('sha256').update(parsed.href+Date.now()).digest('hex').slice(0,8)}.png`);
 const file=path.join(cwd,'public/assets',...relativePath.split('/'));await mkdir(path.dirname(file),{recursive:true});
 const tmp=await mkdtemp(path.join(os.tmpdir(),'asset-capture-'));
 try{
  const result=spawnSync(chrome,['--headless=new','--disable-gpu','--hide-scrollbars','--disable-background-networking',`--user-data-dir=${tmp}`,`--window-size=${Number(width)||1280},${Number(height)||1600}`,'--virtual-time-budget=6000',`--screenshot=${file}`,parsed.href],{timeout:45000,encoding:'utf8'});
  if(result.error)throw new Error('浏览器启动失败：'+result.error.message);
  if(!existsSync(file))throw new Error('页面截图未生成：'+(result.stderr||'未知错误').slice(0,400));
  const info=await stat(file);if(!info.size)throw new Error('页面截图为空文件');
  const record={relativePath,title:name||parsed.href,provider:'capture',kind:'image',url:parsed.href,pageUrl:parsed.href,query:String(query||''),needId:needId?String(needId):undefined,license:{status:'pending_review',note:'公开网页截图（Chrome headless）：需确认页面内容、商标与截图使用范围'},width:Number(width)||1280,height:Number(height)||1600,size:info.size,acquiredAt:new Date().toISOString()};
  return saveFound(cwd,record);
 }finally{await rm(tmp,{recursive:true,force:true}).catch(()=>{})}
}
const usage=`asset-finder.mjs — 在任务工作目录中检索并下载公开素材到 public/assets/found/

用法：
  node asset-finder.mjs search openverse "data center" --kind image --limit 8 [--out candidates.json]
  node asset-finder.mjs search iconify "x logo" --limit 8 [--out icons.json]
  node asset-finder.mjs search pexels "team collaboration" --kind video --limit 6   # 需 PEXELS_API_KEY
  node asset-finder.mjs search pixabay "office paper" --kind image --limit 6         # 需 PIXABAY_API_KEY
  node asset-finder.mjs acquire openverse --candidate-file candidates.json --indices 0,2 --need n1
  node asset-finder.mjs fetch --url https://example.com/poster.png --name poster --need n2 --license "来源与授权说明"
  node asset-finder.mjs capture https://example.com/docs --name docs --need n3

说明：
  - 只允许公开 http/https 媒体地址；拒绝本机/内网地址和 HTML 伪装媒体。
  - 下载文件写入项目的上传目录前缀下（public/assets/<上传目录>/found/...，没有上传目录时是 public/assets/found/...），实际相对路径以返回的 relativePath 为准；同时在 found-assets.json 记录来源、页面地址、检索词、命中需求与授权备注。
  - 在方案/分镜中直接用工具返回的 relativePath（位于上传目录下的 found/...）引用；平台会在阶段结束后自动收录到项目素材库。
  - 找不到或工具不可用时如实报告并降级，禁止伪造截图或素材。`;

export async function main(argv=process.argv.slice(2),cwd=process.cwd()){
 if(!argv.length||argv.includes('--help')||argv.includes('-h')){console.log(usage);return}
 const {positional,flags}=flagsToObj(argv);
 const command=positional[0];
 if(command==='search'){
  const provider=positional[1],query=flags.query||positional.slice(2).join(' ');
  const candidates=await searchProvider(provider,query,{kind:flags.kind||'image',limit:flags.limit||8});
  if(flags.out){await writeFile(path.resolve(cwd,String(flags.out)),JSON.stringify(candidates,null,2));console.log(JSON.stringify({ok:true,provider,query,count:candidates.length,candidatesFile:flags.out,candidates:candidates.map(c=>({index:c.index,id:c.id,kind:c.kind,title:c.title,previewUrl:c.previewUrl,url:c.url,license:c.license?.note,width:c.width,height:c.height}))},null,2))}
  else console.log(JSON.stringify(candidates,null,2));
  return;
 }
 if(command==='acquire'){
  const provider=positional[1];const file=flags['candidate-file']||flags.file;if(!file)throw new Error('缺少 --candidate-file');
  const candidates=JSON.parse(await readFile(path.resolve(cwd,String(file)),'utf8'));if(!Array.isArray(candidates))throw new Error('候选题录文件必须是 JSON 数组');
  const raw=flags.indices??flags.index??'0';const indices=String(raw).split(',').map(value=>Number(value.trim())).filter(Number.isInteger);
  const saved=[];for(const index of indices){const candidate=candidates.find(item=>Number(item.index)===index)||candidates[index];if(!candidate)throw new Error('候选索引不存在：'+index);
   if(candidate.provider&&provider&&candidate.provider!==provider)throw new Error(`候选来源 ${candidate.provider} 与 --provider ${provider} 不一致`);
   const iconId=String(candidate.id||'').startsWith('iconify:')?String(candidate.id).slice('iconify:'.length):undefined;
   // Icons are saved as the icon set's own SVG (vector); a PNG thumbnail is never preferred.
   const url=iconId?`https://api.iconify.design/${iconId.replace(':','/')}.svg`:candidate.url;
   saved.push(await downloadToFound(cwd,{url,provider:candidate.provider||provider,kind:candidate.kind,title:candidate.title||path.basename(new URL(candidate.url).pathname),pageUrl:candidate.pageUrl,license:candidate.license,author:candidate.author,query:candidate.query||flags.query,needId:flags.need,width:candidate.width,height:candidate.height,iconify:iconId,headers:iconId?{Accept:'image/svg+xml'}:undefined}));
  }
  console.log(JSON.stringify({ok:true,saved},null,2));return;
 }
 if(command==='fetch'){
  if(!flags.url)throw new Error('缺少 --url');
  const name=flags.name||path.basename(new URL(flags.url).pathname)||'asset';
  const record=await downloadToFound(cwd,{url:flags.url,provider:flags.provider||'web',kind:flags.kind,title:name,pageUrl:flags['page-url']||flags.pageUrl,license:flags.license||'公开直链素材：需确认授权与署名',author:flags.author,query:flags.query,needId:flags.need});
  console.log(JSON.stringify({ok:true,saved:[record]},null,2));return;
 }
 if(command==='capture'){
  const url=flags.url||positional[1];if(!url)throw new Error('缺少网页 URL');
  const record=await capturePage(cwd,{url,name:flags.name||positional[2]||new URL(url).hostname,width:flags.width,height:flags.height,query:flags.query,needId:flags.need});
  console.log(JSON.stringify({ok:true,saved:[record]},null,2));return;
 }
 throw new Error('未知命令：'+command+'。运行 --help 查看用法');
}
if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){
 main().catch(error=>{console.error(JSON.stringify({ok:false,error:error.message}));process.exit(1)});
}
