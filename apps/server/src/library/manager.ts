import {createHash,randomUUID} from 'node:crypto';
import {copyFile,mkdir,readdir,realpath,stat,unlink,lstat,rm,writeFile,readFile} from 'node:fs/promises';
import path from 'node:path';
import {mimeForFile} from '../../../../packages/shared/src/assets.ts';
import {fileHash,safeFile} from '../artifacts/collector.ts';
import {previewMatchesManifest,verifyPublishedPreview} from '../artifacts/live-preview.ts';
import {previewDigestOf} from '../workflow/revision-hash.ts';
import {run} from '../agents/process.ts';
import {probeMedia} from '../assets/analyzer.ts';
import {fontFamilyOf,refreshBestCopy} from './copy.ts';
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
const libraryStatuses=new Set<LibraryStatus>(['candidate','approved','rejected']);
const maxScanFiles=120,maxScanBytes=500*1024*1024;

export function mimeForLibrary(file:string){return mimeForFile(file)}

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
export {fontFamilyOf} from './copy.ts';

// Recognized creative cases are ordinary content-addressed library records, not
// an automatic archive of project logs. Treat source/preview references as stale
// as soon as any of the recorded files no longer matches the approved snapshot.
const caseSha=(value:string)=>createHash('sha256').update(value).digest('hex');
const safeCaseName=(value:unknown)=>typeof value==='string'&&Boolean(value)&&!path.isAbsolute(value)&&!path.win32.isAbsolute(value)&&!value.includes('\\')&&!String(value).split(/[\/]+/).some(part=>part==='..'||part.startsWith('.')||['ai_runtime','node_modules','codex-state','claude-state'].includes(part.toLowerCase()))&&!/\.(db|sqlite3?|log|pem|key)$/i.test(String(value))&&!/(?:^|\/)(?:auth\.json|credentials\.json|task\.json|approved-plan\.json|approved-storyboard\.json)$/i.test(String(value));
const caseListText=(value:any,max=30)=>Array.isArray(value)?[...new Set<string>(value.filter(item=>typeof item==='string').map(item=>item.trim().slice(0,300)).filter(Boolean))].slice(0,max):[];
const caseWithin=(base:string,file:string)=>file===base||file.startsWith(base+path.sep);
async function checkedCaseFile(root:string,relative:string,expected?:string){
 const file=await safeFile(root,relative);
 const canonical=path.relative(await realpath(root),await realpath(file)).split(path.sep).join('/');
 if(!safeCaseName(canonical)&&!/^\.studio\/live-previews\/(?:\.versions\/[\w-]+\/[a-f0-9]{64}|[\w-]+)\/player\/index\.html$/.test(canonical))throw new Error('案例引用不可复用的内部路径');
 const sha256=await fileHash(file);
 if(expected&&sha256!==expected)throw new Error('案例来源指纹已变化，请重新保存案例');
 return {file,sha256};
}
async function casePreviewFiles(root:string){
 const files:{path:string;sha256:string}[]=[];
 const walk=async(dir:string,prefix='')=>{
  for(const entry of await readdir(dir,{withFileTypes:true})){
   const relative=prefix?prefix+'/'+entry.name:entry.name;
   if(entry.isSymbolicLink()||!safeCaseName(relative))throw new Error('预览快照含不可复用路径');
   if(entry.isDirectory())await walk(path.join(dir,entry.name),relative);
   else if(entry.isFile()){if(files.length>=1500)throw new Error('预览快照文件过多，暂不能安全登记');files.push({path:relative,sha256:(await checkedCaseFile(root,relative)).sha256})}
  }
 };
 await walk(root);return files.sort((a,b)=>a.path.localeCompare(b.path));
}
export class LibraryManager{
 root:string;store:any;filesRoot:string;
 constructor({root,store}:{root:string;store:any}){this.root=path.resolve(root);this.filesRoot=path.join(this.root,'files');this.store=store}
 async ensure(){await mkdir(this.filesRoot,{recursive:true})}
 get(id:string){const asset=this.store.getLibraryAsset(id);if(!asset)throw new Error('素材库条目不存在');return asset}
 async filePath(asset:any){return safeFile(this.root,asset.file)}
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
 async ingestWorkspace({cwd,project,job}:{cwd:string;project:any;job:any;artifactManifest?:any}){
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
   if(input.status==='approved'&&(asset as any).metadata?.componentCandidate)throw new Error('组件候选须由维护者独立测试及许可核验后，以工程变更加入公共组件注册表；不能将素材审核当作代码晋升');
   if(!libraryStatuses.has(input.status))throw new Error('素材库状态无效：'+input.status);
   asset.status=input.status;
   if(input.status==='approved')asset.approvedAt=asset.approvedAt||new Date().toISOString();
   else delete asset.approvedAt;
  }
  asset.updatedAt=new Date().toISOString();
  return this.store.libraryAsset(asset);
 }

 /** Explicit recognition, independent of production approval. Only actual media
  * or a browser-verified matching snapshot may enter a reusable case. */
 private async freezeCaseFiles(sourceRoot:string,files:{path:string;sha256:string}[]){
  // Content-addressed, narrow read scope for the creative Agent. Do not grant
  // the previous project's workspace, which may contain unrelated runtime files.
  const digest=caseSha(JSON.stringify([...files].sort((a,b)=>a.path.localeCompare(b.path))));
  const relative=path.posix.join('case-files',digest);
  const root=path.join(this.root,...relative.split('/'));
  await mkdir(root,{recursive:true});
  const canonical=await realpath(root),libraryRoot=await realpath(this.root);
  if(!caseWithin(libraryRoot,canonical)||canonical!==path.join(libraryRoot,...relative.split('/')))throw new Error('案例冻结目录路径无效');
  for(const item of files){
   if(!safeCaseName(item.path))throw new Error('案例来源路径无效');
   const {file}=await checkedCaseFile(sourceRoot,item.path,item.sha256);
   const target=path.join(root,...item.path.split('/'));
   await mkdir(path.dirname(target),{recursive:true});
   if(!caseWithin(canonical,await realpath(path.dirname(target))))throw new Error('案例冻结文件路径无效');
   try{await copyFile(file,target,1)}catch(error:any){if(error.code!=='EEXIST')throw error}
   await checkedCaseFile(root,item.path,item.sha256);
  }
  return relative;
 }
 async saveCase({project,projectDir,revisionHash,stage='production',sceneId,title,description='',tags=[],preferences=[],license}:any){
  if(!['production','storyboard'].includes(stage)||typeof revisionHash!=='string'||!revisionHash)throw new Error('需要选择已生成的当前作品版本');
  const revision=project?.revisions?.[stage];
  if(!revision||revision.hash!==revisionHash||!revision.jobId)throw new Error('作品版本已变化，请刷新重新选择');
  if(!license||!['accepted','user_owned'].includes(license.status)||!String(license.note||'').trim())throw new Error('请明确确认案例及引用素材的复用授权，并说明许可来源');
  const projectRoot=await realpath(projectDir),sourceRoot=await realpath(revision.artifactManifest?.workDir||revision.cwd||projectRoot);
  if(!caseWithin(projectRoot,sourceRoot)||(sourceRoot!==projectRoot&&!safeCaseName(path.relative(projectRoot,sourceRoot))))throw new Error('案例源码不属于该项目的可复用目录');
  const artifacts=revision.artifactManifest?.artifacts;
  if(!Array.isArray(artifacts)||!artifacts.length)throw new Error('作品缺少可核验的实际源码/媒体清单，不能登记案例');
  const files:{path:string;sha256:string}[]=[];
  for(const item of artifacts){
   if(!safeCaseName(item?.path)||typeof item.sha256!=='string'||!item.sha256)throw new Error('案例源文件索引无效');
   await checkedCaseFile(sourceRoot,item.path,item.sha256);files.push({path:item.path,sha256:item.sha256});
  }
  const scenes=revision.artifact?.scenes||[];
  if(sceneId&&!scenes.some((scene:any)=>scene.id===sceneId))throw new Error('当前作品不存在该镜头');
  const selected=sceneId?scenes.filter((scene:any)=>scene.id===sceneId):scenes;
  const artifact=revision.artifact||{},live=revision.livePreview||revision.draft?.livePreview;
  let preview:any=null;
  const currentVideo=revision.quality?.currentReviewVideo;
  const currentPath=path.posix.join('previews',revision.jobId+'.mp4');
  const mediaCandidates=revision.hashVersion===2?(currentVideo?.verified===true&&currentVideo.jobId===revision.jobId&&currentVideo.path===currentPath?[currentPath]:[]):(revision.previewStale||revision.reviewVerified===false?[]:[currentPath]);
  for(const relative of [...new Set<any>(mediaCandidates)]){
   if(!safeCaseName(relative)||! /\.(mp4|webm|mov)$/i.test(relative))continue;
   try{
    const checked=await checkedCaseFile(projectRoot,relative,revision.hashVersion===2?currentVideo?.contentHash:undefined);
    if(revision.hashVersion===2&&revision.hashInput?.previewDigest!==previewDigestOf(currentVideo))continue;
    const format=relative.toLowerCase().endsWith('.webm')?'matroska':'mov';
    const probe=JSON.parse(await run('ffprobe',['-v','error','-protocol_whitelist','file,pipe','-f',format,'-show_entries','format=duration:stream=codec_type,width,height','-of','json',checked.file],{timeout:15000}));
    const video=probe.streams?.find((stream:any)=>stream.codec_type==='video'),durationSeconds=Number(probe.format?.duration);
    if(!(Number.isFinite(durationSeconds)&&durationSeconds>0.2&&video?.width>0&&video?.height>0))continue;
    await run('ffmpeg',['-v','error','-protocol_whitelist','file,pipe','-f',format,'-i',checked.file,'-t','0.3','-f','null','-'],{timeout:15000});
    preview={kind:'video',path:relative,sha256:checked.sha256,jobId:revision.jobId,durationSeconds};break;
   }catch{}
  }
  if(!preview&&live?.verified===true&&!live.stale&&(revision.hashVersion!==2||revision.hashInput?.previewDigest===previewDigestOf(live))&&live.snapshotJobId===revision.jobId&&/^[\w-]+$/.test(revision.jobId)&&previewMatchesManifest(live,revision.artifactManifest)&&await verifyPublishedPreview(projectRoot,live)){
   const base=path.join(projectRoot,'.studio','live-previews');
   const roots=[path.join(base,revision.jobId),path.join(base,'.versions',revision.jobId,live.contentHash)];
   for(const root of roots){
    const resolved=await realpath(root).catch(()=>null);
    if(!resolved||!caseWithin(base,resolved)||!caseWithin(projectRoot,resolved))continue;
    try{
     const entry=await checkedCaseFile(resolved,'player/index.html');
     const snapshotFiles=await casePreviewFiles(resolved);
     if(snapshotFiles.length!==live.snapshotFiles.length||snapshotFiles.some(item=>!live.snapshotFiles.some((file:any)=>file.path===item.path&&file.sha256===item.sha256)))continue;
     preview={kind:live.kind==='video'?'snapshot-video':'html',path:path.relative(projectRoot,resolved).split(path.sep).join('/')+'/player/index.html',sha256:entry.sha256,contentHash:live.contentHash,jobId:revision.jobId,snapshotFiles};break;
    }catch{}
   }
  }
  if(!preview)throw new Error('没有可核验的真实可播放版本，不能保存案例');
  const params={width:artifact.width,height:artifact.height,fps:artifact.fps,renderEngine:artifact.renderEngine,entry:artifact.entry,compositionId:artifact.compositionId,source:revision.artifactManifest.source,nmt:revision.artifactManifest.nmt,comp:revision.artifactManifest.comp,timeline:revision.artifactManifest.timeline,scenes:selected.map((scene:any)=>({id:scene.id,startFrame:scene.startFrame,durationFrames:scene.durationFrames,implementation:scene.implementation,motionRefs:scene.motionRefs}))};
  const frozenSource=await this.freezeCaseFiles(sourceRoot,files);
  const snapshotRoot=preview.snapshotFiles?path.dirname(path.dirname((await checkedCaseFile(projectRoot,preview.path,preview.sha256)).file)):projectRoot;
  const previewFiles=preview.snapshotFiles||[{path:preview.path,sha256:preview.sha256}];
  const frozenPreview=await this.freezeCaseFiles(snapshotRoot,previewFiles);
  const data={schemaVersion:1,projectId:project.id,projectTitle:project.title,stage,revisionHash,sceneId:sceneId||null,engine:revision.artifactManifest.engine,projectRoot,preview:{...preview,frozenRoot:frozenPreview,frozenPath:preview.snapshotFiles?'player/index.html':preview.path},source:{root:sourceRoot,frozenRoot:frozenSource,files,params},preferences:caseListText(preferences),license:{status:license.status,note:String(license.note).slice(0,500)}};
  return this.saveLibraryRecord({kind:'document',title:String(title||project.title+(sceneId?' / '+sceneId:'')).slice(0,160),description,tags:['创作案例',...caseListText(tags)],data,metadata:{creativeCase:data},status:'approved',license:data.license});
 }
 private async saveLibraryRecord({kind,title,description,tags,data,metadata,status,license}:any){
  const serialized=JSON.stringify(data,null,2),sha256=caseSha(serialized);
  const previous=this.store.findLibraryBySha(sha256);
  if(previous)return status==='approved'?this.store.libraryAsset({...previous,status,license,approvedAt:new Date().toISOString(),updatedAt:new Date().toISOString()}):previous;
  await this.ensure();
  const relative=path.posix.join('files',sha256.slice(0,2),sha256+'.json'),destination=path.join(this.root,relative);
  await mkdir(path.dirname(destination),{recursive:true});
  try{await writeFile(destination,serialized,{flag:'wx'})}catch(error:any){if(error.code!=='EEXIST')throw error}
  const now=new Date().toISOString();
  const record:any={id:'lib_'+randomUUID(),sha256,kind,title,description:String(description||'').slice(0,1000),tags:cleanTags(tags),status,license,file:relative,size:Buffer.byteLength(serialized),mime:'application/json',metadata,sources:[{origin:'manual',projectId:data.projectId,projectTitle:data.projectTitle,jobId:data.preview?.jobId,sceneId:data.sceneId||undefined,at:now}],usageCount:0,createdAt:now,updatedAt:now,...(status==='approved'?{approvedAt:now}:{})};
  return this.store.libraryAsset(record);
 }
 async caseReferences(ids:string[]){
  const result:any[]=[];
  for(const id of [...new Set(ids)].slice(0,30)){
   let title=id;
   try{
    const record:any=this.get(id);title=record.title||id;
    if(record.status!=='approved'||!['accepted','user_owned'].includes(record.license?.status)||!record.metadata?.creativeCase)throw new Error('案例未获认可或许可不明确');
    const manifest=await this.filePath(record);
    if(await fileHash(manifest)!==record.sha256)throw new Error('案例清单内容已变化');
    const data=JSON.parse(await readFile(manifest,'utf8'));
    const root=await realpath(data.projectRoot),sourceRoot=await realpath(data.source.root);
    if(!caseWithin(root,sourceRoot)||(sourceRoot!==root&&!safeCaseName(path.relative(root,sourceRoot))))throw new Error('案例源码位置已变化');
    for(const item of data.source.files||[]){if(!safeCaseName(item.path))throw new Error('案例来源路径无效');await checkedCaseFile(sourceRoot,item.path,item.sha256)}
    const checked=await checkedCaseFile(root,data.preview.path,data.preview.sha256);
    if(data.preview.snapshotFiles){const snapshot=path.dirname(path.dirname(checked.file));for(const item of data.preview.snapshotFiles){if(!safeCaseName(item.path))throw new Error('案例预览索引无效');await checkedCaseFile(snapshot,item.path,item.sha256)}}
    // Old case records without a curated copy must be explicitly saved again.
    if(!/^case-files\/[a-f0-9]{64}$/.test(data.source.frozenRoot||'')||!/^case-files\/[a-f0-9]{64}$/.test(data.preview.frozenRoot||''))throw new Error('请重新保存案例以冻结必要的复用文件');
    const frozenSource=path.join(this.root,data.source.frozenRoot),frozenPreview=path.join(this.root,data.preview.frozenRoot);
    for(const item of data.source.files)await checkedCaseFile(frozenSource,item.path,item.sha256);
    for(const item of data.preview.snapshotFiles||[{path:data.preview.frozenPath,sha256:data.preview.sha256}])await checkedCaseFile(frozenPreview,item.path,item.sha256);
    const frozen=await checkedCaseFile(frozenPreview,data.preview.frozenPath,data.preview.sha256);
    result.push({id,title,description:record.description,preferences:caseListText(data.preferences),projectId:data.projectId,revisionHash:data.revisionHash,sceneId:data.sceneId,engine:data.engine,license:record.license,preview:{kind:data.preview.kind,jobId:data.preview.jobId,contentHash:data.preview.contentHash,sha256:data.preview.sha256,durationSeconds:data.preview.durationSeconds,path:frozen.file},source:{files:data.source.files,params:data.source.params,root:frozenSource},available:true});
   }catch(error:any){result.push({id,title,available:false,warning:String(error?.message||'案例来源已不可用'),preferences:[]})}
  }
  return result;
 }
 /** Local animation source can be proposed for a maintainer, never auto-loaded
  * or copied to a shared executable component registry by a creative Agent. */
 async saveComponentCandidate({caseId,entry,name,description='',parameters={}}:any){
  const [reference]=await this.caseReferences([caseId]);
  if(!reference?.available||!safeCaseName(entry)||!reference.source.files.some((item:any)=>item.path===entry)||!/\.(tsx?|jsx?|mjs|js|html|css)$/i.test(entry))throw new Error('候选必须引用已核验案例中的实际源码文件');
  if(!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(String(name||'')))throw new Error('组件名称必须为稳定 ID（字母、数字、短横线）');
  const data={schemaVersion:1,caseId,projectId:reference.projectId,revisionHash:reference.revisionHash,entry,engine:reference.engine,name,parameters,sourceFingerprint:reference.source.files.find((item:any)=>item.path===entry).sha256,license:reference.license,testStatus:'pending',promotionStatus:'candidate'};
  return this.saveLibraryRecord({kind:'motion',title:name,description,tags:['动效组件候选'],data,metadata:{componentCandidate:data},status:'candidate',license:reference.license});
 }
 /** Compact, project-independent index of reusable material for Agents. */
 indexEntries({limit=80,statuses=['approved','candidate']}:{limit?:number;statuses?:string[]}={}){
  const assets:any[]=this.store.libraryAssets();
  // Raw SVG companions of a vector PNG preview are not listed separately.
  // Draft/QA artwork and the raw SVG companions of vector previews stay
  // archived but are not offered to Agents as reusable material.
  const usable=assets.filter(asset=>statuses.includes(asset.status)&&!asset.metadata?.creativeCase&&!asset.metadata?.componentCandidate&&!asset.vectorOf&&!isFoundationArtifact(asset.sources?.[0]?.relativePath||''));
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
  const creativeCase=asset.metadata?.creativeCase;
  if(creativeCase){
   const otherCases=this.store.libraryAssets().flatMap((item:any)=>item.metadata?.creativeCase?[item.metadata.creativeCase]:[]);
   for(const relative of new Set<any>([creativeCase.source?.frozenRoot,creativeCase.preview?.frozenRoot])){
    if(typeof relative!=='string'||!/^case-files\/[a-f0-9]{64}$/.test(relative)||otherCases.some((item:any)=>[item.source?.frozenRoot,item.preview?.frozenRoot].includes(relative)))continue;
    const target=path.join(this.root,relative),canonical=await realpath(target).catch(()=>null),root=await realpath(this.root);
    if(canonical===path.join(root,relative))await rm(target,{recursive:true,force:true});
   }
  }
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
