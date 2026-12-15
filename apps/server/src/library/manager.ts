import {randomUUID} from 'node:crypto';
import {copyFile,mkdir,readdir,realpath,stat,unlink,lstat} from 'node:fs/promises';
import path from 'node:path';
import {fileHash} from '../artifacts/collector.ts';
import {probeMedia} from '../assets/analyzer.ts';
import type {LibraryAsset,LibraryKind,LibrarySource,LibraryStatus} from '../../../../packages/shared/src/types.ts';

const imageExt=new Set(['.png','.jpg','.jpeg','.webp','.gif','.svg','.bmp','.tiff']);
const videoExt=new Set(['.mp4','.webm','.mov','.mkv','.m4v','.avi']);
const audioExt=new Set(['.wav','.mp3','.m4a','.aac','.flac','.ogg','.aiff','.aif']);
const documentExt=new Set(['.srt','.vtt','.md','.txt','.json','.csv','.pdf','.doc','.docx','.xlsx','.pptx']);
const excludedDirs=new Set(['node_modules','.git','player','.studio-render','keyframes','.npm','.npm-cache','.qa','dist','.runtime','__MACOSX']);
const ingestKinds=new Set<LibraryKind>(['image','video','audio','music','sfx']);
const libraryStatuses=new Set<LibraryStatus>(['candidate','approved','rejected']);
const maxScanFiles=120,maxScanBytes=500*1024*1024;

export function mimeForLibrary(file:string){
 const ext=path.extname(file).toLowerCase();
 return ({'.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp','.gif':'image/gif','.svg':'image/svg+xml','.bmp':'image/bmp','.tiff':'image/tiff','.mp4':'video/mp4','.webm':'video/webm','.mov':'video/quicktime','.mkv':'video/x-matroska','.m4v':'video/mp4','.wav':'audio/wav','.mp3':'audio/mpeg','.m4a':'audio/mp4','.aac':'audio/aac','.flac':'audio/flac','.ogg':'audio/ogg','.aiff':'audio/aiff','.aif':'audio/aiff','.srt':'text/plain','.vtt':'text/vtt','.md':'text/markdown','.txt':'text/plain','.json':'application/json','.pdf':'application/pdf'}[ext]||'application/octet-stream');
}

/** Classify a file by extension and path hints. Audio directories named
 *  "音效"/sfx are sound effects; bgm/music/score are music; other audio is
 *  kept as generic audio (speech, narration, mixes). */
export function classifyLibraryKind(relativePath:string):LibraryKind{
 const ext=path.extname(relativePath).toLowerCase();
 if(imageExt.has(ext))return 'image';
 if(videoExt.has(ext))return 'video';
 if(audioExt.has(ext)){
  const text=relativePath.toLowerCase();
  if(/(?:^|\/)[^/]*(?:sfx|音效|sound[-_ ]?effects?|foley|impact|whoosh|click|pop|transition|stamp|thump|drop|打脸|转场)[^/]*(?:\/|$)/.test(text))return 'sfx';
  if(/(?:^|\/)[^/]*(?:bgm|music|音乐|配乐|score|soundtrack|song|theme)[^/]*(?:\/|$)/.test(text))return 'music';
  return 'audio';
 }
 if(documentExt.has(ext))return 'document';
 return 'other';
}

function sourceKey(source:LibrarySource){return [source.origin,source.projectId||'',source.jobId||'',source.relativePath||''].join('|')}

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
    const haystack=[asset.title,asset.description,...(asset.tags||[]),...(asset.sources||[]).map((source:any)=>source.relativePath||''),asset.file].join(' ').toLowerCase();
    if(!haystack.includes(needle))return false;
   }
   return true;
  });
  return {assets,counts,generatedAt:new Date().toISOString()};
 }

 async ingestFile({file,allowedRoot,kind,title,description='',tags=[],origin='generated',license,source,status='candidate'}:{file:string;allowedRoot?:string;kind?:LibraryKind;title?:string;description?:string;tags?:string[];origin?:LibrarySource['origin'];license?:any;source?:Partial<LibrarySource>;status?:LibraryStatus}){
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
   const entry:LibrarySource={origin,relativePath:source?.relativePath,at:new Date().toISOString(),...source} as LibrarySource;
   const known=new Set((existing.sources||[]).map(sourceKey));
   if(!known.has(sourceKey(entry))){
    existing.sources=[...(existing.sources||[]),entry];
    existing.updatedAt=new Date().toISOString();
    this.store.libraryAsset(existing);
   }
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
   tags:[...new Set(tags.filter(Boolean))],
   status:libraryStatuses.has(status)?status:'candidate',
   license:license||{status:'pending_review',note:origin==='generated'?'AI 生成或任务产物，复用前请确认授权与事实准确性':'授权状态待确认'},
   file:relative,
   size:info.size,
   mime:mimeForLibrary(resolved),
   metadata:{},
   sources:[{origin,at:now,...source}],
   usageCount:0,
   createdAt:now,
   updatedAt:now,
  };
  if(ingestKinds.has(resolvedKind)){
   try{
    const probe=await probeMedia(resolved);
    if(probe.durationSeconds)record.durationSeconds=probe.durationSeconds;
    if(probe.width)record.width=probe.width;
    if(probe.height)record.height=probe.height;
    record.metadata={codec:probe.codec,sampleRate:probe.sampleRate,channels:probe.channels,format:probe.probe?.format};
   }catch{}
  }
  this.store.libraryAsset(record);
  return {asset:record,deduplicated:false};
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
    const tags=[job.stage==='storyboard'?'分镜产出':'制作产出',...parentDirs];
    const result=await this.ingestFile({
     file:candidate.file,allowedRoot:cwd,kind,title:path.basename(candidate.relative),tags,
     origin:'generated',
     source:{projectId:project.id,projectTitle:project.title,jobId:job.id,stage:job.stage,sceneId:job.sceneId,agentId:provenance.agentId||stageConfig.agent,skillId:provenance.skillId||stageConfig.skill,relativePath:candidate.relative},
    });
    (result.deduplicated?deduplicated:added).push(result.asset);
   }catch(error:any){errors.push({file:candidate.relative,error:error.message})}
  }
  return {added,deduplicated,skipped,errors,scanned:candidates.length};
 }

 update(id:string,input:any){
  const asset=this.get(id);
  if(input.title!==undefined){const title=String(input.title).trim();if(title)asset.title=title}
  if(input.description!==undefined)asset.description=String(input.description);
  if(input.tags!==undefined){
   const values=Array.isArray(input.tags)?input.tags:String(input.tags).split(/[,，]/);
   asset.tags=[...new Set(values.map((tag:any)=>String(tag).trim()).filter(Boolean))];
  }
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

 async remove(id:string){
  const asset=this.get(id);
  this.store.deleteLibraryAsset(id);
  try{const file=await this.filePath(asset);await unlink(file)}catch{}
  return {ok:true,id};
 }
}
