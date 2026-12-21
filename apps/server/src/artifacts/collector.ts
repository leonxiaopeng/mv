import {readdir,lstat,readFile,realpath} from 'node:fs/promises';
import {createReadStream} from 'node:fs';
import {createHash} from 'node:crypto';
import path from 'node:path';
import {assert,validateArtifact} from '../../../../packages/shared/src/contracts.ts';
const excluded=new Set(['node_modules','.git','player','.studio-render','.studio-tmp','.studio-home','.studio-cache','previews','output','out','editor','workspace','.studio','review','.runtime','ai_runtime']);
// Paths the platform writes into every task directory; they are not the agent's
// output and must not enter the artifact hash.
const injected=new Set(['motion-registry.json','asset-manifest.json','keyframes','isolation.sb','agent-transcript.log','approved-plan.json','creative-plan.json','plan.json','approved-storyboard.json','creative-script.json','asset-finder.mjs','.asset-finder.json','found-assets.json','manifest.json','render-manifest.json']);
export async function fileHash(filename:string){const sum=createHash('sha256');for await(const chunk of createReadStream(filename))sum.update(chunk);return sum.digest('hex')}
export async function safeFile(root:string,relative:string){assert(typeof relative==='string'&&relative.length&&!path.isAbsolute(relative),'产物路径必须为相对路径');const file=path.resolve(root,relative);assert(file.startsWith(path.resolve(root)+path.sep),'产物路径越界');const resolved=await realpath(file);assert(resolved.startsWith(await realpath(root)+path.sep),'产物符号链接越界');assert((await lstat(file)).isFile(),'产物必须是普通文件');return file}
export class IndexedArtifactAdapter {
 id='talkcraft-artifacts';
 async check(){return {id:this.id,formats:['studio-artifacts.json','artifact.json']}}
 async discover(workDir:string){
  const artifacts=[],root=await realpath(workDir);
  const walk=async(dir:string)=>{for(const item of await readdir(path.join(workDir,dir),{withFileTypes:true})){
   if(excluded.has(item.name)||(dir===''&&injected.has(item.name)))continue;
   const relative=path.join(dir,item.name);
   if(relative==='skills_producer/context'||relative.startsWith('skills_producer/context/'))continue;
   if(item.isSymbolicLink()){
    // Skill templates commonly mirror public assets with symlinks inside the
    // work directory. The symlink itself is not an artifact (its target files
    // are collected under their real path), but links escaping the work
    // directory are still rejected.
    let resolved:string;
    try{resolved=await realpath(path.join(workDir,relative))}catch{throw new Error('产物中存在无效符号链接：'+relative)}
    assert(resolved===root||resolved.startsWith(root+path.sep),'产物符号链接越界：'+relative);
    continue;
   }
   if(item.isDirectory())await walk(relative);else if(item.isFile()){const ext=path.extname(relative).toLowerCase();artifacts.push({path:relative,type:/\.(tsx?|jsx?)$/.test(ext)?'source':/\.(wav|mp3|m4a)$/.test(ext)?'audio':ext==='.srt'?'subtitle':ext==='.mp4'?'video':ext==='.json'?'metadata':'asset',sha256:await fileHash(path.join(workDir,relative))})}
  }};
  await walk('');return artifacts;
 }
 async normalize(artifacts:any[],context:any){
 const {workDir,stage}=context;const has=(p:string)=>artifacts.some(a=>a.path===p);
 // Three accepted shapes, in order of preference: an explicit index, a
 // storyboard-only project (rendered by the shared engine, timeline sidecar
 // optional), or the legacy artifact.json layout.
 let index:any;if(has('studio-artifacts.json'))index=JSON.parse(await readFile(await safeFile(workDir,'studio-artifacts.json'),'utf8'));
 else if(has('storyboard.json'))index={storyboard:'storyboard.json',engine:'timeline'};
 else {assert(has('artifact.json'),'未找到产物索引 studio-artifacts.json、标准 artifact.json 或 storyboard.json；不能猜测原生分镜格式');index={storyboard:'artifact.json',remotion:{root:'.',entry:'src/index.tsx',componentModule:has('src/video.tsx')?'src/video.tsx':undefined,componentExport:'Video',compositionId:'Video'}}}
 // A timeline project has no per-video Remotion source: the shared engine
 // renders it. An explicit `timeline`/`engine` field, a storyboard-only layout,
 // or a bare timeline.json (when no Remotion project is indexed) selects it;
 // an indexed Remotion project with nothing else stays native.
 const engine=index.engine||(index.timeline?'timeline':index.nmt?'nmt':index.remotion?'native':index.comp?'comp':has('storyboard.json')?'timeline':'native');
 const timelineIndex=engine==='timeline'?(typeof index.timeline==='string'?index.timeline:has('timeline.json')?'timeline.json':null):null;
 if(engine==='timeline'&&!timelineIndex)assert(has('storyboard.json'),'时间轴工程必须提供 storyboard.json');
 if(timelineIndex)await safeFile(workDir,timelineIndex);
 let nmt:any=null;
 if(engine==='nmt'){
  assert(index.nmt&&typeof index.nmt.entry==='string','nmt 引擎必须索引 nmt.entry');
  nmt=index.nmt;await safeFile(workDir,nmt.entry);
  for(const file of nmt.dependencies||[])await safeFile(workDir,file);
  for(const segment of Object.values(nmt.scenes||{}) as any[]){await safeFile(workDir,segment.entry);for(const file of segment.dependencies||[])await safeFile(workDir,file)}
 }
 let comp:string|null=null,audio:string|null=null;
 if(engine==='comp'){
  assert(typeof index.comp==='string'&&index.comp.trim(),'comp 引擎必须在 studio-artifacts.json 写 comp 路径');
  await safeFile(workDir,index.comp);
  comp=index.comp;
  if(index.audio!==undefined){assert(typeof index.audio==='string'&&index.audio.trim(),'audio 路径无效');await safeFile(workDir,index.audio);audio=index.audio}
 }
 const storyboard=validateArtifact(JSON.parse(await readFile(await safeFile(workDir,index.storyboard),'utf8')),engine==='timeline'?'storyboard':stage);
 let source:any=null;if(index.remotion){const root=path.resolve(workDir,index.remotion.root||'.');assert(root===path.resolve(workDir)||root.startsWith(path.resolve(workDir)+path.sep),'Remotion 根目录越界');await safeFile(root,index.remotion.entry);if(index.remotion.componentModule)await safeFile(root,index.remotion.componentModule);source={...index.remotion,root:path.relative(workDir,root)||'.'};storyboard.entry=source.entry;storyboard.compositionId=source.compositionId}
 let preview:string|null=index.preview||null;
 if(preview){
  try{await safeFile(workDir,preview)}catch(error:any){
   if(error?.code!=='ENOENT')throw error;
   // `preview` is an optional index entry: the Skill may declare where its own
   // render would go before the platform renders from the native source. A
   // missing optional preview must not block collection when there is still a
   // buildable Remotion project or timeline to render.
   if(!source&&engine!=='timeline'&&engine!=='comp'&&engine!=='nmt')throw new Error('索引的 preview 文件不存在，且没有可渲染的 Remotion 工程或时间轴：'+preview);
   preview=null;
  }
 }
 for(const [relative,type] of [[index.storyboard,'metadata'],[timelineIndex,'metadata'],[comp,'source'],[audio,'audio'],[preview,'video']] as const){
  if(relative&&!has(relative)){
   const file=await safeFile(workDir,relative);
   artifacts.push({path:relative,type,sha256:await fileHash(file)});
  }
 }
 const warnings:string[]=[];
 const shotbookCandidate=typeof index.shotbook==='string'?index.shotbook:(typeof storyboard.shotbook==='string'?storyboard.shotbook:null);
 let shotbookRelative:string|null=null;
 if(shotbookCandidate){
  try{await safeFile(workDir,shotbookCandidate);shotbookRelative=shotbookCandidate}
  catch(error:any){warnings.push(`索引的 SHOTBOOK 文件不存在，已忽略该索引项：${shotbookCandidate}`)}
 }
 const motionSources:Record<string,string>={};
 if(index.motionSources!==undefined&&index.motionSources&&typeof index.motionSources==='object'&&!Array.isArray(index.motionSources)){
  for(const [cardId,value] of Object.entries(index.motionSources)){
   const relative=String(value||'');
   if(!relative.trim()){warnings.push('motionSources 路径为空：'+cardId);continue}
   try{await safeFile(workDir,relative);motionSources[cardId]=relative}
   catch(error:any){warnings.push(`motionSources 未找到工程内卡片源码，已保留声明：${cardId} → ${relative}`)}
  }
 }else if(index.motionSources!==undefined){warnings.push('motionSources 不是映射，已忽略')}
 if(!preview&&!source&&engine!=='timeline'&&engine!=='comp'&&engine!=='nmt'){
  // Nothing indexed that can render; report the missing contract without
  // pretending a film exists.
  throw new Error('没有可播放预览、可构建的 Remotion 工程、时间轴或 comp 合成');
 }
 return {schemaVersion:1,artifacts,storyboard,source,preview,timeline:timelineIndex,comp,audio,shotbook:shotbookRelative,motionSources,warnings,engine,nmt,workDir,stage};
 }
 async validate(manifest:any){validateArtifact(manifest.storyboard,manifest.engine==='timeline'?'storyboard':manifest.stage);for(const item of manifest.artifacts)await safeFile(manifest.workDir,item.path);return manifest}
 async collect(workDir:string,stage:string){return this.validate(await this.normalize(await this.discover(workDir),{workDir,stage}))}
 async verify(manifest:any){for(const item of manifest.artifacts)assert(await fileHash(await safeFile(manifest.workDir,item.path))===item.sha256,'批准后的产物文件发生变化：'+item.path);return true}
}
