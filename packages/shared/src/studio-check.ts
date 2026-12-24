import {createHash} from 'node:crypto';
import {readdir,lstat,stat,readFile,mkdir,writeFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {validateTimeline} from '../../timeline-engine/src/validate.ts';
import {motionComponents} from '../../timeline-engine/src/render-plan.ts';
import {normalizePublicSrc,compileTimeline} from '../../timeline-engine/src/compile.ts';
import {validateArtifact} from './contracts.ts';
import path from 'node:path';

export const STUDIO_EXCLUDED_DIRS=['.runtime','.studio','.studio-tmp','.studio-home','.studio-cache','.studio-render','node_modules','previews','look','.tmp','.git'];
export const STUDIO_TEXT_EXTENSIONS=new Set(['.html','.css','.js','.mjs','.cjs','.ts','.tsx','.json','.md','.svg']);
const CONTEXT_DIR='skills_producer/context';

export function isExcludedFromDigest(relativePath:string){
 const rel=String(relativePath||'').replace(/\\/g,'/').replace(/^\.\//,'');
 if(rel===CONTEXT_DIR||rel.startsWith(CONTEXT_DIR+'/'))return true;
 if(['audio','review','output'].includes(rel.split('/')[0]))return true;
 return rel.split('/').some(segment=>STUDIO_EXCLUDED_DIRS.includes(segment));
}

type DigestEntry={path:string;kind:string;value:string};
async function walk(root:string,relative:string,out:DigestEntry[]){
 let entries;try{entries=await readdir(path.join(root,relative),{withFileTypes:true})}catch{return}
 for(const entry of entries){
  const rel=relative?`${relative}/${entry.name}`:entry.name;
  if(isExcludedFromDigest(rel))continue;
  const full=path.join(root,rel);
  if(entry.isDirectory()){await walk(root,rel,out);continue}
  if(entry.isSymbolicLink()){
   let size=0;try{size=(await stat(full)).size}catch{}
   out.push({path:rel,kind:'link',value:String(size)});
   continue;
  }
  if(!entry.isFile())continue;
  if(STUDIO_TEXT_EXTENSIONS.has(path.extname(entry.name).toLowerCase())){
   const content=await readFile(full);
   out.push({path:rel,kind:'text',value:createHash('sha256').update(content).digest('hex')});
  }else{
   const info=await lstat(full);
   out.push({path:rel,kind:'bin',value:String(info.size)});
  }
 }
}

/** Digest of authored project sources. Platform context/runtime dirs are
 *  excluded; binary media count by path and size only so large assets stay cheap. */
export async function studioSourceDigest(cwd:string):Promise<string>{
 const entries:DigestEntry[]=[];await walk(cwd,'',entries);
 entries.sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);
 const digest=createHash('sha256');
 for(const entry of entries)digest.update(`${entry.kind}\0${entry.path}\0${entry.value}\n`);
 return digest.digest('hex');
}

export const CHECK_INPUT_REL='skills_producer/context/check-input.json';
export const CHECK_REPORT_REL='skills_producer/context/check-report.json';
export const PROGRESS_REL='skills_producer/context/progress.json';
export const TASK_REL='skills_producer/context/task.json';
export const STUDIO_TOOL_REL='skills_producer/context/studio.mjs';

export type StudioCheckSeverity='error'|'warning'|'info';
export type StudioCheckInput={stage:string;aspect:string;scriptFirst?:boolean;motionCardIds:string[];assetPaths:string[]};
export type StudioCheckItem={rule:string;severity:StudioCheckSeverity;sceneId?:string;message:string;fix?:string};
export type StudioCheckReport={ok:boolean;sourceDigest:string;checkedAt:string;items:StudioCheckItem[]};

const readJson=async(file:string)=>{try{return JSON.parse(await readFile(file,'utf8'))}catch{return undefined}};
const isSafeRelative=(value:unknown)=>typeof value==='string'&&value.trim()!==''&&!value.startsWith('/')&&!value.includes('\\')&&!value.split('/').includes('..');
const assetExists=(cwd:string,src:string)=>existsSync(path.join(cwd,'public',...normalizePublicSrc(src).split('/')));

type CheckState={items:StudioCheckItem[]};
const add=(state:CheckState,item:StudioCheckItem)=>state.items.push(item);

async function checkIndex(cwd:string,state:CheckState){
 const file=path.join(cwd,'studio-artifacts.json');
 if(!existsSync(file))return;
 const index=await readJson(file);
 if(!index||typeof index!=='object'||Array.isArray(index)){add(state,{rule:'index-json',severity:'error',message:'studio-artifacts.json 必须是 JSON 对象'});return}
 const paths:{path:string;label:string;sceneId?:string;base?:string}[]=[];
 const push=(value:unknown,label:string,sceneId?:string,base?:string)=>{if(typeof value==='string'&&value)paths.push({path:value,label,sceneId,base})};
 push(index.storyboard,'storyboard');
 push(index.preview,'preview');
 push(index.comp,'comp');
 push(index.audio,'audio');
 push(index.timeline,'timeline');
 push(index.html,'html');
 if(index.engine==='html')push(index.entry,'entry');
 if(index.nmt&&typeof index.nmt==='object'){
  push(index.nmt.entry,'nmt.entry');
  for(const dep of Array.isArray(index.nmt.dependencies)?index.nmt.dependencies:[])push(dep,'nmt.dependencies');
  for(const [id,scene] of Object.entries(index.nmt.scenes||{}) as [string,any][]){
   push(scene?.entry,'nmt.scenes.entry',id);
   for(const dep of Array.isArray(scene?.dependencies)?scene.dependencies:[])push(dep,'nmt.scenes.dependencies',id);
  }
  for(const track of Array.isArray(index.nmt.audioTracks)?index.nmt.audioTracks:[])push(track?.file,'nmt.audioTracks.file');
 }
 if(index.remotion&&typeof index.remotion==='object'){
  const root=isSafeRelative(index.remotion.root)?String(index.remotion.root):null;
  push(index.remotion.root,'remotion.root');
  if(root===null&&typeof index.remotion.root==='string'&&index.remotion.root)push(index.remotion.root,'remotion.root');
  push(index.remotion.entry,'remotion.entry',undefined,root||'.');
  push(index.remotion.componentModule,'remotion.componentModule',undefined,root||'.');
 }
 for(const entry of paths){
  if(!isSafeRelative(entry.path)){add(state,{rule:'index-path',severity:'error',sceneId:entry.sceneId,message:`${entry.label} 必须是工作目录内的相对路径：${entry.path}`});continue}
  if(!existsSync(path.join(cwd,...String(entry.base||'.').split('/'),...entry.path.split('/'))))add(state,{rule:'index-path',severity:'error',sceneId:entry.sceneId,message:`${entry.label} 指向的文件不存在：${entry.path}`});
 }
}

function checkLayers(cwd:string,layers:any[],sceneId:string|undefined,state:CheckState){
 for(const layer of Array.isArray(layers)?layers:[]){
  if(layer?.kind==='motion'&&typeof layer.component==='string'&&!(layer.component in motionComponents))add(state,{rule:'unknown-motion',severity:'error',sceneId,message:`动效组件未注册：${layer.component}`});
  if((layer?.kind==='image'||layer?.kind==='video')&&typeof layer.src==='string'&&!assetExists(cwd,layer.src))add(state,{rule:'missing-asset',severity:'warning',sceneId,message:`素材不存在：${layer.src}`});
 }
}

function checkTimelineRaw(cwd:string,timeline:any,state:CheckState){
 const scenes=Array.isArray(timeline?.scenes)?timeline.scenes:[];
 const total=scenes.reduce((sum:number,scene:any)=>sum+Number(scene?.durationFrames||0),0);
 for(const scene of scenes){
  checkLayers(cwd,scene?.layers||[],scene?.id,state);
  if((scene?.background?.kind==='image'||scene?.background?.kind==='video')&&typeof scene.background.src==='string'&&!assetExists(cwd,scene.background.src))add(state,{rule:'missing-asset',severity:'warning',sceneId:scene?.id,message:`背景素材不存在：${scene.background.src}`});
 }
 for(const cue of Array.isArray(timeline?.subtitles?.cues)?timeline.subtitles.cues:[]){
  const start=Number(cue?.startFrame),end=Number(cue?.endFrame);
  if(!Number.isInteger(start)||start<0||!Number.isInteger(end)||end<=start||(total>0&&end>total))add(state,{rule:'subtitle-cue',severity:'warning',message:`字幕时间越界或无效：${String(cue?.text||'').slice(0,24)}`});
 }
}

async function checkTimeline(cwd:string,state:CheckState){
 const file=path.join(cwd,'timeline.json');
 if(!existsSync(file))return;
 const raw=await readJson(file);
 if(raw===undefined){add(state,{rule:'timeline-json',severity:'error',message:'timeline.json 不是有效 JSON'});return}
 if(raw&&typeof raw==='object'&&!Array.isArray(raw)){
  if(raw.schemaVersion===1){
   try{validateTimeline(raw)}catch(error:any){add(state,{rule:'timeline-json',severity:'error',message:'timeline.json 结构无效：'+error.message})}
   checkTimelineRaw(cwd,raw,state);
   return;
  }
  if(Array.isArray(raw.scenes)){
   if(raw.version!==1){add(state,{rule:'timeline-json',severity:'warning',message:'timeline.json 不是 version 1 的 sidecar，已忽略（按分镜生成结构时间轴）'});return}
   const sb=await readJson(path.join(cwd,'storyboard.json'));
   if(sb){
    try{const artifact=validateArtifact(sb,'production');if(artifact.scenes.length){const compiled=compileTimeline({storyboard:artifact,sidecar:raw});validateTimeline(compiled)}}catch(error:any){add(state,{rule:'timeline-json',severity:'warning',message:'timeline.json sidecar 有无法接受的字段，平台会按分镜生成时间轴：'+error.message})}
   }
   for(const scene of raw.scenes as any[]){
    for(const layer of Array.isArray(scene?.layers)?scene.layers:[]){
     if(layer?.kind==='motion'&&typeof layer.component==='string'&&!(layer.component in motionComponents))add(state,{rule:'unknown-motion',severity:'warning',sceneId:scene?.id,message:`动效组件未注册（sidecar 会跳过该图层）：${layer.component}`});
     if((layer?.kind==='image'||layer?.kind==='video')&&typeof layer.src==='string'&&!assetExists(cwd,layer.src))add(state,{rule:'missing-asset',severity:'warning',sceneId:scene?.id,message:`素材不存在：${layer.src}`});
    }
    if((scene?.background?.kind==='image'||scene?.background?.kind==='video')&&typeof scene.background.src==='string'&&!assetExists(cwd,scene.background.src))add(state,{rule:'missing-asset',severity:'warning',sceneId:scene?.id,message:`背景素材不存在：${scene.background.src}`});
   }
   return;
  }
 }
 add(state,{rule:'timeline-json',severity:'error',message:'timeline.json 结构无效：需要 schemaVersion=1 的时间轴或 version=1 的 sidecar'});
}

async function checkStoryboard(cwd:string,state:CheckState,input:StudioCheckInput){
 const file=path.join(cwd,'storyboard.json');
 if(!existsSync(file))return;
 const raw=await readJson(file);
 if(raw===undefined){add(state,{rule:'storyboard-json',severity:'error',message:'storyboard.json 不是有效 JSON'});return}
 let artifact:any;
 try{artifact=validateArtifact(raw,'production')}catch(error:any){add(state,{rule:'storyboard-json',severity:'error',message:'storyboard.json 结构无效：'+error.message});return}
 if(!artifact.scenes.length)add(state,{rule:'storyboard-empty',severity:'error',message:'storyboard.json 没有镜头'});
 for(const scene of artifact.scenes){
  for(const ref of Array.isArray(scene.motionRefs)?scene.motionRefs:[]){
   const id=typeof ref==='string'?ref:ref?.id;
   if(id&&!input.motionCardIds.includes(id))add(state,{rule:'unknown-motion-card',severity:'warning',sceneId:scene.id,message:`动效卡未在注册表中：${id}`});
  }
  for(const asset of Array.isArray(scene.assets)?scene.assets:[]){
   if(typeof asset==='string'&&!assetExists(cwd,asset))add(state,{rule:'missing-asset',severity:'warning',sceneId:scene.id,message:`素材不存在：${asset}`});
  }
 }
}

function checkEntry(cwd:string,input:StudioCheckInput,state:CheckState){
 if(input.stage!=='production')return;
 const entries=['studio-artifacts.json','artifact.json','storyboard.json','timeline.json','index.html','remotion/src/index.tsx','src/index.tsx'];
 if(!entries.some(name=>existsSync(path.join(cwd,name))))add(state,{rule:'artifact-entry',severity:'error',message:'未找到作品入口：需要 studio-artifacts.json、storyboard.json、timeline.json、artifact.json、index.html 或 remotion/src/index.tsx'});
}

export async function runStudioCheck({cwd,input}:{cwd:string;input:StudioCheckInput}):Promise<StudioCheckReport>{
 const state:CheckState={items:[]};
 await checkIndex(cwd,state);
 await checkTimeline(cwd,state);
 await checkStoryboard(cwd,state,input);
 checkEntry(cwd,input,state);
 const sourceDigest=await studioSourceDigest(cwd);
 return {ok:state.items.every(item=>item.severity!=='error'),sourceDigest,checkedAt:new Date().toISOString(),items:state.items};
}

export async function main(argv:string[],cwd:string):Promise<number>{
 const [command,arg,...rest]=argv;
 if(command==='check'){
  let input;try{input=JSON.parse(await readFile(path.join(cwd,CHECK_INPUT_REL),'utf8'))}catch{console.error('缺少检查输入：'+CHECK_INPUT_REL);return 2}
  const report=await runStudioCheck({cwd,input});
  const target=path.join(cwd,CHECK_REPORT_REL);
  await mkdir(path.dirname(target),{recursive:true});
  await writeFile(target,JSON.stringify(report,null,2));
  for(const item of report.items)console.log(`[${item.severity}] ${item.rule}: ${item.message}`);
  console.log(report.ok?`检查通过（${report.items.filter(item=>item.severity==='warning').length} 条提醒）`:`检查未通过：${report.items.filter(item=>item.severity==='error').length} 个错误`);
  return report.ok?0:1;
 }
 if(command==='progress'){
  const step=String(arg||'').trim();
  if(!step){console.error('用法：studio progress <节点> [说明]');return 2}
  let jobId=null;try{jobId=(JSON.parse(await readFile(path.join(cwd,TASK_REL),'utf8'))?.id??null)}catch{}
  const target=path.join(cwd,PROGRESS_REL);
  await mkdir(path.dirname(target),{recursive:true});
  await writeFile(target,JSON.stringify({jobId,step,detail:rest.join(' '),at:new Date().toISOString()},null,2));
  console.log(`progress.json：${step}${rest.length?' · '+rest.join(' '):''}`);
  return 0;
 }
 console.error('用法：studio check | studio progress <节点> [说明]');
 return 2;
}

if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href)process.exitCode=await main(process.argv.slice(2),process.cwd());
