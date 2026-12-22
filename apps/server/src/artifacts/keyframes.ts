import {readFile,mkdir,copyFile} from 'node:fs/promises';
import {readFileSync,realpathSync} from 'node:fs';
import {createHash} from 'node:crypto';
import path from 'node:path';
import {assert,hash} from '../../../../packages/shared/src/contracts.ts';
import {safeFile,fileHash} from './collector.ts';
import {run} from '../agents/process.ts';

/** Read real frame evidence without requiring a video project or invented timings. */
export async function collectKeyframes(cwd:string,signal?:AbortSignal):Promise<any>{
 let frames:any[],indexPath:string;
 try{
  indexPath=await safeFile(cwd,'keyframes.json');
 }catch(error:any){
  if(error.code!=='ENOENT')throw error;
  indexPath=await safeFile(cwd,'storyboard.json');
 }
 const document=JSON.parse(await readFile(indexPath,'utf8'));
 frames=Array.isArray(document.frames)?document.frames:(document.scenes||[]).flatMap((scene:any)=>(scene.keyframes||[]).map((frame:any)=>({...typeof frame==='string'?{path:frame}:frame,sceneId:scene.id})));
 assert(frames.length>0,'没有可审核的关键帧，请生成实际图片并登记');
 const artifacts:any[]=[{path:path.basename(indexPath),sha256:await fileHash(indexPath),type:'data'}];
 const scenes=new Map<string,any>();
 for(const [index,frame] of frames.entries()){
  assert(typeof frame.path==='string'&&/\.(png|jpe?g|webp|gif|svg)$/i.test(frame.path),'关键帧必须指向工程内图片');
  const file=await safeFile(cwd,frame.path);
  await run('ffmpeg',['-v','error','-i',file,'-frames:v','1','-f','null','-'],{signal,timeout:30000});
  const sha256=await fileHash(file);
  artifacts.push({path:frame.path,sha256,type:'image'});
  const id=String(frame.sceneId||frame.paragraphId||'frame-'+(index+1));
  if(!scenes.has(id))scenes.set(id,{id,keyframes:[]});
  scenes.get(id).keyframes.push({path:frame.path,label:frame.label||'',source:frame.source||'project',sha256,verified:true});
 }
 return {schemaVersion:1,engine:'keyframes',workDir:cwd,stage:'keyframes',artifacts,storyboard:{scenes:[...scenes.values()]},warnings:[]};
}

/** Approval is synchronous, so check exact reviewed bytes within the same transaction. */
export function assertKeyframesUnchanged(revision:any){
 const root=realpathSync(revision.cwd);
 assert(revision.artifactManifest?.engine==='keyframes','关键帧没有经过实际核验');
 for(const item of revision.artifactManifest.artifacts){
  const file=realpathSync(path.resolve(root,item.path));
  assert(file.startsWith(root+path.sep),'关键帧路径越界');
  assert(createHash('sha256').update(readFileSync(file)).digest('hex')===item.sha256,'关键帧或索引发生变化，请重新生成并审核');
 }
}


/** Each reviewable frame version owns its exact bytes, including its index. */
export async function snapshotKeyframes(cwd:string,projectDir:string,jobId:string,manifest:any){
 const root=path.join(projectDir,'.studio','keyframes',jobId,hash(manifest.artifacts));
 for(const item of manifest.artifacts){
  const source=await safeFile(cwd,item.path);
  const target=path.join(root,item.path);
  await mkdir(path.dirname(target),{recursive:true});
  await copyFile(source,target);
  assert(await fileHash(target)===item.sha256,'关键帧在保存版本时发生变化，请重试');
 }
 return root;
}
