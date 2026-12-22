import {stat} from 'node:fs/promises';
import {createReadStream} from 'node:fs';
import {createHash} from 'node:crypto';
import {relativeAssetPath} from '../../../../packages/shared/src/assets.ts';
import {analyzeAsset} from './analyzer.ts';

// Cache true content digests by a local file identity, not by mtime alone.
// ctime/ino prevent a same-size overwrite with restored mtime from reusing
// analysis; hashing is streamed and only repeated for changed identities.
const identity=(info:any)=>[info.dev,info.ino,info.size,info.mtimeMs,info.ctimeMs].join(':');
export async function assetFingerprint(file:string,prior?:any){
 for(let attempt=0;attempt<2;attempt++){
  const before=await stat(file);if(!before.isFile())throw new Error('素材不是普通文件');
  const statKey=identity(before);
  if(prior?._statKey===statKey&&/^sha256:[a-f0-9]{64}$/.test(prior._fingerprint))return {statKey,fingerprint:prior._fingerprint};
  const digest=createHash('sha256');
  for await(const chunk of createReadStream(file))digest.update(chunk);
  const after=await stat(file);
  if(identity(after)===statKey)return {statKey,fingerprint:'sha256:'+digest.digest('hex')};
 }
 throw new Error('素材在读取时发生变化，请重试');
}

export async function assetManifestFor(project:any){
 const previous=project.assetManifest;
 const byPath=new Map<string,any>((previous?.assets||[]).map((record:any)=>[record.relativePath,record]));
 const records:any[]=[];
 const assets=project.assets||[];
 // Small bounded batches preserve upload order without serial ffprobe waits.
 // Creative preparation never extracts frames automatically; explicit analysis
 // and the Agent's existing tools can opt into frame extraction as needed.
 const prepare=async(asset:any)=>{
  const relativePath=relativeAssetPath(asset),prior=byPath.get(relativePath);
  try{
   const {fingerprint,statKey}=await assetFingerprint(asset.path,prior);
   if(prior?._fingerprint===fingerprint&&prior.relativePath===relativePath){
    return {...prior,path:asset.path,_statKey:statKey,source:asset.source||prior.source,license:asset.license||prior.license};
   }
   const record=await analyzeAsset(asset,{probeTimeoutMs:5000});
   // Refuse to associate analysis with a different source revision.
   const checked=await assetFingerprint(asset.path,{_statKey:statKey,_fingerprint:fingerprint});
   if(checked.fingerprint!==fingerprint)throw new Error('分析期间素材发生变化，请重试');
   return {...record,_fingerprint:fingerprint,_statKey:checked.statKey};
  }catch(error:any){
   return {id:asset.id||relativePath,type:'other',relativePath,duration:null,
    metadata:{size:0},description:'',inference:null,
    source:asset.source||{kind:'user_upload'},license:asset.license||{status:'pending_review'},
    analysisStatus:'unreadable',analysisError:`素材分析未完成（不阻塞创作）：${error.message}`,path:asset.path,
    addedAt:new Date().toISOString(),_fingerprint:'unavailable'};
  }
 };
 for(let start=0;start<assets.length;start+=4)records.push(...await Promise.all(assets.slice(start,start+4).map(prepare)));
 const fingerprint=createHash('sha256').update(JSON.stringify(records.map((record:any)=>({path:record.relativePath,content:record._fingerprint,source:record.source,license:record.license})).sort((a:any,b:any)=>a.path.localeCompare(b.path)))).digest('hex');
 // Assets that were already removed from the project don't linger in the manifest.
 const manifest:any={schemaVersion:1,assets:records,_fingerprint:fingerprint,generatedAt:new Date().toISOString(),note:'type、duration、metadata 与 keyframes 来自 FFprobe/FFmpeg/文本解析；description 只来自经证据支持的 AI 或用户推断。'};
 project.assetManifest=project.analysis=manifest;
 return manifest;
}
