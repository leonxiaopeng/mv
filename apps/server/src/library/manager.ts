import {randomUUID} from 'node:crypto';
import {existsSync} from 'node:fs';
import {copyFile,mkdir,readdir,realpath,stat,unlink,lstat} from 'node:fs/promises';
import path from 'node:path';
import {fileHash} from '../artifacts/collector.ts';
import {probeMedia} from '../assets/analyzer.ts';
import type {LibraryAsset,LibraryKind,LibrarySource,LibraryStatus} from '../../../../packages/shared/src/types.ts';

const imageExt=new Set(['.png','.jpg','.jpeg','.webp','.gif','.svg','.bmp','.tiff']);
const videoExt=new Set(['.mp4','.webm','.mov','.mkv','.m4v','.avi']);
const audioExt=new Set(['.wav','.mp3','.m4a','.aac','.flac','.ogg','.aiff','.aif']);
const fontExt=new Set(['.ttf','.otf','.woff','.woff2']);
const documentExt=new Set(['.srt','.vtt','.md','.txt','.json','.csv','.pdf','.doc','.docx','.xlsx','.pptx']);
const excludedDirs=new Set(['node_modules','.git','player','.studio-render','keyframes','skills_producer','ai_runtime','.npm','.npm-cache','.qa','dist','.runtime','__MACOSX']);
// Project-folder subdirectories that hold code, previews or scratch output rather than material.
const nonMaterialDirs=new Set(['public','src','remotion','animations','apps','packages','node_modules','scripts','out','output','previews','preview','player','editor','review','studio-artifacts','storyboard','video','clips','exports','final']);
const ingestKinds=new Set<LibraryKind>(['image','video','audio','music','sfx','font']);
const fontCacheFormat='woff2';
const libraryStatuses=new Set<LibraryStatus>(['candidate','approved','rejected']);
const maxScanFiles=120,maxScanBytes=500*1024*1024;

export function mimeForLibrary(file:string){
 const ext=path.extname(file).toLowerCase();
 return ({'.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp','.gif':'image/gif','.svg':'image/svg+xml','.bmp':'image/bmp','.tiff':'image/tiff','.mp4':'video/mp4','.webm':'video/webm','.mov':'video/quicktime','.mkv':'video/x-matroska','.m4v':'video/mp4','.wav':'audio/wav','.mp3':'audio/mpeg','.m4a':'audio/mp4','.aac':'audio/aac','.flac':'audio/flac','.ogg':'audio/ogg','.aiff':'audio/aiff','.aif':'audio/aiff','.ttf':'font/ttf','.otf':'font/otf','.woff':'font/woff','.woff2':'font/woff2','.srt':'text/plain','.vtt':'text/vtt','.md':'text/markdown','.txt':'text/plain','.json':'application/json','.pdf':'application/pdf'}[ext]||'application/octet-stream');
}

/** Classify a file by extension and path hints. Audio directories named
 *  "音效"/sfx are sound effects; bgm/music/score are music; other audio is
 *  kept as generic audio (speech, narration, mixes). */
export function classifyLibraryKind(relativePath:string):LibraryKind{
 const ext=path.extname(relativePath).toLowerCase();
 if(imageExt.has(ext))return 'image';
 if(videoExt.has(ext))return 'video';
 if(fontExt.has(ext))return 'font';
 if(audioExt.has(ext)){
  const text=relativePath.toLowerCase();
  if(/(?:^|\/)[^/]*(?:sfx|音效|sound[-_ ]?effects?|foley|impact|whoosh|click|pop|transition|stamp|thump|drop|打脸|转场)[^/]*(?:\/|$)/.test(text))return 'sfx';
  if(/(?:^|\/)[^/]*(?:bgm|music|音乐|配乐|score|soundtrack|song|theme)[^/]*(?:\/|$)/.test(text))return 'music';
  return 'audio';
 }
 if(documentExt.has(ext))return 'document';
 return 'other';
}

function hash32(value:string){let h=0;for(let i=0;i<value.length;i++)h=(Math.imul(31,h)+value.charCodeAt(i))|0;return String(h)}
const provenanceRank=(mime:string)=>({'image/svg+xml':4,'image/webp':3,'image/png':2,'image/gif':2,'image/jpeg':1,'image/jpg':1}[mime]||0);
/** Merge provenance of the same picture: keep what is known and add what the
 *  newcomer knows (Iconify source URL, provider, query, license); a better
 *  copy (SVG over PNG, PNG over JPEG) wins on conflicts. */
