import {readdir,lstat,readFile,realpath,stat} from 'node:fs/promises';
import {createReadStream} from 'node:fs';
import {createHash} from 'node:crypto';
import path from 'node:path';
import {run} from '../agents/process.ts';
import {assert,validateArtifact} from '../../../../packages/shared/src/contracts.ts';
const excluded=new Set(['node_modules','.git','player','.studio-render','.studio-tmp','.studio-home','.studio-cache','previews','output','out','editor','workspace','.studio','review','.runtime','__pycache__']);
// Paths the platform writes into every task directory; they are not the agent's
// output and must not enter the artifact hash.
const injected=new Set(['motion-registry.json','asset-manifest.json','keyframes','isolation.sb','agent-transcript.log','approved-plan.json','creative-plan.json','plan.json','approved-storyboard.json','creative-script.json','asset-finder.mjs','.asset-finder.json','found-assets.json','manifest.json','render-manifest.json','sound-tools.json','sound-library.json','library-index.json','check-material-draft.mjs','task.json','asset-finder.json','page-capture.mjs','sfx-source.py']);
export const injectedContextFiles=injected;
export async function fileHash(filename:string){const sum=createHash('sha256');for await(const chunk of createReadStream(filename))sum.update(chunk);return sum.digest('hex')}
export async function safeFile(root:string,relative:string){
 assert(typeof relative==='string'&&relative.length&&!path.isAbsolute(relative),'产物路径必须为相对路径');
 const file=path.resolve(root,relative);
 assert(file.startsWith(path.resolve(root)+path.sep),'产物路径越界');
 const resolved=await realpath(file);
 assert(resolved.startsWith(await realpath(root)+path.sep),'产物符号链接越界');
 // A symlink whose target stays inside the workspace is legitimate: user
 // material is linked into public/assets instead of being copied.
 assert((await stat(file)).isFile(),'产物必须是普通文件');
 return file;
}

const posix=(value:string)=>value.replace(/\\/g,'/');
const privateDirs=new Set(['node_modules','codex-state','claude-state','review','__pycache__']);
const privateFiles=/^(?:auth\.json|credentials(?:\..*)?|secrets?(?:\..*)?|config\.toml|isolation\.sb|agent-transcript\.log|task\.json|approved-plan\.json|approved-storyboard\.json|content-facts\.json|studio-artifacts\.json)$/i;

/** Only authored media/source may cross the browser boundary. Check both the
 * logical path and the real relative path, including linked parent paths. */
