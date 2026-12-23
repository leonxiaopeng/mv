import {cp,mkdir,readFile,readdir,stat} from 'node:fs/promises';
import path from 'node:path';
import {contextPath} from './context.ts';
import {analyzeAsset} from '../assets/analyzer.ts';
import {projectAssetLocation,normalizeProjectRelativePath} from '../assets/location.ts';

const normalize=(value:any)=>String(value||'').replace(/\\/g,'/').replace(/^\.?\//,'').replace(/^public\/assets\//,'');

// Fonts/text assets fetched by the agent (e.g. a Google Fonts licence or the
// OFL note) are collected with the same provenance; media are probed, the rest
// are kept as reviewed text documents.
const assetExt=/\.(png|jpe?g|webp|gif|svg|bmp|svgz|ico|tiff?|mp4|webm|mov|m3u8|mp3|wav|m4a|aac|ogg|flac|aiff?|ttf|otf|woff2?|txt|md|json|pdf|zip)$/i;
const kindOverrideFor=(file:string)=>{
 const ext=path.extname(file).toLowerCase();
 if(['.ttf','.otf','.woff','.woff2'].includes(ext))return 'font';
 if(ext==='.zip')return null;
 return undefined;
};
const assetTypeFor=(file:string)=>{
 const ext=path.extname(file).toLowerCase();
 if(['.ttf','.otf','.woff','.woff2'].includes(ext))return 'font';
 if(ext==='.svg')return 'image';
 return undefined;
};

async function walk(dir:string,out:string[]=[]){
 let entries;try{entries=await readdir(dir,{withFileTypes:true})}catch{return out}
 for(const entry of entries){
  if(entry.name.startsWith('.')||entry.name==='node_modules')continue;
  const full=path.join(dir,entry.name);
  if(entry.isDirectory())await walk(full,out);
  else if(entry.isFile()&&assetExt.test(entry.name)&&kindOverrideFor(entry.name)!==null)out.push(full);
 }
 return out;
}

/**
 * Collect real media an Agent acquired with asset-finder.mjs (or placed under
 * public/assets/found) into the project's uploads + asset manifest. The task
 * only writes inside its own workspace; the platform performs the controlled
 * copy and records source/license metadata for review.
 */
export async function ingestFoundAssets({project,cwd,projectDir,uploadsRoot,onLog=()=>{}}:{project:any;cwd:string;projectDir:string;uploadsRoot:string;onLog?:(text:string)=>void}){
 const assetsRoot=path.resolve(cwd,'public','assets');
 // External workspaces keep material at public/assets/<relative> with no
 // folder prefix; legacy uploads mirror the selected folder.
 const prefix=project?.workspace?.external?'':String(project.sourceFolder||'').replace(/\\/g,'/').replace(/^\/+|\/+$/g,'');
 const roots=[...new Set([prefix?path.join(assetsRoot,...prefix.split('/'),'found'):path.join(assetsRoot,'found'),path.join(assetsRoot,'found')].map(item=>path.resolve(item)))];
 const files:any[]=[];for(const root of roots)await walk(root,files);
 if(!files.length)return [];
 let metadata:any[]=[];
 for(const file of [contextPath(cwd,'found-assets.json'),path.join(cwd,'found-assets.json')]){try{const parsed=JSON.parse(await readFile(file,'utf8'));if(Array.isArray(parsed)){metadata=parsed;break}}catch{}}
 const metaByRel=new Map<string,any>();
 for(const item of metadata)if(item?.relativePath)metaByRel.set(normalize(item.relativePath),item);
 const manifest=project.assetManifest||{schemaVersion:1,assets:[],generatedAt:new Date().toISOString()};
 const existing=new Set((manifest.assets||[]).map((asset:any)=>normalize(asset.relativePath)));
 const knownProject=new Set((project.assets||[]).map((asset:any)=>normalize(asset.relativePath||asset.name)));
 const added:any[]=[];
 for(const file of files){
  const resolved=path.resolve(file);
  if(!resolved.startsWith(assetsRoot+path.sep)||!resolved.split(path.sep).includes('found'))continue;
  const rawRel=normalize(path.relative(assetsRoot,resolved));
  if(!rawRel)continue;
  const rel=normalizeProjectRelativePath(project,rawRel);
  if(existing.has(rel)||knownProject.has(rel))continue;
  const info=await stat(resolved);if(!info.isFile()||!info.size)continue;
  const meta=metaByRel.get(rel)||metaByRel.get(rawRel)||{};
  const location=projectAssetLocation({project,uploadsRoot,relativePath:rel});
  const target=location.path;
  await mkdir(path.dirname(target),{recursive:true});
  await cp(resolved,target);
  const provider=String(meta.provider||'agent-found');
  const source:any={kind:'provider',provider,url:String(meta.url||meta.pageUrl||'agent://'+rel),fetchedAt:String(meta.acquiredAt||new Date().toISOString())};
  if(meta.pageUrl)source.pageUrl=String(meta.pageUrl);
  if(meta.query)source.query=String(meta.query);
  if(meta.author)source.author=String(meta.author);
  if(meta.iconify)source.iconify=String(meta.iconify);
  const license=meta.license&&typeof meta.license==='object'
   ?{status:meta.license.status||'pending_review',note:String(meta.license.note||'外部检索素材：需确认授权与署名')}
   :{status:'pending_review',note:typeof meta.license==='string'&&meta.license.trim()?meta.license:'Agent 检索/下载素材：需确认来源授权与署名要求'};
  const record=await analyzeAsset({
   name:path.basename(location.relativePath),relativePath:location.relativePath,path:target,
   needId:meta.needId?String(meta.needId):undefined,
   source,license,
  },{keyframeDir:contextPath(projectDir,'keyframes')});
  if(meta.title)record.metadata={...record.metadata,title:String(meta.title)};
  if(meta.width)record.metadata.width=Number(meta.width);
  if(meta.height)record.metadata.height=Number(meta.height);
  if(meta.query)record.metadata.query=String(meta.query);
  const fontInfo=assetTypeFor(resolved)==='font'?{family:path.basename(resolved,path.extname(resolved)),ext:path.extname(resolved).toLowerCase()}:null;
  if(fontInfo){record.type='font';record.metadata={...record.metadata,font:fontInfo};record.analysisStatus='probed';delete record.analysisError}
  if(meta.iconify){
   record.metadata.iconify=String(meta.iconify);
   const iconSet=String(meta.iconify).split(':')[0];
   record.source={kind:'provider',provider,url:String(meta.url||meta.pageUrl||''),...record.source,iconify:String(meta.iconify)};
   // Icons whose icon set ships a real SVG are vector originals; a raster copy
   // is only a fallback until the library upgrades it.
   try{const response=await fetch(`https://api.iconify.design/collections?prefix=${encodeURIComponent(iconSet)}`,{headers:{'User-Agent':'AI-Video-Studio/1'},signal:AbortSignal.timeout(4000)});if(response.ok){const data=await response.json();if('' in (data?.[iconSet]?.sizes||{}))record.metadata.vectorSource=true}}catch{}
  }
  manifest.schemaVersion=manifest.schemaVersion||1;
  manifest.assets=[...(manifest.assets||[]),record];
  manifest.generatedAt=new Date().toISOString();
  project.assetManifest=manifest;
  project.assets=[...(project.assets||[]),{name:path.basename(location.relativePath),relativePath:location.relativePath,path:target,origin:'agent_found',...(meta.needId?{needId:String(meta.needId)}:{})}];
  existing.add(location.relativePath);knownProject.add(location.relativePath);added.push(record);
  if(meta.needId){
   const needId=String(meta.needId);
   project.assetNeeds=(project.assetNeeds||[]).map((need:any)=>need.id===needId?{...need,status:'existing',matchedAssetId:record.id,acquiredAssetId:record.id}:need);
  }
  onLog(`\n[素材检索] 已收录 ${location.relativePath}（${provider}，授权待确认）\n`);
 }
 return added;
}