export function mergeProvenance(current:any,candidate:any){
 if(!candidate)return current||null;
 const a=current||{},b=candidate||{};
 if((b.iconify||b.sourceUrl)&&!a.iconify&&!a.sourceUrl){
  const {thumbnailUrl:_ignored,...rest}=b;
  return {...a,...rest};
 }
 if(provenanceRank(b.mime)>provenanceRank(a.mime))return {...a,...b};
 return current||{...b};
}
/** Pick the best provenance among several records of the same picture. */
export function bestProvenance(records:any[]){
 let best:any=null;
 for(const record of records){const candidate={...record.provenance,relativePath:record.relativePath};best=mergeProvenance(best,candidate)}
 return best;
}
export function isGenericLicenseNote(note:any){
 const value=String(note||'');
 return !value||/待确认|需确认|待核实|待审核|授权未知|未知|生成或任务产物/.test(value);
}
function sourceKey(source:LibrarySource){return [source.origin,source.projectId||'',source.jobId||'',source.relativePath||''].join('|')}
const sourceFields=['origin','store','provider','projectId','projectTitle','jobId','stage','sceneId','agentId','skillId','relativePath','url','pageUrl','query','author','needId'] as const;
const pickSource=(input:any={}):any=>{const out:any={};for(const key of sourceFields)if(input[key]!==undefined&&input[key]!==null&&input[key]!=='')out[key]=input[key];return out};
/** Working drawings that are useful as project evidence but not as reusable
 *  material: keyframe sheets, layout mockups and QA captures. */
export function isFoundationArtifact(relative:string){
 const value=String(relative||'').replace(/\\/g,'/');
 // Keyframe sheets, layout mockups and QA stills.
 if(/(?:^|\/)(?:design-keyframes|keyframes|layout|qa|out\/qa|out\/stills|stills)(?:\/|$)/i.test(value))return true;
 // Contact sheets and plan-level style preview SVGs (pure layout drafts).
 return /(?:^|\/)contact[^/]*\.(?:png|jpe?g|webp)$/i.test(value)||/(?:^|\/).*-plan-style-\d+[^/]*\.(?:png|jpe?g|webp|svg)$/i.test(value);
}
const cleanTags=(value:any)=>[...new Set((Array.isArray(value)?value:String(value||'').split(/[,，]/)).map((tag:any)=>String(tag).trim()).filter(Boolean))];
/** Font family name derived from a file name, e.g. "MaShanZheng-Regular.ttf" → "MaShanZheng". */
export function fontFamilyOf(file:string){
 const base=path.basename(file,path.extname(file)).replace(/[-_ ]?(regular|bold|light|medium|semibold|black|italic|thin|variable|vf|static|wf|fl@\d+px)$/i,'').replace(/_static$/i,'');
 return base||path.basename(file,path.extname(file));
}

export class LibraryManager{
 root:string;store:any;filesRoot:string;
 constructor({root,store}:{root:string;store:any}){this.root=path.resolve(root);this.filesRoot=path.join(this.root,'files');this.store=store}
 async ensure(){await mkdir(this.filesRoot,{recursive:true})}
 get(id:string){const asset=this.store.getLibraryAsset(id);if(!asset)throw new Error('素材库条目不存在');return asset}
 async filePath(asset:any){const file=path.resolve(this.root,asset.file);if(!file.startsWith(this.root+path.sep))throw new Error('素材库文件路径越界');await stat(file);return file}
 list({kind='',status='',q=''}:{kind?:string;status?:string;q?:string}={}){
  const all:any[]=this.store.libraryAssets();
  const counts={total:all.length,byStatus:{candidate:0,approved:0,rejected:0} as Record<string,number>,byKind:{} as Record<string,number>};
  for(const asset of all){
   counts.byStatus[asset.status]=(counts.byStatus[asset.status]||0)+1;
   counts.byKind[asset.kind]=(counts.byKind[asset.kind]||0)+1;
  }
  const needle=String(q||'').trim().toLowerCase();
  const kindFilter=String(kind||'').trim();
  const assets=all.filter(asset=>{
   if(kindFilter){
    const match=kindFilter==='audio'?['audio','music','sfx'].includes(asset.kind):asset.kind===kindFilter;
    if(!match)return false;
   }
   if(status&&asset.status!==status)return false;
   if(needle){
    const haystack=[asset.title,asset.description,...(asset.tags||[]),asset.metadata?.family||'',...(asset.sources||[]).map((source:any)=>[source.relativePath,source.url,source.pageUrl,source.query,source.provider].filter(Boolean).join(' ')),asset.file].join(' ').toLowerCase();
    if(!haystack.includes(needle))return false;
   }
   return true;
  });
  return {assets,counts,generatedAt:new Date().toISOString()};
 }

