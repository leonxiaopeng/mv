import {existsSync} from 'node:fs';
import {copyFile,mkdir,mkdtemp,rm,stat,writeFile} from 'node:fs/promises';
import {readFileSync,statSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {bestProvenance,fontFamilyOf} from './manager.ts';
import {probeMedia} from '../assets/analyzer.ts';
import {run} from '../agents/process.ts';
import type {LibrarySource} from '../../../../packages/shared/src/types.ts';

// The shared material cache. Everything a project discovers while creating —
// logos/icons fetched from the web, screenshots, CC images and audio, fonts,
// bgm and SFX copied into the project — is mirrored here, once, by content
// hash. Projects reference it instead of re-searching the web, and the Agent
// receives a compact index of it at the start of every task.
export function libraryDirFor(root:string){return path.join(path.resolve(root),'cache')}
export function libraryIndexPath(root:string){return path.join(libraryDirFor(root),'index.json')}
export function libraryFontsDir(root:string){return path.join(libraryDirFor(root),'fonts')}

const safeName=(value:string)=>String(value||'font').normalize('NFKC').replace(/[^\p{L}\p{N}._-]+/gu,'-').replace(/^-+|-+$/g,'').slice(0,80)||'font';
const normalizeRel=(value:any)=>String(value||'').replace(/\\/g,'/').replace(/^\.?\//,'');
const hashString=(value:any)=>JSON.stringify(value);

/** Extract the Iconify prefix (icon set) from a provenance URL. */
export function iconSetOf(provenance:any){
 if(provenance?.iconify)return String(provenance.iconify).split(':')[0];
 const url=String(provenance?.pageUrl||provenance?.sourceUrl||'');
 const match=url.match(/icon-sets\.iconify\.design\/([^/]+)\//);
 return match?match[1]:null;
}

async function fetchIconifySvg(provenance:any){
 const iconify=String(provenance?.iconify||'');
 if(!/^[a-z0-9-]+:[a-z0-9-]+$/i.test(iconify))return null;
 const [prefix,name]=iconify.split(':');
 const response=await fetch(`https://api.iconify.design/${prefix}/${name}.svg`,{headers:{'User-Agent':'AI-Video-Studio/1'},signal:AbortSignal.timeout(8000)}).catch(()=>null);
 if(!response?.ok)return null;
 const text=await response.text();
 return /^<svg[\s>]/i.test(text.trim())?text:null;
}

/** Rasterise an SVG with whichever local converter exists (rsvg-convert,
 *  then qlmanage on macOS). ffmpeg in this runtime has no SVG decoder. */
async function renderSvgRaster(svgFile:string,width:number,height:number,output:string){
 const size=Math.max(16,Math.min(2048,Math.round(width||1024)));
 try{await run('rsvg-convert',['-w',String(size),'-h',String(size),'-o',output,svgFile],{timeout:30000});if(existsSync(output)&&(await stat(output)).size>0)return}catch{}
 try{const dir=path.dirname(output),base=path.basename(svgFile);const tmp=await mkdtemp(path.join(os.tmpdir(),'lib-svg-'));await run('qlmanage',['-t','-s',String(size),'-o',tmp,svgFile],{timeout:30000});const produced=path.join(tmp,base+'.png');if(existsSync(produced)){await copyFile(produced,output);await rm(tmp,{recursive:true,force:true})}}catch{}
 void output;
}
// —— 字体 ——
export const fontCssFormat=(ext:string)=>ext==='woff2'?'woff2':ext==='woff'?'woff':ext==='otf'?'opentype':'truetype';
async function convertToWoff2(input:string,output:string){
 try{await run('fonttools',['ttLib.woff2','compress',input,'-o',output],{timeout:45000});if(existsSync(output)&&(await stat(output)).size>0)return true}catch{}
 return false;
}
/** Weight/style hints from a font file name (…-Regular.ttf, …-Bold.otf, …_600.woff2). */
export function fontWeightStyleOf(file:string){
 const base=path.basename(file,path.extname(file)).toLowerCase();
 const style=/italic|oblique/.test(base)?'italic':'normal';
 let weight='400';
 if(/thin|hairline/.test(base))weight='100';
 else if(/extralight|ultralight/.test(base))weight='200';
 else if(/light/.test(base))weight='300';
 else if(/semibold|demibold|demi|medium/.test(base))weight=/medium/.test(base)?'500':'600';
 else if(/extrabold|ultrabold|heavy|black/.test(base))weight='900';
 else if(/bold/.test(base))weight='700';
 else {const numeric=base.match(/[-_]([1-9]00)(?:[_.-]|$)/);if(numeric)weight=numeric[1]}
 // Variable fonts cover all weights; keep 400 as the default face.
 if(/variable|-vf\b|\[wght\]/.test(base))weight='400';
 return {weight,style};
}
/** Turn a font record into a reusable one: a compressed copy (woff2 when a
 *  converter is available) plus a ready-to-paste @font-face rule. */
export async function prepareFontAsset({library,asset}:{library:any;asset:any}){
 try{
  const file=await library.filePath(asset);
  const family=asset.metadata?.family||fontFamilyOf(asset.title||file);
  // Prefer the original name: cache files are named by content hash.
  const nameHint=String((asset.sources||[]).find((source:LibrarySource)=>source.relativePath)?.relativePath||asset.title||file);
  const {weight,style}=asset.metadata?.weight&&asset.metadata?.style&&asset.css?{weight:asset.metadata.weight,style:asset.metadata.style}:fontWeightStyleOf(nameHint);
  const cacheDir=path.join(library.root,'files');
  await mkdir(cacheDir,{recursive:true});
  const ext=path.extname(file).toLowerCase();
  let cacheFile=file,cacheFormat=ext.slice(1);
  const woff2=path.join(cacheDir,`${asset.sha256}.woff2`);
  // Only try the converter when no compressed copy exists yet.
  if(ext!=='.woff2'&&!existsSync(woff2))await convertToWoff2(file,woff2).catch(()=>false);
  if(existsSync(woff2)){cacheFile=woff2;cacheFormat='woff2'}
  const rel=cacheFile.startsWith(library.root+path.sep)?path.relative(library.root,cacheFile).split(path.sep).join('/'):asset.file;
  asset.metadata={...asset.metadata,family,weight,style,cache:{file:rel,format:cacheFormat}};
  asset.css=`@font-face{font-family:"${family}";src:url("${rel}") format("${fontCssFormat(cacheFormat)}");font-weight:${weight};font-style:${style};font-display:swap}`;
  asset.updatedAt=new Date().toISOString();
  library.store.libraryAsset(asset);
 }catch{}
}

// —— 图标优先取 SVG 原图 ——
/**
 * When a PNG came from an Iconify icon set, fetch the provider's real SVG
 * (vector, transparent) and make it the preferred copy of the same picture.
 * Falls back to the raster when the network is unavailable.
 */
export async function upgradeIconSource({library,record}:{library:any;record:any}){
 if(!record||record.kind!=='image'||record.mime==='image/svg+xml')return null;
 const provenance=record.provenance;
 const iconSet=iconSetOf(provenance);
 if(!provenance?.iconify||!iconSet)return null;
 if(record.svgUpgrade?.set===iconSet||record.metadata?.rasterOnly?.set===iconSet)return null;
 const svg=await fetchIconifySvg(provenance).catch(()=>null);
 if(!svg){
  // Icon sets without a vector: remember it so it is not re-fetched each stage.
  record.metadata={...record.metadata,rasterOnly:{set:iconSet,at:new Date().toISOString()}};
  record.updatedAt=new Date().toISOString();library.store.libraryAsset(record);
  return null;
 }
 const svgRecord=await finalizeSvgAsset({library,svg,title:record.title,description:record.description,tags:record.tags,provenance,license:record.license,status:'candidate',width:Number(provenance.width||record.width)||null,height:Number(provenance.height||record.height)||null});
 markUpgradedRaster({library,record,svgRecord,set:iconSet});
 return makePngPrimary({library,svgRecord});
}

/** Record an SVG as a `vector` asset record (same picture as the raster):
 *  render transparent PNG rasters from the SVG under rasterDir and store it. */
export async function finalizeSvgAsset({library,svg,title,description,tags,provenance,license,status='candidate',width,height,keepRecord,shaOverride}:{library:any;svg:string;title:string;description?:string;tags?:string[];provenance:any;license:any;status?:string;width?:number|null;height?:number|null;keepRecord?:any;shaOverride?:string}){
 const cacheDir=path.join(library.root,'files');
 await mkdir(cacheDir,{recursive:true});
 const sha=shaOverride||createHash('sha256').update(svg).digest('hex');
 const svgFile=path.join(cacheDir,`${sha}.svg`);
 await writeFile(svgFile,svg);
 let record=keepRecord||library.store.findLibraryBySha(sha);
 const now=new Date().toISOString();
 if(!record){
  record={id:'lib_'+randomUUID(),sha256:sha,kind:'image',title,description:description||'',tags:[...new Set(['矢量',...(tags||[])])],status:licenseStatus(status),license:license||{status:'pending_review',note:'外部素材：需确认授权'},file:`files/${sha}.svg`,size:Buffer.byteLength(svg),mime:'image/svg+xml',metadata:{vector:true},sources:[{...pickSource({origin:'provider',provider:provenance?.provider,url:provenance?.sourceUrl||provenance?.pageUrl,pageUrl:provenance?.pageUrl,query:provenance?.query,author:provenance?.author,needId:provenance?.needId,projectId:provenance?.projectId,projectTitle:provenance?.projectTitle,relativePath:provenance?.relativePath}),at:now}],usageCount:0,createdAt:now,updatedAt:now};
 }else{
  record.mime='image/svg+xml';record.size=Buffer.byteLength(svg);record.metadata={...(record.metadata||{}),vector:true};
 }
 record.provenance={...(record.provenance||{}),...pickSource(provenance),sourceUrl:provenance.sourceUrl||provenance.pageUrl,mime:'image/svg+xml',relativePath:undefined};
 const rasterDir=path.join(cacheDir,sha.slice(0,2));await mkdir(rasterDir,{recursive:true});
 const rasters:any={};
 const w=width||1024,h=height||1024;
 try{const target=path.join(rasterDir,`${sha}.png`);await renderSvgRaster(svgFile,w,h,target);if(existsSync(target)&&(await stat(target)).size>0)rasters.png=`files/${sha.slice(0,2)}/${sha}.png`}catch{}
 record.metadata={...record.metadata,rasters};
 if(width&&height){record.width=width;record.height=height}
 record.quality={...(record.quality||{}),width:width||null,height:height||null,vector:true,transparent:true};
 record.updatedAt=now;
 refreshBestCopy(record);library.store.libraryAsset(record);
 return record;
}
function licenseStatus(status:string){return ['candidate','approved','rejected'].includes(status)?status:'candidate'}
const pickSource=(input:any={})=>{const out:any={};for(const key of ['origin','provider','url','pageUrl','query','author','needId','projectId','projectTitle','relativePath','iconify'])if(input[key]!==undefined&&input[key]!==null&&input[key]!=='')out[key]=input[key];return out};

/** The PNG copy of an icon was upgraded to the provider's SVG: keep the PNG
 *  record as a fallback, pointing at the vector record as the best copy. */
export function markUpgradedRaster({library,record,svgRecord,set}:{library:any;record:any;svgRecord:any;set:string}){
 record.quality={...(record.quality||{}),width:record.width||null,height:record.height||null,vector:false,best:bestCopyOf(svgRecord)};
 record.svgUpgrade={id:svgRecord.id,set,at:new Date().toISOString()};
 record.updatedAt=new Date().toISOString();
 library.store.libraryAsset(record);
 return record;
}

function bestCopyOf(asset:any){
 const provenance=asset.provenance||{};
 const width=asset.quality?.width??asset.width??null,height=asset.quality?.height??asset.height??null;
 const best:any={id:asset.id,sha256:asset.sha256,kind:asset.kind,mime:asset.mime,title:asset.title,width,height,status:asset.status};
 // A raster preview rendered from the vector original *is* the vector copy.
 if(asset.metadata?.sourcedSvg)best.mime='image/svg+xml';
 if(asset.metadata?.sourcedSvg)best.sourcedSvg=asset.metadata.sourcedSvg;
 if(asset.kind==='font'){
  best.family=asset.metadata?.family||fontFamilyOf(asset.title);
  best.css=asset.css;best.weight=asset.metadata?.weight;best.style=asset.metadata?.style;
  best.cacheFile=asset.metadata?.cache?.file;best.cacheFormat=asset.metadata?.cache?.format;
 }
 const source:any={};
 for(const key of ['provider','sourceUrl','pageUrl','query','author','iconify','license','needId'])if(provenance[key]!==undefined&&provenance[key]!=='')source[key]=provenance[key];
 if(Object.keys(source).length)best.source=source;
 return best;
}

/** Recompute `quality.best` on a record (called after license/title/status edits). */
export function refreshBestCopy(asset:any){
 const best=bestCopyOf(asset);
 asset.quality={...(asset.quality||{}),best};
 return asset;
}

/** Pick the best record among same-picture records sharing a (provider, url)
 *  key: a vector-sourced PNG preview (fromSvg) beats everything, then SVG >
 *  WebP/PNG > JPEG, then larger dimensions, then approved. */
export const rankOf=(asset:any)=>{
 let score=0;
 if(asset.metadata?.sourcedSvg)score+=1500;
 else if(asset.mime==='image/svg+xml')score+=1000;else if(asset.mime==='image/webp')score+=400;else if(asset.mime==='image/png')score+=300;else if(asset.mime==='image/gif')score+=200;else score+=100;
 score+=Math.min(100,Math.log2(Math.max(1,Number(asset.quality?.width||asset.width)||1))*5);
 if(asset.status==='approved')score+=50;
 return score;
};
export function storeKeyFor(provenance:any){
 return [provenance?.provider||'',provenance?.sourceUrl||provenance?.pageUrl||provenance?.url||provenance?.relativePath||''].join('|');
}

/** After any ingest: group records that describe the same online resource and
 *  let each point at the best copy (SVG over raster, PNG over JPEG). */
export function syncBestCopies(library:any){
 const assets:any[]=library.store.libraryAssets();
 const groups=new Map<string,any[]>();
 for(const asset of assets){
  const key=storeKeyFor(asset.provenance);
  if(!key||key==='|')continue;
  const list=groups.get(key)||[];list.push(asset);groups.set(key,list);
 }
 const changed=new Set<string>();
 for(const list of groups.values()){
  if(list.length<2)continue;
  const best=[...list].sort((a,b)=>rankOf(b)-rankOf(a))[0];
  for(const asset of list){
   const previous=hashString(asset.quality?.best||null);
   refreshBestCopy(asset);
   if(hashString(asset.quality.best)!==previous){asset.updatedAt=new Date().toISOString();library.store.libraryAsset(asset);changed.add(asset.id)}
  }
 }
 return changed;
}

/** Push a project's uploaded material into the shared library cache. */
export async function ingestProjectIntoLibraries({library,project,projectDir,uploadsRoot,onLog=()=>{}}:{library:any;project:any;projectDir:string;uploadsRoot:string;onLog?:(text:string)=>void}){
 if(!library)return {added:0,deduplicated:0};
 let added=0,deduplicated=0;
 const folder=String(project.sourceFolder||project.id);
 for(const dir of [path.join(uploadsRoot,...folder.split('/'),'found'),path.join(projectDir,'assets'),path.join(projectDir,'audio'),path.join(projectDir,'remotion','public','sfx'),path.join(projectDir,'remotion','public','fonts'),path.join(projectDir,'public','fonts'),path.join(projectDir,'public','sfx'),path.join(projectDir,'public','audio'),path.join(projectDir,'public','music')]){
  if(!existsSync(dir))continue;
  try{
   const result=await library.ingestDirectory({dir,allowedRoot:dir,origin:'upload',projectId:project.id,projectTitle:project.title,store:'library',tags:['项目素材'],maxFiles:400});
   added+=result.added.length;deduplicated+=result.deduplicated.length;
  }catch(error:any){onLog(`\n[素材库] 共享缓存收录失败（不影响项目）：${error.message}\n`)}
 }
 return {added,deduplicated};
}

export async function enrichLibrary({library}:{library:any}){
 const assets:any[]=library.store.libraryAssets();
 const bySha=new Map<string,any[]>();
 for(const asset of assets){const list=bySha.get(asset.sha256)||[];list.push(asset);bySha.set(asset.sha256,list)}
 for(const asset of assets){
  const candidates=bySha.get(asset.sha256)||[];
  const best=bestProvenance(candidates.filter((item:any)=>item.provenance));
  if(best){const previous=asset.provenance||{};const merged={...previous,...best};if(hashString(merged)!==hashString(previous)){asset.provenance=merged;refreshBestCopy(asset);asset.updatedAt=new Date().toISOString();library.store.libraryAsset(asset)}}
 }
 syncBestCopies(library);
}

/** Build library/cache/index.json for Agents and copy font files there. */
export async function writeLibraryIndex({library,root}:{library:any;root:string}){
 const index=library.indexEntries({limit:120,statuses:['approved','candidate']});
 // Records that came through a provider or were promoted keep the best copy
 // pointer fresh even when no stage ran between two reads.
 syncBestCopies(library);
 const fontsDir=libraryFontsDir(root);
 await mkdir(fontsDir,{recursive:true});
 const fonts:any[]=[];
 for(const entry of index.entries){
  const asset=library.store.getLibraryAsset(entry.id);
  if(!asset||asset.kind!=='font')continue;
  const family=asset.metadata?.family||fontFamilyOf(asset.title);
  const ext=path.extname(asset.file)||'.ttf';
  const local=`cache/fonts/${safeName(family)}${ext}`;
  try{await copyFile(await library.filePath(asset),path.join(fontsDir,safeName(family)+ext))}catch{continue}
  const cacheFile=asset.metadata?.cache?.file?`cache/${asset.metadata.cache.file}`:local;
  const format=asset.metadata?.cache?.format||ext.slice(1);
  entry.font={family,weight:String(asset.metadata?.weight||'400'),style:String(asset.metadata?.style||'normal'),file:local,woff2:format==='woff2'?cacheFile:undefined};
  entry.css=`@font-face{font-family:"${family}";src:url("${local}") format("${fontCssFormat(ext.slice(1))}")${format==='woff2'&&format!==ext.slice(1)?`,url("${cacheFile}") format("woff2")`:''};font-weight:${entry.font.weight};font-style:${entry.font.style}}`;
  fonts.push({id:asset.id,family,weight:entry.font.weight,style:entry.font.style,file:local,woff2:entry.font.woff2,status:asset.status,license:asset.license?.note});
 }
 index.fonts=fonts;
 index.usage='这是平台历次项目积累的公共素材库索引（approved=用户已审核优先用，candidate=待审核可参考）。先在这里检索 logo/图片/音效/字体，找不到再联网检索（skills_producer/context/asset-finder.mjs）。source.sourceUrl 是原图地址（例如 Iconify 的 SVG），source.pageUrl 是页面；需要更高质量版本时用 asset-finder.mjs fetch 重新下载。图片若带 bestCopyId，表示同一素材还有格式更好的副本。字体：cache/fonts/ 下有真实字体文件（相对平台数据目录），把需要的 ttf/otf 复制到项目 public/fonts/ 后，用 fonts[].css 中的 @font-face 规则引用（把 url 改成 public/fonts/<文件名>）。';
 await writeFile(libraryIndexPath(root),JSON.stringify(index,null,2));
 return index;
}

/** One 480px thumbnail for each image record that has none yet. */
export async function renderLibraryThumbnails({library,records}:{library:any;records:any[]}){
 const dir=path.join(library.root,'thumbs');await mkdir(dir,{recursive:true});
 for(const record of records){
  if(!record||record.kind!=='image'||record.thumbnail)continue;
  // A thumbnail that failed once (corrupt bytes, unsupported format) is not
  // retried for an hour.
  if(record.thumbnailError&&Date.now()-Date.parse(record.thumbnailError)<3600_000)continue;
  try{
   let file=await library.filePath(record);
   if(record.mime==='image/svg+xml'){
    // ffmpeg cannot decode SVG: use the PNG preview rendered from this SVG.
    const raster=record.metadata?.rasters?.png;
    if(raster&&existsSync(path.join(library.root,...raster.split('/'))))file=path.join(library.root,...raster.split('/'));
    else{const tmp=await mkdtemp(path.join(os.tmpdir(),'lib-thumb-'));const rendered=path.join(tmp,'r.png');await renderSvgRaster(file,480,480,rendered);if(!existsSync(rendered)){await rm(tmp,{recursive:true,force:true});continue}file=rendered}
   }
   const target=path.join(dir,`${record.sha256}.jpg`);
   await run('ffmpeg',['-y','-v','error','-i',file,'-vf','format=rgba,scale=480:-2:force_original_aspect_ratio=decrease,format=rgb24','-frames:v','1','-q:v','4',target],{timeout:30000});
   if(!(await stat(target)).size)throw new Error('empty thumbnail');
   record.thumbnail=`thumbs/${record.sha256}.jpg`;
   delete record.thumbnailError;
   const probe=await probeMedia(target).catch(()=>null);
   if(probe?.width)record.thumbnailWidth=probe.width;
   if(probe?.height)record.thumbnailHeight=probe.height;
   record.updatedAt=new Date().toISOString();
   library.store.libraryAsset(record);
  }catch{record.thumbnailError=new Date().toISOString();library.store.libraryAsset(record)}
 }
}

/** Make the transparent PNG rasterised from a vector SVG the visible copy:
 *  ffmpeg cannot show SVG, so the SVG stays the vector source and the PNG is
 *  the preview image. */
export function makePngPrimary({library,svgRecord}:{library:any;svgRecord:any}){
 const raster=svgRecord.metadata?.rasters?.png;
 if(!raster)return svgRecord;
 let png=library.store.libraryAssets().find((item:any)=>item.file===raster);
 const now=new Date().toISOString();
 const svgFile=path.join(library.root,svgRecord.file);
 const rasterFile=path.join(library.root,...raster.split('/'));
 if(!png&&existsSync(rasterFile)){
  const size=(statSync(rasterFile)).size;
  // The rendered PNG is not the SVG's bytes: give it its own content hash.
  png={id:'lib_'+randomUUID(),sha256:createHash('sha256').update(readFileSync(rasterFile)).digest('hex'),kind:'image',title:svgRecord.title,description:svgRecord.description||'',tags:svgRecord.tags||[],status:svgRecord.status,license:svgRecord.license,file:raster,size,mime:'image/png',metadata:{vector:false,fromSvg:svgRecord.id},sources:[{origin:'provider',at:now,provider:svgRecord.provenance?.provider,url:svgRecord.provenance?.sourceUrl,pageUrl:svgRecord.provenance?.pageUrl}],usageCount:0,createdAt:now,updatedAt:now};
  library.store.libraryAsset(png);
 }
 if(!png)return svgRecord;
 png.provenance={...svgRecord.provenance,mime:'image/png',vector:false,relativePath:undefined};
 png.metadata={...(png.metadata||{}),vector:false,sourcedSvg:{id:svgRecord.id,file:svgRecord.file,sha256:svgRecord.sha256,mime:'image/svg+xml'}};
 if(svgRecord.width){png.width=svgRecord.width}
 if(svgRecord.height){png.height=svgRecord.height}
 png.quality={...(png.quality||{}),width:svgRecord.width||null,height:svgRecord.height||null,vector:true,transparent:true,sourcedSvg:{id:svgRecord.id,file:svgRecord.file,sha256:svgRecord.sha256}};
 svgRecord.vectorOf=png.id;
 svgRecord.quality={...(svgRecord.quality||{}),width:svgRecord.width||null,height:svgRecord.height||null,vector:true,transparent:true};
 svgRecord.provenance={...svgRecord.provenance,mime:'image/svg+xml',vector:true};
 svgRecord.updatedAt=now;png.updatedAt=now;
 library.store.libraryAsset(svgRecord);
 refreshBestCopy(png);refreshBestCopy(svgRecord);
 library.store.libraryAsset(png);library.store.libraryAsset(svgRecord);
 void svgFile;
 return png;
}
export const __test={bestCopyOf};
/** Derived work shared by stage-end absorption and plan/keyframes sync:
 *  provenance merge, font CSS/woff2, SVG originals for icons, best-copy
 *  pointers and thumbnails. Never touches workflow state. */
export async function refreshLibraryDerived({library,upgradeIcons=false}:{library:any;upgradeIcons?:boolean}){
 await enrichLibrary({library});
 for(const asset of library.store.libraryAssets())if(asset.kind==='font'&&!asset.metadata?.cache)await prepareFontAsset({library,asset});
 if(upgradeIcons){
  const iconCandidates=(await library.store.libraryAssets()).filter((asset:any)=>{
   if(asset.kind!=='image'||!asset.provenance?.iconify||asset.mime==='image/svg+xml'||asset.svgUpgrade?.set)return false;
   const set=iconSetOf(asset.provenance)||'';
   // Icon sets known to have no vector are never retried.
   return !(asset.metadata?.rasterOnly?.set===set&&!asset.sources?.some((source:any)=>source.vectorSource));
  }).slice(0,16);
  for(const record of iconCandidates)await upgradeIconSource({library,record}).catch(()=>null);
 }
 syncBestCopies(library);
 // Thumbnails only for material found on the web / reused from the library;
 // project-generated pictures are not what the library page is for browsing
 // first (and there can be hundreds of frame exports).
 const needThumb=(await library.store.libraryAssets()).filter((asset:any)=>asset.kind==='image'&&!asset.thumbnail&&!asset.thumbnailError&&asset.provenance?.provider&&['iconify','openverse','pexels','pixabay','web','capture','library'].includes(asset.provenance.provider)).slice(0,upgradeIcons?40:12);
 if(needThumb.length)await renderLibraryThumbnails({library,records:needThumb});
}

/**
 * After a stage finishes, absorb everything creative it produced or found:
 *  - upload-directory found/ assets with provider/url/query/license;
 *  - workspace output (images/video/audio/sfx/fonts), with keyframe sheets and
 *    QA stills archived as working drawings instead of reusable material;
 *  - fonts and audio the project folder now holds (remotion/public/sfx, …).
 * Workspace-origin sources get `sourceFile` so later tasks can reuse them.
 */
export async function absorbStageIntoLibrary({library,project,cwd,projectDir,uploadsRoot,job,artifactManifest,onLog=()=>{}}:{library:any;project:any;cwd:string;projectDir:string;uploadsRoot:string;job:any;artifactManifest?:any;onLog?:(text:string)=>void}){
 if(!library)return null;
 const summary:any={added:0,deduplicated:0,fonts:0,found:0,errors:0};
 const stageConfig=project.config?.[job.stage]||project.config?.production||{};
 const provenance=project.revisions?.[job.stage]?.provenance||{};
 const projectSource={projectId:project.id,projectTitle:project.title,jobId:job.id,stage:job.stage,sceneId:job.sceneId,agentId:provenance.agentId||stageConfig.agent,skillId:provenance.skillId||stageConfig.skill};
 try{
  const workspace=await library.ingestWorkspace({cwd,project,job,artifactManifest});
  summary.added+=workspace.added.length;summary.deduplicated+=workspace.deduplicated.length;summary.errors+=workspace.errors.length;
  const workspaceFiles=new Map<string,string>();
  for(const asset of [...workspace.added,...workspace.deduplicated]){
   const rel=asset.sources?.at(-1)?.relativePath;
   if(rel)workspaceFiles.set(asset.id,path.join(cwd,...normalizeRel(rel).split('/')));
  }
  const found=await ingestFoundIntoLibraries({library,project,cwd,projectDir,uploadsRoot,job,projectSource,onLog});
  summary.found+=found.length;
  // Production folders an Agent writes after checkout/curl: fonts, sfx, bgm
  // and any media the Skill copies into public/. Explicit subdirectories only
  // (new skills may add folders), never remotion/src or node_modules.
  let localCount=0;
  // The user's upload folder is no longer reachable from a task workspace on
  // its own: found/ assets and the project's fonts/audio are collected from
  // the upload root first (their relative paths keep the upload-folder prefix).
  const uploadFolder=path.join(uploadsRoot,...String(project.sourceFolder||project.id).split('/'));
  for(const sub of ['found','fonts','audio','music','sfx','images','style']){
   const dir=path.join(uploadFolder,...sub.split('/'));
   if(!existsSync(dir))continue;
   const result=await library.ingestDirectory({dir,allowedRoot:uploadsRoot,origin:'upload',projectId:project.id,projectTitle:project.title,store:'library',tags:['项目素材'],maxFiles:200});
   summary.added+=result.added.length;summary.deduplicated+=result.deduplicated.length;
   for(const asset of [...result.added,...result.deduplicated])if(asset.kind==='font')summary.fonts++;
  }
  // Font files are also collected from any "fonts" folder under the upload root.
  for(const sub of ['fonts','images/fonts','style/fonts']){
   const dir=path.join(uploadFolder,...sub.split('/'));
   if(!existsSync(dir))continue;
   const result=await library.ingestDirectory({dir,allowedRoot:uploadsRoot,origin:'upload',projectId:project.id,projectTitle:project.title,store:'library',tags:['项目素材'],maxFiles:100});
   summary.added+=result.added.length;summary.deduplicated+=result.deduplicated.length;
   for(const asset of [...result.added,...result.deduplicated])if(asset.kind==='font')summary.fonts++;
  }
  for(const sub of ['public/fonts','public/assets/sfx','public/assets/audio','public/assets/music','public/sfx','public/audio','public/music','public/assets/images','public/assets/logos','public/assets/library','assets','audio','fonts']){
   const dir=path.join(projectDir,...sub.split('/'));
   if(!existsSync(dir))continue;
   const result=await library.ingestDirectory({dir,allowedRoot:projectDir,origin:'upload',projectId:project.id,projectTitle:project.title,store:'project_dir',tags:['项目素材'],source:projectSource,maxFiles:200});
   summary.added+=result.added.length;summary.deduplicated+=result.deduplicated.length;
   for(const asset of [...result.added,...result.deduplicated])if(asset.kind==='font')summary.fonts++;
   localCount+=result.added.length;
  }
  void localCount;
  const all:any[]=library.store.libraryAssets();
  for(const asset of all){
   const sources:LibrarySource[]=asset.sources||[];
   let changed=false;
   for(const source of sources){
    if(source.store==='workspace'&&source.jobId===job.id&&source.relativePath&&!source.sourceFile){
     const file=workspaceFiles.get(asset.id)||path.join(cwd,...normalizeRel(source.relativePath).split('/'));
     if(existsSync(file)){source.sourceFile=file;changed=true}
    }
   }
   if(changed){asset.updatedAt=new Date().toISOString();library.store.libraryAsset(asset)}
  }
  // Prefer the provider's vector original for icons that arrived as raster.
  await refreshLibraryDerived({library,upgradeIcons:true});
  if(summary.added||summary.deduplicated||summary.fonts||summary.found)onLog(`\n[素材库] 本次收录：新增 ${summary.added}，去重合并 ${summary.deduplicated}，检索素材 ${summary.found}，字体记录 ${summary.fonts}\n`);
 }catch(error:any){summary.errors++;onLog(`\n[素材库] 入库失败（不影响项目）：${error.message}\n`)}
 return summary;
}

/** Ingest found-assets from the upload directory (full provenance) and the
 *  task workspace; the upload copy wins because it carries provider metadata. */
async function ingestFoundIntoLibraries({library,project,cwd,projectDir,uploadsRoot,job,projectSource,onLog}:{library:any;project:any;cwd:string;projectDir:string;uploadsRoot:string;job:any;projectSource:any;onLog?:(text:string)=>void}){
 const {ingestFoundAssets}=await import('../workflow/found-assets.ts');
 const records=await ingestFoundAssets({project,cwd,projectDir,uploadsRoot,onLog});
 const results:any[]=[];
 for(const record of records){
  try{
   const result=await library.ingestFile({
    file:record.path,allowedRoot:uploadsRoot,kind:record.type==='audio'?'audio':record.type==='video'?'video':record.type==='font'?'font':record.type==='image'?'image':'document',
    title:record.metadata?.title||path.basename(record.relativePath),
    description:record.metadata?.query?`检索词：${record.metadata.query}`:'',
    tags:['检索素材',record.source?.provider||'web',...(record.metadata?.query?[String(record.metadata.query).slice(0,24)]:[])],
    origin:'provider',license:record.license,status:'candidate',
    projectId:project.id,projectTitle:project.title,
    provenance:{provider:record.source?.provider||'web',sourceUrl:record.source?.url,pageUrl:record.source?.pageUrl,query:record.source?.query||record.metadata?.query,author:record.source?.author,license:record.license,needId:record.needId,relativePath:record.relativePath,projectId:project.id,projectTitle:project.title,width:record.width,height:record.height,mime:record.metadata?.mime,iconify:record.source?.iconify||record.metadata?.iconify},
    source:{origin:'provider',store:'project',provider:record.source?.provider||'web',url:record.source?.url,pageUrl:record.source?.pageUrl,query:record.source?.query||record.metadata?.query,author:record.source?.author,needId:record.needId,jobId:job.id,stage:job.stage,relativePath:record.relativePath,licenseNote:record.license?.note,projectId:project.id,projectTitle:project.title},
   });
   results.push(result.asset);
  }catch(error:any){onLog(`\n[素材库] 检索素材入库失败 ${record.relativePath}：${error.message}\n`)}
 }
 return results;
}