export function previewPath(value:unknown):string|null{
 if(typeof value!=='string'||!value||path.posix.isAbsolute(posix(value))||path.win32.isAbsolute(value))return null;
 const relative=posix(value).replace(/^\.\//,'');
 const pieces=relative.split('/');
 if(pieces.some(piece=>!piece||piece.startsWith('.')||privateDirs.has(piece.toLowerCase())))return null;
 const name=pieces.at(-1)!;
 if(privateFiles.test(name)||/\.(?:db|sqlite3?|log|pem|key|p12|pfx)(?:[-.]|$)/i.test(name))return null;
 return relative;
}
export async function safePreviewFile(cwd:string,relative:unknown){
 const clean=previewPath(relative);if(!clean)return null;
 try{
  const checked=await safeFile(cwd,clean);
  const real=await realpath(checked),root=await realpath(cwd);
  if(!previewPath(posix(path.relative(root,real))))return null;
  return {relative:clean,file:real};
 }catch{return null}
}

const localReferencePattern=/(?:src|href)\s*=\s*["']([^"'#?]+)["']|url\(\s*["']?([^"')]+)["']?\s*\)|import\s+(?:[^'"]*from\s+)?["']([^"']+)["']|require\(\s*["']([^"']+)["']\s*\)/g;
const isLocalReference=(value:string)=>value&&!/^(?:https?:|data:|blob:|about:|#|\/\/)/i.test(value)&&!value.startsWith('/api/');

async function listFiles(root:string,relative='',out:string[]=[],maxDepth=8,depth=0):Promise<string[]>{
 if(depth>maxDepth)return out;
 let entries:any[]=[];try{entries=await readdir(path.join(root,relative),{withFileTypes:true})}catch{return out}
 for(const item of entries){
  if(excluded.has(item.name)||item.name.startsWith('.')||privateDirs.has(item.name.toLowerCase())||privateFiles.test(item.name)&&item.name!=='studio-artifacts.json')continue;
  if(relative===''&&injected.has(item.name))continue;
  const child=relative?posix(path.join(relative,item.name)):item.name;
  if(child==='skills_producer/context'||child.startsWith('skills_producer/context/'))continue;
  if(item.isSymbolicLink()){
   // Skill templates commonly mirror public assets with symlinks inside the
   // work directory. The symlink itself is not an artifact; escaping links are
   // rejected.
   let resolved:string;
   try{resolved=await realpath(path.join(root,child))}catch{throw new Error('产物中存在无效符号链接：'+child)}
   const canonicalRoot=await realpath(root);
   assert(resolved===canonicalRoot||resolved.startsWith(canonicalRoot+path.sep),'产物符号链接越界：'+child);
   // A link to a file inside the workspace is an in-place material reference:
   // collect the file's bytes like any other artifact. Directory links are
   // scaffolds and are not artifacts.
   if((await stat(resolved)).isFile())out.push(child);
   continue;
  }
  if(item.isDirectory())await listFiles(root,child,out,maxDepth,depth+1);
  else if(item.isFile())out.push(child);
 }
 return out;
}

/** Find escaping symlinks anywhere in the workspace without hashing files. */
async function assertWorkspaceLinks(root:string,relative='',depth=0){
 // Check the immediate workspace boundary; deeper participating links are
 // checked by listFiles and the actual dependency collection.
 if(depth>1)return;
 let entries:any[]=[];try{entries=await readdir(path.join(root,relative),{withFileTypes:true})}catch{return}
 const canonicalRoot=await realpath(root);
 for(const item of entries){
  if(excluded.has(item.name))continue;
  if(item.name==='skills_producer'||item.name==='node_modules')continue;
  const child=relative?path.join(relative,item.name):item.name;
  if(item.isSymbolicLink()){
   let resolved:string;
   try{resolved=await realpath(path.join(root,child))}catch{throw new Error('产物中存在无效符号链接：'+posix(child))}
   assert(resolved===canonicalRoot||resolved.startsWith(canonicalRoot+path.sep),'产物符号链接越界：'+posix(child));
   continue;
  }
  if(item.isDirectory())await assertWorkspaceLinks(root,child,depth+1);
 }
}

function extractReferences(source:string){
 const out=new Set<string>();
 for(const match of source.matchAll(localReferencePattern)){
  const value=(match[1]||match[2]||match[3]||match[4]||'').trim();
  if(isLocalReference(value))out.add(posix(value.replace(/^\.\//,'')));
 }
 return [...out];
}

async function dependencyClosure(cwd:string,seeds:string[]){
 const seen=new Set<string>();const queue=[...seeds].filter(Boolean);
 while(queue.length){
  const relative=posix(queue.shift()!).replace(/^\/+/,'');
  if(!relative||seen.has(relative)||relative.split('/').includes('..'))continue;
  const safe=await safePreviewFile(cwd,relative);if(!safe)continue;
  const file=safe.file;
  seen.add(relative);
  if(!/\.(html?|css|m?js|cjs|jsx?|tsx?|svg|json|xml)$/i.test(relative))continue;
  try{
   const info=await stat(file);if(info.size>2_000_000)continue;
   const source=await readFile(file,'utf8');
   const base=path.posix.dirname(relative);
   for(const ref of extractReferences(source)){
    const resolved=path.posix.normalize(ref.startsWith('/')?ref.slice(1):path.posix.join(base,ref));
    if(resolved.startsWith('..'))continue;
    if(!seen.has(resolved))queue.push(resolved);
   }
   // References inside JS/JSON strings (e.g. audio paths in data or cue lists).
   for(const match of source.matchAll(/["'](public\/assets\/[^"']+)["']/g)){const value=match[1];if(!seen.has(value))queue.push(value)}
   for(const match of source.matchAll(/["']((?:assets|audio|images|videos?)\/[^"'\s]+\.(?:png|jpe?g|webp|gif|svg|mp4|webm|mov|wav|mp3|m4a|ogg|ttf|otf|woff2?))["']/gi)){
    const candidate=path.posix.normalize(path.posix.join(base,match[1]));
    if(!candidate.startsWith('..')&&!seen.has(candidate))queue.push(candidate);
    const inPublic='public/'+match[1];if(!seen.has(inPublic))queue.push(inPublic);
   }
  }catch{}
 }
 return [...seen];
}

async function addArtifact(artifacts:any[],cwd:string,relative:string,type?:string){
 const normalized=posix(relative).replace(/^\.\//,'');
 if(!normalized||artifacts.some(item=>item.path===normalized))return;
 // Symlinked mirrors resolve to their real path, which is collected once.
 const file=await safeFile(cwd,normalized);
 if(!['studio-artifacts.json','artifact.json'].includes(normalized))assert(await safePreviewFile(cwd,normalized),'产物包含不可公开的运行目录或越界依赖：'+normalized);
 const ext=path.extname(normalized).toLowerCase();
 artifacts.push({path:normalized,type:type||(/\.(tsx?|jsx?)$/.test(ext)?'source':/\.(wav|mp3|m4a|ogg)$/.test(ext)?'audio':ext==='.srt'||ext==='.vtt'?'subtitle':ext==='.mp4'||ext==='.webm'||ext==='.mov'?'video':ext==='.json'?'metadata':'asset'),sha256:await fileHash(file)});
}

async function readIndex(cwd:string){
 for(const name of ['studio-artifacts.json','artifact.json']){
  try{
   const raw=await readFile(await safeFile(cwd,name),'utf8');
   const parsed=JSON.parse(raw);
   if(parsed&&typeof parsed==='object'&&!Array.isArray(parsed))return {name,index:parsed};
  }catch(error:any){
   if(error?.code!=='ENOENT')throw error;
  }
 }
 return null;
}

/** Derive actual media timing when an indexed movie is the work itself. */
async function indexedVideoMetadata(cwd:string,relative:string){
 const safe=await safePreviewFile(cwd,relative);if(!safe)return null;
 const ext=path.extname(safe.file).toLowerCase(),format=ext==='.webm'?'matroska':ext==='.mov'||ext==='.mp4'?'mov':null;if(!format)return null;
 try{
  const info=JSON.parse(await run('ffprobe',['-v','error','-show_entries','format=duration:stream=codec_type,width,height,r_frame_rate','-of','json','-protocol_whitelist','file,pipe','-f',format,'-i',safe.file],{timeout:15000}));
  const video=info.streams?.find((item:any)=>item.codec_type==='video');
  const [numerator,denominator=1]=String(video?.r_frame_rate||'0/1').split('/').map(Number);
  const media={fps:numerator/denominator,width:Number(video?.width),height:Number(video?.height),durationSeconds:Number(info.format?.duration)};
  return Object.values(media).every(value=>Number.isFinite(value)&&value>0)?media:null;
 }catch{return null}
}
const validNumber=(value:any)=>Number.isFinite(Number(value))&&Number(value)>0;
function declaredBoard(index:any,media:any,engine:string){
 const actual={fps:media?.fps??index?.fps,width:media?.width??index?.width,height:media?.height??index?.height,durationSeconds:media?.durationSeconds??index?.durationSeconds};
 const fps=validNumber(actual.fps)?Math.min(60,Math.max(1,Math.round(Number(actual.fps)))):null;
 const geometry=Boolean(fps&&validNumber(actual.width)&&validNumber(actual.height));
 const scenes=Array.isArray(index?.scenes)?index.scenes:[];
 const realDuration=geometry&&validNumber(actual.durationSeconds)?Math.max(1,Math.round(Number(actual.durationSeconds)*fps!)):null;
 if(engine!=='html'&&!scenes.length&&!realDuration)throw new Error('缺少实际时长、帧率或画幅：请登记真实工程参数或提供已核验的预览');
 // A static webpage has no known time axis: retain an empty scene list and
 // clearly flag any display-canvas defaults as not observed media metadata.
 return {schemaVersion:1,fps:fps||30,width:geometry?Number(actual.width):1920,height:geometry?Number(actual.height):1080,scenes:scenes.length?scenes:realDuration?[{id:'full',startFrame:0,durationFrames:realDuration,narration:'',design:'作品整体',assets:[]}]:[],mediaMetadata:geometry?actual:null,metadataStatus:geometry?'declared-or-probed':'unknown'};
}

export class IndexedArtifactAdapter {
 id='talkcraft-artifacts';
 async check(){return {id:this.id,formats:['studio-artifacts.json','artifact.json','index.html','preview mp4']}}
 /** Selective discovery: only workspace structure checks plus candidate files.
  *  Real collection starts from the explicit index or known standard entries
  *  and walks only the referenced source trees/dependencies. */
 async discover(workDir:string){
  await assertWorkspaceLinks(workDir);
  const artifacts:any[]=[];const found=await readIndex(workDir);
  const index=found?.index||null;
  const seen=new Set<string>();
  const add=async(relative:string,type?:string)=>{const normalized=posix(relative).replace(/^\.\//,'');if(!normalized||seen.has(normalized))return;seen.add(normalized);try{await addArtifact(artifacts,workDir,normalized,type)}catch(error:any){if(error?.code!=='ENOENT')throw error}};
  if(found)await add(found.name,'metadata');
  // Legacy artifact.json layout: the project is a native Remotion source tree.
  if(index&&found?.name==='artifact.json'&&!index.remotion&&!index.nmt&&!index.comp&&!index.timeline&&!index.preview){
   for(const rootDir of ['.','src']){
    try{
     if(rootDir==='.'){for(const name of ['src/index.tsx','src/index.ts','src/video.tsx']){try{await safeFile(workDir,name);for(const file of await listFiles(workDir,'src'))await add(file);break}catch{}}}
    }catch{}
   }
  }
  const roots=new Set<string>();
  if(index){
   const strings=(value:any,key:string):string[]=>Array.isArray(value)?value.filter((item:any)=>typeof item==='string'):[];
   for(const entry of [index.storyboard,index.timeline,index.comp,index.audio,index.preview,index.video,index.html,index.shotbook].filter(item=>typeof item==='string'))await add(entry);
   for(const value of Object.values(index.motionSources||{}))if(typeof value==='string')await add(value);
   if(index.nmt&&typeof index.nmt==='object'){
    await dependencyClosure(workDir,[index.nmt.entry,...strings(index.nmt.dependencies,'dependencies'),...Object.values(index.nmt.scenes||{}).flatMap((segment:any)=>[segment?.entry,...strings(segment?.dependencies,'dependencies')]),...((index.nmt.audioTracks||[]).map((track:any)=>track?.file))].filter(Boolean) as string[]).then(async list=>{for(const file of list){if(file.startsWith('public/assets/')||file===index.nmt.entry||file.endsWith('.html'))await add(file);else await add(file)}});
    // Audio inputs are actual authored references, not everything in the
    // sound pool. Bind cue timing/index files and their used media to source
    // even before a live snapshot or encoded render has been registered.
    let audioBoard=index;
    if(typeof index.storyboard==='string'){try{audioBoard={...index,...JSON.parse(await readFile(await safeFile(workDir,index.storyboard),'utf8'))}}catch{}}
    const {previewSoundSeeds}=await import('./audio-mix.ts');
    const sound=await previewSoundSeeds(workDir,{...audioBoard,nmt:index.nmt});
    for(const file of sound.files)if(await safePreviewFile(workDir,file))await add(file,['sound-plan.json','audio/sfx-index.json'].includes(file)?'metadata':undefined);

   }
   if(index.remotion&&typeof index.remotion==='object'){
    const root=path.resolve(workDir,index.remotion.root||'.');
    assert(root===path.resolve(workDir)||root.startsWith(path.resolve(workDir)+path.sep),'Remotion 根目录越界');
    const relativeRoot=path.relative(workDir,root).replace(/\\/g,'/');
    for(const file of await listFiles(path.resolve(workDir),relativeRoot)){
     await add(file);
    }
    roots.add(relativeRoot||'.');
   }
   if(index.timeline||index.engine==='timeline'){
    const timelineFile=typeof index.timeline==='string'?index.timeline:(await stat(path.join(workDir,'timeline.json')).then(()=> 'timeline.json').catch(()=>null));
    if(timelineFile){
     await add(timelineFile);
     try{const timeline=JSON.parse(await readFile(path.join(workDir,timelineFile),'utf8'));for(const value of JSON.stringify(timeline).match(/["']([^"']+\.(?:png|jpe?g|webp|gif|svg|mp4|webm|mov|wav|mp3|m4a|ttf|otf|woff2?))["']/g)||[]){const rel=value.slice(1,-1);for(const candidate of [rel,path.posix.join('public',rel),path.posix.join('public/assets',rel)]){try{await safeFile(workDir,candidate);await add(candidate)}catch{}}}}catch{}
    }
   }
   if(index.comp){
    await dependencyClosure(workDir,[index.comp,index.audio].filter(Boolean) as string[]).then(async list=>{for(const file of list)await add(file)});
   }
   if(index.engine==='html'||index.html||!index.engine&&!index.nmt&&!index.comp&&!index.timeline&&!index.remotion&&typeof index.html==='string'){
    const entry=typeof index.html==='string'?index.html:typeof index.entry==='string'?index.entry:'index.html';
    await dependencyClosure(workDir,[entry,...strings(index.dependencies,'dependencies')]).then(async list=>{for(const file of list)await add(file)});
   }
   if(index.storyboard){
    try{
     const board=JSON.parse(await readFile(await safeFile(workDir,index.storyboard),'utf8'));
     const refs=[...(board.scenes||[]).flatMap((scene:any)=>[...(scene.assets||[]),...(scene.keyframes||[]).map((frame:any)=>typeof frame==='string'?frame:frame?.path)]),board.narrationAsset].filter((item:any)=>typeof item==='string');
     for(const ref of refs){
      for(const candidate of [ref,path.posix.join('public/assets',ref),path.posix.join('public',ref)]){try{await safeFile(workDir,candidate);await add(candidate)}catch{}}
     }
    }catch{}
   }
  }else{
   // No explicit index: accept validated standard entries only.
   for(const name of ['storyboard.json','timeline.json','artifact.json']){try{await safeFile(workDir,name);await add(name)}catch{}}
   for(const candidate of ['src/index.tsx','src/index.ts','src/video.tsx','remotion/src/index.tsx','remotion/src/video.tsx']){try{await safeFile(workDir,candidate);await add(candidate);const root=path.dirname(path.dirname(candidate));for(const file of await listFiles(workDir,root))await add(file)}catch{}}
   try{await safeFile(workDir,'index.html');await dependencyClosure(workDir,['index.html']).then(async list=>{for(const file of list)await add(file)})}catch{}
  }
  // Native source may construct staticFile paths programmatically; keep its
  // public mirrors. Other engines have explicit/observed dependencies.
  const native=Boolean(index?.remotion||index?.engine==='native'||(!index&&artifacts.some(item=>/^(?:remotion\/)?src\/index\.tsx?$/.test(item.path))));
  if(native)for(const file of await listFiles(workDir,'public/assets')){try{await add(file)}catch{}}
  // Explicitly indexed preview-only or HTML deliverables always stay in the manifest.
  for(const extra of ['studio-artifacts.json','artifact.json']){try{await safeFile(workDir,extra);await add(extra,'metadata')}catch{}}
  return artifacts.sort((a,b)=>a.path.localeCompare(b.path));
 }
 async normalize(artifacts:any[],context:any){
  const {workDir,stage}=context;const has=(p:string)=>artifacts.some(a=>a.path===p);
  let index:any=null,indexName=null;
  for(const name of ['studio-artifacts.json','artifact.json']){
   if(has(name)){indexName=name;index=JSON.parse(await readFile(await safeFile(workDir,name),'utf8'));break}
  }
  const allPaths=new Set(artifacts.map(item=>item.path));
  // Legacy artifact.json is itself a storyboard object (no separate storyboard field).
  if(index&&indexName==='artifact.json'&&!index.storyboard&&Array.isArray(index.scenes)){
   index={...index,storyboard:indexName,remotion:{root:'.',entry:'src/index.tsx',componentModule:has('src/video.tsx')?'src/video.tsx':undefined,componentExport:'Video',compositionId:index.compositionId||'Video'}};
  }
  // Plain HTML work: explicit `html` entry/engine, or a root index.html that
  // declares the deterministic renderAt protocol.
  let htmlEntry:string|null=null;
  if(index?.html&&typeof index.html==='string')htmlEntry=index.html;
  else if(index?.engine==='html'&&typeof (index.entry||index.nmt?.entry)==='string')htmlEntry=index.entry||index.nmt.entry;
  else if(!index){
   if(allPaths.has('index.html'))htmlEntry='index.html';
   else if(allPaths.has('storyboard.json'))index={storyboard:'storyboard.json',engine:'timeline'};
   else if(allPaths.has('timeline.json'))index={timeline:'timeline.json',engine:'timeline'};
   else if(allPaths.has('artifact.json'))index={storyboard:'artifact.json',remotion:{root:'.',entry:'src/index.tsx',componentModule:allPaths.has('src/video.tsx')?'src/video.tsx':undefined,componentExport:'Video',compositionId:'Video'}};
   else if(has('remotion/src/index.tsx')||has('src/index.tsx')){const root=has('remotion/src/index.tsx')?'remotion':'.';index={engine:'native',remotion:{root,entry:'src/index.tsx',...(has(path.posix.join(root,'src/video.tsx'))?{componentModule:'src/video.tsx',componentExport:'Video'}:{}),compositionId:'Video'}};}
  }
  if(!index&&!htmlEntry)assert(false,'未找到产物索引 studio-artifacts.json、标准 HTML 入口、artifact.json 或 storyboard.json；不能猜测原生分镜格式');
  index=index||{};
  const engine=index.engine||(index.timeline?'timeline':index.nmt?'nmt':index.remotion?'native':index.comp?'comp':htmlEntry?'html':(index.preview||index.video)?'preview':index.storyboard?'timeline':'native');
  const timelineIndex=engine==='timeline'?(typeof index.timeline==='string'?index.timeline:has('timeline.json')?'timeline.json':null):null;
  if(engine==='timeline'&&!timelineIndex)assert(has('storyboard.json'),'时间轴工程必须提供 storyboard.json');
  if(timelineIndex)await safeFile(workDir,timelineIndex);
  let nmt:any=null;
  if(engine==='nmt'){
   assert(index.nmt&&typeof index.nmt.entry==='string','nmt 引擎必须索引 nmt.entry');
   nmt=index.nmt;for(const file of [nmt.entry,...(nmt.dependencies||[]),...Object.values(nmt.scenes||{}).flatMap((segment:any)=>[segment.entry,...(segment.dependencies||[])]),...(nmt.audioTracks||[]).map((track:any)=>track.file)])assert(await safePreviewFile(workDir,file),'NMT 产物入口或依赖缺失/越界：'+file);
  }
  let comp:string|null=null,audio:string|null=null;
  if(engine==='comp'){
   assert(typeof index.comp==='string'&&index.comp.trim(),'comp 引擎必须在 studio-artifacts.json 写 comp 路径');
   assert(await safePreviewFile(workDir,index.comp),'comp 入口缺失/越界：'+index.comp);comp=index.comp;
   if(index.audio!==undefined){assert(typeof index.audio==='string'&&index.audio.trim(),'audio 路径无效');assert(await safePreviewFile(workDir,index.audio),'comp 音轨缺失/越界：'+index.audio);audio=index.audio}
  }
  if(htmlEntry)assert(await safePreviewFile(workDir,htmlEntry),'HTML 入口缺失/越界：'+htmlEntry);
  // Storyboard is optional. When a renderable engine is indexed without a
  // storyboard, synthesize an in-memory single-range index (never written to disk).
  let storyboard:any=null,synthesizedBoard=false,observedMedia:any=null;
  if(typeof index.storyboard==='string'&&has(index.storyboard)){
   storyboard=validateArtifact(JSON.parse(await readFile(await safeFile(workDir,index.storyboard),'utf8')),engine==='timeline'?'storyboard':stage);
  }else if(index.storyboard){
   storyboard=validateArtifact(JSON.parse(await readFile(await safeFile(workDir,index.storyboard),'utf8')),engine==='timeline'?'storyboard':stage);
  }else{
   if(engine==='preview'&&(index.preview||index.video))observedMedia=await indexedVideoMetadata(workDir,index.preview||index.video);
   const preview=context.preview;
   if(!observedMedia&&preview?.verified&&!preview.stale&&preview.kind===engine&&Array.isArray(preview.inputFiles)&&preview.inputFiles.length){
    const available=new Map(artifacts.map(item=>[item.path,item.sha256]));
    if(preview.inputFiles.every((item:any)=>available.get(item.path)===item.sha256))observedMedia=preview.mediaConfig||null;
   }
   let declared=index;
   if(engine==='timeline'&&timelineIndex){try{const raw=JSON.parse(await readFile(await safeFile(workDir,timelineIndex),'utf8'));if(raw.fps&&raw.width&&raw.height)declared={...index,...raw}}catch{}}
   storyboard=validateArtifact(declaredBoard(declared,observedMedia,engine),stage);
   synthesizedBoard=true;
  }
  let source:any=null;
  if(index.remotion){
   const root=path.resolve(workDir,index.remotion.root||'.');assert(root===path.resolve(workDir)||root.startsWith(path.resolve(workDir)+path.sep),'Remotion 根目录越界');
   await safeFile(root,index.remotion.entry);if(index.remotion.componentModule)await safeFile(root,index.remotion.componentModule);
   source={...index.remotion,root:path.relative(workDir,root)||'.'};storyboard.entry=source.entry;storyboard.compositionId=source.compositionId;
   const baseRel=source.root==='.'?'':source.root;
   for(const relative of [path.posix.join(baseRel,source.entry),source.componentModule?path.posix.join(baseRel,source.componentModule):null].filter(Boolean) as string[]){
    if(!allPaths.has(relative)){try{await addArtifact(artifacts,workDir,relative,'source');allPaths.add(relative)}catch{}}
   }
   // Include the rest of the native source tree so edits are covered by approval hashes.
   for(const file of await listFiles(path.resolve(workDir),baseRel)){if(file.includes('/public/assets/'))continue;if(!allPaths.has(file)){try{await addArtifact(artifacts,workDir,file);allPaths.add(file)}catch{}}}
  }
  if(engine==='native'&&!source){
   // Standard Remotion entry discovered without an index.
   for(const candidate of [{root:'remotion',entry:'src/index.tsx'},{root:'.',entry:'src/index.tsx'}]){
    try{await safeFile(workDir,path.posix.join(candidate.root,candidate.entry));source={...candidate,componentModule:(await stat(path.join(workDir,candidate.root,'src/video.tsx')).catch(()=>null))?'src/video.tsx':undefined,componentExport:'Video',compositionId:'Video'};storyboard.entry=source.entry;storyboard.compositionId='Video';break}catch{}
   }
  }
  if(engine==='html'||engine==='nmt'){
   if(!storyboard.nmt&&nmt)storyboard.nmt=nmt;
   if(htmlEntry)storyboard.htmlEntry=htmlEntry;
  }
  if(engine==='comp'){
   storyboard.comp=comp;if(audio)storyboard.compAudio=audio;
  }
  let preview:string|null=typeof index.preview==='string'?index.preview:(typeof index.video==='string'?index.video:null);
  if(preview){
   try{await safeFile(workDir,preview)}catch(error:any){
    if(error?.code!=='ENOENT')throw error;
    if(!source&&engine!=='timeline'&&engine!=='comp'&&engine!=='nmt'&&engine!=='html')throw new Error('索引的 preview 文件不存在，且没有可渲染的 Remotion 工程或时间轴：'+preview);
    preview=null;
   }
  }
  for(const [relative,type] of [[index.storyboard,'metadata'],[timelineIndex,'metadata'],[comp,'source'],[audio,'audio'],[preview,'video'],[htmlEntry,'source'],[nmt?.entry,'source']] as const){
   if(relative&&!has(relative)){try{await addArtifact(artifacts,workDir,relative,type)}catch{}}
  }
  const warnings:string[]=[];
  const shotbookCandidate=typeof index.shotbook==='string'?index.shotbook:(typeof storyboard.shotbook==='string'?storyboard.shotbook:null);
  let shotbookRelative:string|null=null;
  if(shotbookCandidate){try{await safeFile(workDir,shotbookCandidate);shotbookRelative=shotbookCandidate}catch(error:any){warnings.push(`索引的 SHOTBOOK 文件不存在，已忽略该索引项：${shotbookCandidate}`)}}
  const motionSources:Record<string,string>={};
  if(index.motionSources!==undefined&&index.motionSources&&typeof index.motionSources==='object'&&!Array.isArray(index.motionSources)){
   for(const [cardId,value] of Object.entries(index.motionSources)){
    const relative=String(value||'');if(!relative.trim()){warnings.push('motionSources 路径为空：'+cardId);continue}
    try{await safeFile(workDir,relative);motionSources[cardId]=relative}catch{warnings.push(`motionSources 未找到工程内卡片源码，已保留声明：${cardId} → ${relative}`)}
   }
  }else if(index.motionSources!==undefined)warnings.push('motionSources 不是映射，已忽略');
  const usable=Boolean(preview||source||nmt||htmlEntry||comp||engine==='timeline'||engine==='html');
  if(!usable&&!storyboard.scenes?.length)throw new Error('没有可播放预览、可构建的 Remotion 工程、时间轴、HTML 入口或 comp 合成');
  return {schemaVersion:1,artifacts,storyboard,source,preview,timeline:timelineIndex,comp,audio,shotbook:shotbookRelative,motionSources,warnings,engine,nmt,htmlEntry,previewOnly:Boolean(preview&&!source&&!nmt&&!htmlEntry&&engine!=='timeline'&&engine!=='comp'),synthesizedBoard,observedMedia,indexName,workDir,stage};
 }
 async validate(manifest:any){validateArtifact(manifest.storyboard,manifest.engine==='timeline'?'storyboard':manifest.stage);for(const item of manifest.artifacts)await safeFile(manifest.workDir,item.path);return manifest}
 async collect(workDir:string,stage:string,options:any={}){
  const artifacts=await this.discover(workDir),preview=options.preview;
  // Newly observed browser dependencies become approved inputs only after
  // rechecking their bytes against the current authored workspace.
  const observed=[...(preview?.verified&&!preview.stale&&Array.isArray(preview.inputFiles)?preview.inputFiles:[]),...(Array.isArray(options.observedInputs)?options.observedInputs:[])];
  for(const item of observed){
   const safe=await safePreviewFile(workDir,item.path);
   if(safe&&await fileHash(safe.file)===item.sha256)await addArtifact(artifacts,workDir,safe.relative);
   else if(options.observedInputs?.includes(item))throw new Error('渲染后实际使用的输入文件已变化或不安全：'+item.path);
  }
  artifacts.sort((a,b)=>a.path.localeCompare(b.path));
  const result=await this.normalize(artifacts,{...options,workDir,stage});
  return options.advertise?result:this.validate(result);
 }
 async verify(manifest:any){for(const item of manifest.artifacts)assert(await fileHash(await safeFile(manifest.workDir,item.path))===item.sha256,'批准后的产物文件发生变化：'+item.path);return true}
}