 async ingestFile({file,allowedRoot,kind,title,description='',tags=[],origin='generated',license,source,status='candidate',projectId,projectTitle,provenance,mime}:{file:string;allowedRoot?:string;kind?:LibraryKind;title?:string;description?:string;tags?:string[];origin?:LibrarySource['origin'];license?:any;source?:Partial<LibrarySource>;status?:LibraryStatus;projectId?:string;projectTitle?:string;provenance?:any;mime?:string}){
  await this.ensure();
  const realRoot=allowedRoot?await realpath(allowedRoot):null;
  const resolved=await realpath(file);
  if(realRoot&&!resolved.startsWith(realRoot+path.sep)&&resolved!==realRoot)throw new Error('待入库文件不在允许的工作目录内');
  const info=await lstat(resolved);
  if(!info.isFile())throw new Error('待入库路径不是普通文件');
  if(info.size<=0)throw new Error('待入库文件为空');
  const sha=await fileHash(resolved);
  const existing=this.store.findLibraryBySha(sha);
  if(existing){
   // A duplicate may bring new provenance (a source URL, provider, query) or
   // quality info (e.g. a real SVG instead of its low-res PNG thumbnail) that
   // the first copy lacked. Merge it; never overwrite what is already known
   // beyond a pending_review license note being replaced by a concrete one.
   let changed=false;
   const now=new Date().toISOString();
   // An explicit `origin` argument wins over one carried inside `source`.
   const entry={...pickSource({projectId,projectTitle,...source,origin}),at:now} as LibrarySource;
   // The newest provenance is the most relevant "where did we last see this".
   // A scan that sees the exact same origin again (same workspace file, same
   // stage, already at the head of the list, seen in the last 10 minutes) does
   // not rewrite the record, so repeated scans stay cheap and keep timestamps.
   const previous=existing.sources||[];
   const head=previous[0];
   const sameAsHead=Boolean(head&&sourceKey(head)===sourceKey(entry));
   const recentlySeen=head?.at?Date.now()-Date.parse(head.at)<10*60_000:false;
   const sameScan=sameAsHead&&recentlySeen&&hash32(JSON.stringify({...head,at:'',store:head.store}))===hash32(JSON.stringify({...entry,at:'',store:entry.store}));
   if(!sameScan){
    // A later filesystem scan may know only that a file was uploaded. Do not
    // let that poorer record displace a provider/query/license-rich source.
    const hasRichProvider=previous.some((item:any)=>item.provider||item.url||item.pageUrl||item.query);
    existing.sources=(!entry.provider&&hasRichProvider)
      ?[...previous.filter((item:any)=>sourceKey(item)!==sourceKey(entry)),entry]
      :[entry,...previous.filter((item:any)=>sourceKey(item)!==sourceKey(entry))];
    changed=true;
   }
   // Same bytes found again: keep the richer provenance (Iconify source URL,
   // provider, query, license) and make sure the provider's license/author is
   // visible even when the first copy came from a raw download.
   if(provenance){
    const merged=mergeProvenance(existing.provenance,provenance);
    if(merged&&hash32(JSON.stringify(merged))!==hash32(JSON.stringify(existing.provenance||null))){existing.provenance=merged;changed=true;refreshBestCopy(existing)}
    // A concrete license note from the provider replaces a vague placeholder
    // ("待核实"/"需确认"), unless the user already accepted a license.
    const concrete=provenance.license?.note||source?.licenseNote||entry.licenseNote;
    if(merged&&concrete&&isGenericLicenseNote(existing.license?.note)&&existing.license?.note!==concrete&&!['accepted','clear','user_owned'].includes(String(existing.license?.status))){existing.license={...existing.license,note:concrete,status:'pending_review'};changed=true}
    if(merged&&entry.origin==='provider'&&provenance.provider&&!existing.metadata?.provider){existing.metadata={...existing.metadata,provider:provenance.provider};changed=true}
   }
   if(changed){existing.updatedAt=now;this.store.libraryAsset(existing)}
   return {asset:existing,deduplicated:true};
  }
  const ext=path.extname(resolved).toLowerCase();
  const safeExt=/^\.[a-z0-9]{1,8}$/.test(ext)?ext:'';
  const relative=path.posix.join('files',sha.slice(0,2),sha+safeExt);
  const destination=path.join(this.root,...relative.split('/'));
  await mkdir(path.dirname(destination),{recursive:true});
  try{await copyFile(resolved,destination,1)}catch(error:any){if(error.code!=='EEXIST')throw error}
  const resolvedKind=kind||classifyLibraryKind(resolved);
  const now=new Date().toISOString();
  const record:LibraryAsset={
   id:'lib_'+randomUUID(),
   sha256:sha,
   kind:resolvedKind,
   title:title||path.basename(resolved),
   description,
   tags:cleanTags(tags),
   status:libraryStatuses.has(status)?status:'candidate',
   license:license||{status:'pending_review',note:origin==='generated'?'AI 生成或任务产物，复用前请确认授权与事实准确性':'授权状态待确认'},
   file:relative,
   size:info.size,
   mime:mime||mimeForLibrary(resolved),
   metadata:{},
   sources:[{...pickSource({projectId,projectTitle,...source,origin}),at:now} as LibrarySource],
   usageCount:0,
   createdAt:now,
   updatedAt:now,
  };
  if(provenance){
   record.provenance=provenance;
   if(provenance.provider)record.metadata={provider:provenance.provider};
  }
  if(resolvedKind==='font'){
   const family=fontFamilyOf(resolved);
   const stem=path.basename(resolved,path.extname(resolved)).toLowerCase();
   const style=/italic|oblique/.test(stem)?'italic':'normal';
   const weight=/thin|hairline/.test(stem)?'100':/extralight|ultralight/.test(stem)?'200':/light/.test(stem)?'300':/medium/.test(stem)?'500':/semibold|demibold|demi/.test(stem)?'600':/extrabold|ultrabold|heavy|black/.test(stem)?'900':/bold/.test(stem)?'700':'400';
   const cacheFormat=path.extname(resolved).slice(1).toLowerCase();
   record.metadata={family,weight,style,cache:{file:relative.replace(/^files\//,'files/'),format:cacheFormat}};
   record.css=`@font-face{font-family:"${family}";src:url("${relative}") format("${({woff2:'woff2',woff:'woff',otf:'opentype'}[cacheFormat])||'truetype'}");font-weight:${weight};font-style:${style};font-display:swap}`;
   if(!title)record.title=family;
   if(!tags.length)record.tags=['字体',family];
  }else if(ingestKinds.has(resolvedKind)){
   try{
    const probe=await probeMedia(resolved);
    if(probe.durationSeconds)record.durationSeconds=probe.durationSeconds;
    if(probe.width)record.width=probe.width;
    if(probe.height)record.height=probe.height;
    record.metadata={...record.metadata,codec:probe.codec,sampleRate:probe.sampleRate,channels:probe.channels,format:probe.probe?.format};
   }catch{}
  }
  this.store.libraryAsset(record);
  return {asset:record,deduplicated:false};
 }

 /** Ingest every candidate media/font file under a directory in one go. Used to
  *  mirror a project's found assets, its production folders (fonts, sfx, bgm)
  *  and the task workspace into the shared library. */
 async ingestDirectory({dir,allowedRoot,origin='generated',projectId,projectTitle,store,source,license,tags=[],recursive=true,maxFiles=maxScanFiles}:{dir:string;allowedRoot?:string;origin?:LibrarySource['origin'];projectId?:string;projectTitle?:string;store?:LibrarySource['store'];source?:any;license?:any;tags?:string[];recursive?:boolean;maxFiles?:number}){
  await this.ensure();
  const started=Date.now();
  const root=path.resolve(dir);
  const realRoot=await realpath(allowedRoot||root).catch(()=>allowedRoot||root);
  const candidates:{file:string;relative:string}[]=[];
  const walk=async(current:string,relative:string)=>{
   if(candidates.length>=maxFiles||Date.now()-started>20000)return;
   let items;try{items=await readdir(current,{withFileTypes:true})}catch{return}
   for(const item of items){
    if(candidates.length>=maxFiles||Date.now()-started>20000)break;
    if(item.isSymbolicLink())continue;
    const nextRelative=relative?relative+'/'+item.name:item.name;
    if(item.isDirectory()){
     if(!recursive||excludedDirs.has(item.name)||nonMaterialDirs.has(item.name)||item.name.startsWith('.')||item.name==='skills_producer')continue;
     await walk(path.join(current,item.name),nextRelative);
    }else if(item.isFile()){
     if(item.name.startsWith('.')||item.name.startsWith('._'))continue;
     const kind=classifyLibraryKind(nextRelative);
     if(!ingestKinds.has(kind))continue;
     if(!relative&&/^preview\.(mp4|webm|mov)$/i.test(item.name))continue;
     candidates.push({file:path.join(current,item.name),relative:nextRelative});
    }
   }
  };
  await walk(root,'');
  const added:any[]=[],deduplicated:any[]=[],errors:{file:string;error:string}[]=[];
  for(const candidate of candidates){
   try{
    const resolved=await realpath(candidate.file);
    if(!resolved.startsWith(realRoot+path.sep)&&resolved!==realRoot){errors.push({file:candidate.relative,error:'文件不在允许的目录内'});continue}
    const info=await stat(resolved);
    if(!info.isFile()||info.size<=0||info.size>maxScanBytes)continue;
    const kind=classifyLibraryKind(candidate.relative);
    const parentDirs=path.dirname(candidate.relative).split('/').filter(segment=>segment&&!['public','assets','src','generated','export','found'].includes(segment)).slice(-2);
    const result=await this.ingestFile({
     file:resolved,allowedRoot,kind,title:path.basename(candidate.relative),tags:[...tags,...parentDirs],
     origin,projectId,projectTitle,license,
     source:{...source,relativePath:candidate.relative,projectId,projectTitle,...(store?{store}:{})},
    });
    (result.deduplicated?deduplicated:added).push(result.asset);
   }catch(error:any){errors.push({file:candidate.relative,error:error.message})}
  }
  return {added,deduplicated,errors,scanned:candidates.length};
 }

 /** Scan a finished job workspace and ingest generated media. User input copies
  *  (matched by content hash) and preview renders are skipped, so the library
  *  accumulates real creative material rather than uploaded files. */
 async ingestWorkspace({cwd,project,job,artifactManifest}:{cwd:string;project:any;job:any;artifactManifest?:any}){
  const inputBySize=new Map<number,string[]>();
  for(const asset of project.assets||[]){
   try{const info=await stat(asset.path);const list=inputBySize.get(info.size)||[];list.push(asset.path);inputBySize.set(info.size,list)}catch{}
  }
  const inputHashes=new Map<number,Set<string>>();
  const matchesInput=async(file:string,size:number)=>{
   const candidates=inputBySize.get(size);if(!candidates)return false;
   let hashes=inputHashes.get(size);
   if(!hashes){hashes=new Set();for(const candidate of candidates){try{hashes.add(await fileHash(candidate))}catch{}}inputHashes.set(size,hashes)}
   return hashes.has(await fileHash(file));
  };
  const candidates:{file:string;relative:string}[]=[];
  const walk=async(dir:string,relative:string)=>{
   if(candidates.length>=maxScanFiles)return;
   let items;try{items=await readdir(dir,{withFileTypes:true})}catch{return}
   for(const item of items){
    if(candidates.length>=maxScanFiles)break;
    if(item.isSymbolicLink())continue;
    const nextRelative=relative?relative+'/'+item.name:item.name;
    if(item.isDirectory()){
     if(excludedDirs.has(item.name)||item.name.startsWith('.'))continue;
     await walk(path.join(dir,item.name),nextRelative);
    }else if(item.isFile()){
     if(item.name.startsWith('.'))continue;
     const kind=classifyLibraryKind(nextRelative);
     if(!ingestKinds.has(kind))continue;
     if(!relative&&/^preview\.(mp4|webm|mov)$/i.test(item.name))continue;
     candidates.push({file:path.join(dir,item.name),relative:nextRelative});
    }
   }
  };
  await walk(cwd,'');
  const added:any[]=[],deduplicated:any[]=[],skipped:string[]=[],errors:{file:string;error:string}[]=[];
  const stageConfig=project.config?.[job.stage]||project.config?.production||{};
  const provenance=project.revisions?.[job.stage]?.provenance||{};
  for(const candidate of candidates){
   try{
    const info=await stat(candidate.file);
    if(info.size<=0||info.size>maxScanBytes){skipped.push(candidate.relative);continue}
    if(await matchesInput(candidate.file,info.size)){skipped.push(candidate.relative);continue}
    const kind=classifyLibraryKind(candidate.relative);
    const parentDirs=path.dirname(candidate.relative).split('/').filter(segment=>segment&&!['public','assets','src','generated','export'].includes(segment)).slice(-2);
    const foundation=isFoundationArtifact(candidate.relative);
    const tags=[foundation?'工作底稿':job.stage==='storyboard'?'分镜产出':'制作产出',...parentDirs];
    const result=await this.ingestFile({
     file:candidate.file,allowedRoot:cwd,kind,title:path.basename(candidate.relative),tags,
     origin:'generated',
     source:{store:'workspace',projectId:project.id,projectTitle:project.title,jobId:job.id,stage:job.stage,sceneId:job.sceneId,agentId:provenance.agentId||stageConfig.agent,skillId:provenance.skillId||stageConfig.skill,relativePath:candidate.relative},
    });
    const asset=result.asset;
    // Keyframe sheets, layout mockups and QA stills are working drawings, not
    // reusable material: keep them archived, but out of the shared index.
    if(foundation&&asset.status==='candidate'&&!asset.autoFiled){asset.autoFiled=true;asset.status='rejected';asset.updatedAt=new Date().toISOString();this.store.libraryAsset(asset)}
    (result.deduplicated?deduplicated:added).push(asset);
   }catch(error:any){errors.push({file:candidate.relative,error:error.message})}
  }
  return {added,deduplicated,skipped,errors,scanned:candidates.length};
 }

 update(id:string,input:any){
  const asset=this.get(id);
  if(input.title!==undefined){const title=String(input.title).trim();if(title)asset.title=title}
  if(input.description!==undefined)asset.description=String(input.description);
  if(input.tags!==undefined)asset.tags=cleanTags(input.tags);
  if(input.license!==undefined&&input.license&&typeof input.license==='object')asset.license={...asset.license,...input.license};
  if(input.status!==undefined){
   if(!libraryStatuses.has(input.status))throw new Error('素材库状态无效：'+input.status);
   asset.status=input.status;
   if(input.status==='approved')asset.approvedAt=asset.approvedAt||new Date().toISOString();
   else delete asset.approvedAt;
  }
  asset.updatedAt=new Date().toISOString();
  return this.store.libraryAsset(asset);
 }

 /** Compact, project-independent index of reusable material for Agents. */
 indexEntries({limit=80,statuses=['approved','candidate']}:{limit?:number;statuses?:string[]}={}){
  const assets:any[]=this.store.libraryAssets();
  // Raw SVG companions of a vector PNG preview are not listed separately.
  // Draft/QA artwork and the raw SVG companions of vector previews stay
  // archived but are not offered to Agents as reusable material.
  const usable=assets.filter(asset=>statuses.includes(asset.status)&&!asset.vectorOf&&!isFoundationArtifact(asset.sources?.[0]?.relativePath||''));
  const rank=(asset:any)=>(asset.status==='approved'?100000:0)+(asset.metadata?.sourcedSvg?5000:0)+(asset.usageCount||0)*10+Math.min(50,(asset.sources?.length||0)*5)+Math.min(20,(asset.tags?.length||0)*2);
  usable.sort((a,b)=>rank(b)-rank(a)||String(b.updatedAt||'').localeCompare(String(a.updatedAt||'')));
  const kindCounts:Record<string,number>={};
  for(const asset of usable)kindCounts[asset.kind]=(kindCounts[asset.kind]||0)+1;
  const entries=usable.slice(0,limit).map(asset=>{
   const entry:any={id:asset.id,kind:asset.kind,title:asset.metadata?.family||asset.title,status:asset.status,tags:(asset.tags||[]).slice(0,6)};
   if(asset.description)entry.description=String(asset.description).slice(0,160);
   const width=asset.quality?.width||asset.width,height=asset.quality?.height||asset.height;
   if(width&&height)entry.size=`${width}x${height}`;
   if(asset.durationSeconds)entry.durationSeconds=asset.durationSeconds;
   const source:any={};
   const provenance=asset.provenance||{};
   const providerSource=(asset.sources||[]).find((item:any)=>item.provider||item.url||item.pageUrl)||{};
   const provider=provenance.provider||providerSource.provider;
   if(provider)source.provider=provider;
   const license=typeof provenance.license==='string'?provenance.license:provenance.license?.note||providerSource.licenseNote||asset.license?.note;
   if(license)source.license=String(license).slice(0,140);
   const sourceUrl=provenance.sourceUrl||providerSource.url;if(sourceUrl)source.sourceUrl=sourceUrl;
   const pageUrl=provenance.pageUrl||providerSource.pageUrl;if(pageUrl)source.pageUrl=pageUrl;
   const query=provenance.query||providerSource.query;if(query)source.query=query;
   if(provenance.iconify)source.iconify=provenance.iconify;
   // Where this project can read the file directly (no re-download needed).
   if(providerSource.relativePath&&(providerSource.store==='project'||providerSource.store==='library'))entry.projectRelativePath=providerSource.relativePath;
   // Prefer the SVG/vector copy of the same picture when one exists.
   const bestCopy=asset.quality?.best;
   if(bestCopy&&bestCopy.id!==asset.id&&['image','video','audio','sfx','music'].includes(asset.kind)){entry.bestCopyId=bestCopy.id;entry.bestCopyMime=bestCopy.mime;if(bestCopy.width&&bestCopy.height)entry.bestCopySize=`${bestCopy.width}x${bestCopy.height}`}
   if(Object.keys(source).length)entry.source=source;
   return entry;
  });
  return {version:1,total:assets.length,usable:usable.length,kinds:kindCounts,generatedAt:new Date().toISOString(),entries};
 }

 async remove(id:string){
  const asset=this.get(id);
  this.store.deleteLibraryAsset(id);
  try{const file=await this.filePath(asset);await unlink(file)}catch{}
  // Remove companions created for this record: the vector SVG behind a
  // vector-sourced preview and the transparent PNG renders of that SVG.
  const removeFile=async(relative:string)=>{try{const file=path.resolve(this.root,relative);if(file.startsWith(this.root+path.sep))await unlink(file)}catch{}};
  const companion=asset.metadata?.sourcedSvg?.id?this.store.getLibraryAsset(asset.metadata.sourcedSvg.id):null;
  if(companion){await removeFile(companion.file);this.store.deleteLibraryAsset(companion.id)}
  if(asset.vectorOf){const primary=this.store.getLibraryAsset(asset.vectorOf);if(primary){delete primary.metadata?.sourcedSvg;delete primary.quality?.sourcedSvg;this.store.libraryAsset(primary)}}
  const rasters=asset.metadata?.rasters||{};
  for(const key of Object.keys(rasters)){
   const raster=String(rasters[key]);
   if(this.store.libraryAssets().some((item:any)=>item.file===raster))continue;
   await removeFile(raster);
  }
  try{const thumb=path.join(this.root,'thumbs',`${asset.sha256}.jpg`);await unlink(thumb)}catch{}
  return {ok:true,id};
 }
}

/** Recompute `quality.best` from the record's own fields (a lightweight copy
 *  of the cache's bestCopyOf so the manager has no import cycle). */
function refreshBestCopy(asset:any){
 const provenance=asset.provenance||{};
 const width=asset.quality?.width??asset.width??null,height=asset.quality?.height??asset.height??null;
 const best:any={id:asset.id,sha256:asset.sha256,kind:asset.kind,mime:asset.metadata?.sourcedSvg?'image/svg+xml':asset.mime,title:asset.title,width,height,status:asset.status};
 if(asset.metadata?.sourcedSvg)best.sourcedSvg=asset.metadata.sourcedSvg;
 const source:any={};
 for(const key of ['provider','sourceUrl','pageUrl','query','author','iconify','license','needId'])if(provenance[key]!==undefined&&provenance[key]!=='')source[key]=provenance[key];
 if(Object.keys(source).length)best.source=source;
 asset.quality={...(asset.quality||{}),best};
}
