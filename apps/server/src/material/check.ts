import {readFile,stat} from 'node:fs/promises';
import path from 'node:path';

// Diagnostic helper used by the optional Agent self-check script. Errors only
// describe facts the platform collector/renderer actually needs; missing
// optional documents (script, storyboard, draft notes, sound plan) never block
// a playable work.

export interface MaterialCheckReport {
 ok:boolean;
 errors:string[];
 warnings:string[];
 info:{scenes:number;durationFrames:number;fps:number|null;durationSeconds:number|null;narrationFile:string|null;sfxEvents:number;sfxAssets:number};
}

const posix=(value:string)=>String(value||'').replace(/\\/g,'/');

async function readJsonFile(cwd:string,relative:string,warnings:string[],label:string){
 const file=path.join(cwd,...relative.split('/'));
 let raw:string;
 try{raw=await readFile(file,'utf8')}catch{return {exists:false,value:null as any}}
 try{return {exists:true,value:JSON.parse(raw)}}
 catch(error:any){warnings.push(`${label} 不是合法 JSON：${error.message}`);return {exists:true,value:null as any,invalid:true}}
}

export async function resolveWorkspaceFile(cwd:string,relative:any){
 if(typeof relative!=='string'||!relative.trim())return {ok:false,reason:'路径为空'};
 if(path.isAbsolute(relative))return {ok:false,reason:'必须是工程内相对路径'};
 const normalized=posix(relative);
 if(normalized.split('/').includes('..'))return {ok:false,reason:'路径不能包含 ..'};
 try{
  const info=await stat(path.join(cwd,...normalized.split('/')));
  if(!info.isFile())return {ok:false,reason:'不是文件'};
  return {ok:true,path:normalized};
 }catch{return {ok:false,reason:'文件不存在'}}
}

function hasHtmlProtocol(text:string){
 const renderAt=/renderAt\s*=/.test(text)||/function\s+renderAt\b/.test(text)||/__seek\s*=/.test(text)||/function\s+__seek\b/.test(text);
 const ready=/(window\.)?ready\s*=/.test(text)||/window\.__ready\s*=/.test(text)||/Object\.defineProperty\s*\(\s*window\s*,\s*['"]ready['"]/.test(text);
 return {renderAt,ready};
}

export async function checkMaterialDraft(cwd:string,{stage='plan'}:{stage?:string}={}):Promise<MaterialCheckReport>{
 const errors:string[]=[];
 const warnings:string[]=[];
 const resolved=path.resolve(cwd);
 const info:MaterialCheckReport['info']={scenes:0,durationFrames:0,fps:null,durationSeconds:null,narrationFile:null,sfxEvents:0,sfxAssets:0};

 // —— creative-plan.json (optional once a playable work exists) ——
 const planFile=await readJsonFile(resolved,'creative-plan.json',warnings,'creative-plan.json');
 const plan=planFile.value;
 const planSceneIds:string[]=[];
 if(planFile.exists&&plan&&typeof plan==='object'&&!Array.isArray(plan)){
  if(plan.schemaVersion!==2)warnings.push('creative-plan.json 建议写 schemaVersion: 2');
  if(Array.isArray(plan.scenes))for(const scene of plan.scenes){
   if(scene&&typeof scene.id==='string'&&scene.id.trim()&&!planSceneIds.includes(scene.id))planSceneIds.push(scene.id);
  }
  const narrationAsset=plan.understanding&&typeof plan.understanding==='object'?plan.understanding.narrationAsset:undefined;
  if(typeof narrationAsset==='string'&&narrationAsset.trim()){
   const candidates=[posix(narrationAsset).replace(/^\/+/,''),'public/assets/'+posix(narrationAsset).replace(/^\/+/,'')];
   let found:string|null=null;
   for(const candidate of candidates){const checked=await resolveWorkspaceFile(resolved,candidate);if(checked.ok){found=candidate;break}}
   if(found)info.narrationFile=found;
   else errors.push(`creative-plan.json 的 understanding.narrationAsset 指向的文件在工程内不存在：${narrationAsset}（工作区实际路径通常是 public/assets/${posix(narrationAsset).replace(/^\/+/,'')}）`);
  }
 }else if(planFile.exists&&!planFile.invalid&&plan!==null){errors.push('creative-plan.json 必须是 JSON 对象');}

 // —— creative-script.json (optional) ——
 const scriptFile=await readJsonFile(resolved,'creative-script.json',warnings,'creative-script.json');
 if(scriptFile.exists&&scriptFile.value&&typeof scriptFile.value==='object'&&!Array.isArray(scriptFile.value)){
  const script=scriptFile.value;
  if(Array.isArray(script.paragraphs)){
   const ids=new Set(planSceneIds);
   script.paragraphs.forEach((paragraph:any,index:number)=>{
    if(paragraph&&typeof paragraph==='object'&&paragraph.sceneId&&ids.size&&!ids.has(paragraph.sceneId))warnings.push(`creative-script.json 段落 ${paragraph.id||index+1} 的 sceneId 不在 creative-plan 中：${paragraph.sceneId}`);
   });
  }
 }

 // —— storyboard.json (optional: derives from the indexed work when absent) ——
 const storyboardFile=await readJsonFile(resolved,'storyboard.json',warnings,'storyboard.json');
 const storyboardSceneIds:string[]=[];
 let fps:number|null=null;
 if(storyboardFile.exists&&storyboardFile.value){
  const board=storyboardFile.value;
  if(!board||typeof board!=='object'||Array.isArray(board))errors.push('storyboard.json 必须是 JSON 对象');
  else{
   if(!(Number.isInteger(board.fps)&&board.fps>0&&board.fps<=60))warnings.push('storyboard.json 的 fps 建议为 1–60 的整数');
   else fps=board.fps;
   if(Array.isArray(board.scenes)){
    let cursor=0;const seen=new Set<string>();
    board.scenes.forEach((scene:any,index:number)=>{
     if(!scene||typeof scene!=='object')return;
     if(typeof scene.id==='string'&&scene.id.trim()){if(seen.has(scene.id))errors.push(`storyboard.json 镜头 id 重复：${scene.id}`);else{seen.add(scene.id);storyboardSceneIds.push(scene.id)}}
     if(!Number.isInteger(scene.durationFrames)||scene.durationFrames<=0){errors.push(`storyboard.json 镜头 ${scene.id||index} 的 durationFrames 必须是正整数`);return}
     if(!Number.isInteger(scene.startFrame)||scene.startFrame!==cursor)errors.push(`storyboard.json 镜头 ${scene.id||index} 的 startFrame 应为 ${cursor}（时间轴必须连续且不重叠），实际为 ${scene.startFrame}`);
     cursor+=scene.durationFrames;
    });
    info.scenes=storyboardSceneIds.length;info.durationFrames=cursor;info.fps=fps;
    if(fps&&cursor)info.durationSeconds=Number((cursor/fps).toFixed(3));
   }
  }
 }

 // —— studio-artifacts.json / artifact.json (optional: standard entries auto-discovered) ——
 const indexFile=await readJsonFile(resolved,'studio-artifacts.json',warnings,'studio-artifacts.json');
 const legacyIndex=await readJsonFile(resolved,'artifact.json',warnings,'artifact.json');
 const index=indexFile.value||legacyIndex.value||null;
 let hasPlayable=false;
 if(index&&typeof index==='object'&&!Array.isArray(index)){
  const nmt=index.nmt;
  if(index.engine==='nmt'||nmt){
   if(typeof nmt?.entry!=='string'||!nmt.entry.trim())errors.push('studio-artifacts.json 缺少 nmt.entry（HTML 总入口，例如 index.html）');
   const declaredEntries=new Set<string>();
   const checkEntry=async(relative:any,label:string)=>{
    if(typeof relative!=='string'||!relative.trim()){errors.push(`${label} 缺少字符串入口路径`);return}
    const normalized=posix(relative);
    if(declaredEntries.has(normalized))return;
    declaredEntries.add(normalized);
    const checked=await resolveWorkspaceFile(resolved,normalized);
    if(!checked.ok){errors.push(`${label} 指向的文件不可用：${normalized}（${checked.reason}）`);return}
    try{
     const text=await readFile(path.join(resolved,...normalized.split('/')),'utf8');
     const protocol=hasHtmlProtocol(text);
     if(!protocol.renderAt)errors.push(`${normalized} 缺少页面协议函数 window.renderAt(t)`);
     if(/setInterval\s*\(/.test(text))warnings.push(`${normalized} 使用了 setInterval；确定性 HTML 禁止用真实时钟驱动画面`);
    }catch{}
   };
   if(nmt?.entry){await checkEntry(nmt.entry,'nmt.entry');hasPlayable=true}
   // When a storyboard exists, every declared scene needs its own entry; a
   // missing scene is a concrete error for the per-scene preview/render path.
   if(storyboardSceneIds.length&&nmt?.scenes&&typeof nmt.scenes==='object'&&!Array.isArray(nmt.scenes)){
    for(const sceneId of storyboardSceneIds){
     const segment=(nmt.scenes as any)[sceneId];
     if(!segment||typeof segment.entry!=='string'||!segment.entry.trim())errors.push(`nmt.scenes 缺少镜头 ${sceneId} 的独立入口（nmt.scenes.${sceneId}.entry）`);
    }
   }
   const checkDeps=async(list:any,label:string)=>{
    if(list===undefined)return;
    if(!Array.isArray(list)){errors.push(`${label} 必须是数组`);return}
    for(const dep of list){const checked=await resolveWorkspaceFile(resolved,dep);if(!checked.ok)errors.push(`${label} 依赖文件不可用：${dep}（${checked.reason}）`)}
   };
   await checkDeps(nmt?.dependencies,'nmt.dependencies');
   if(nmt?.scenes!==undefined&&(typeof nmt.scenes!=='object'||Array.isArray(nmt.scenes)||nmt.scenes===null))errors.push('nmt.scenes 必须是对象');
   else if(Array.isArray(nmt?.scenes)){}
   else for(const [sceneId,segment] of Object.entries<any>(nmt?.scenes||{})){
    await checkEntry(segment?.entry,`nmt.scenes.${sceneId}.entry`);
    await checkDeps(segment?.dependencies,`nmt.scenes.${sceneId}.dependencies`);
   }
   if(Array.isArray(nmt?.audioTracks))for(const [trackIndex,track] of nmt.audioTracks.entries()){
    const checked=await resolveWorkspaceFile(resolved,track?.file);
    if(!checked.ok)errors.push(`nmt.audioTracks[${trackIndex}].file 不可用：${track?.file}（${checked.reason}）`);
   }
  }else if(index.comp){hasPlayable=true;const checked=await resolveWorkspaceFile(resolved,index.comp);if(!checked.ok)errors.push(`studio-artifacts.json 的 comp 文件不可用：${index.comp}（${checked.reason}）`);if(index.audio){const a=await resolveWorkspaceFile(resolved,index.audio);if(!a.ok)errors.push(`studio-artifacts.json 的 audio 文件不可用：${index.audio}（${a.reason}）`)}}
  else if(index.html){hasPlayable=true;const checked=await resolveWorkspaceFile(resolved,index.html);if(!checked.ok)errors.push(`studio-artifacts.json 的 html 入口不可用：${index.html}（${checked.reason}）`)}
  else if(index.preview||index.video){hasPlayable=true;const rel=index.preview||index.video;const checked=await resolveWorkspaceFile(resolved,rel);if(!checked.ok)errors.push(`studio-artifacts.json 的 preview 文件不可用：${rel}（${checked.reason}）`)}
  else if(index.remotion){hasPlayable=true;const root=typeof index.remotion.root==='string'?index.remotion.root:'.';const checked=await resolveWorkspaceFile(resolved,path.posix.join(root,index.remotion.entry||''));if(!checked.ok)errors.push(`Remotion 入口不可用：${index.remotion.entry}（${checked.reason}）`)}
  else if(index.storyboard){hasPlayable=true}
 }else if(indexFile.exists&&!indexFile.invalid&&indexFile.value!==null){errors.push('studio-artifacts.json 必须是 JSON 对象');}
 if(!index&&await resolveWorkspaceFile(resolved,'index.html').then(r=>r.ok)){hasPlayable=true;warnings.push('未提供 studio-artifacts.json，将按根目录 index.html 作为网页作品交付（普通网页可直接预览）')}
 if(!hasPlayable&&!errors.length)warnings.push('尚未发现可播放的作品或可渲染工程');

 // —— 声音资源（可选） ——
 const sfxIndexFile=await readJsonFile(resolved,'audio/sfx-index.json',warnings,'audio/sfx-index.json');
 const sfxIndex=sfxIndexFile.value;
 const sfxAssets=sfxIndex&&typeof sfxIndex==='object'&&sfxIndex.assets&&typeof sfxIndex.assets==='object'?sfxIndex.assets:{};
 info.sfxAssets=Object.keys(sfxAssets).length;
 if(sfxIndexFile.exists&&sfxIndex&&typeof sfxIndex==='object'){
  for(const [id,asset] of Object.entries<any>(sfxAssets)){
   if(!asset||typeof asset!=='object'){errors.push(`audio/sfx-index.json 资源 ${id} 必须是对象`);continue}
   const checked=await resolveWorkspaceFile(resolved,asset.file);
   if(!checked.ok)errors.push(`audio/sfx-index.json 资源 ${id} 的 file 不可用：${asset.file}（${checked.reason}）`);
  }
 }
 const soundPlanFile=await readJsonFile(resolved,'sound-plan.json',warnings,'sound-plan.json');
 if(soundPlanFile.exists&&soundPlanFile.value){
  const doc=soundPlanFile.value;
  if(!doc||typeof doc!=='object'||!Array.isArray(doc.events))errors.push('sound-plan.json 必须包含 events 数组');
  else{
   info.sfxEvents=doc.events.length;
   doc.events.forEach((cue:any,index:number)=>{
    if(!cue||typeof cue!=='object'){errors.push(`sound-plan.json events[${index}] 必须是对象`);return}
    const label=cue.id||`#${index+1}`;
    if(cue.sfxId&&!sfxAssets[cue.sfxId])errors.push(`sound-plan.json 事件 ${label} 引用的 sfxId 不在 audio/sfx-index.json：${cue.sfxId}`);
    if(cue.sceneId&&storyboardSceneIds.length&&!storyboardSceneIds.includes(String(cue.sceneId)))errors.push(`sound-plan.json 事件 ${label} 的 sceneId 不在 storyboard 中：${cue.sceneId}`);
    if(cue.file){void resolveWorkspaceFile(resolved,cue.file).then(checked=>{if(!checked.ok)warnings.push(`sound-plan.json 事件 ${label} 的 file 不可用：${cue.file}`)})}
   });
  }
 }
 if(info.narrationFile)warnings.push(`已识别口播 ${info.narrationFile}；平台会自动把它作为 voice 音轨加入混音（无需在 nmt.audioTracks 重复声明）`);
 return {ok:errors.length===0,errors,warnings,info};
}
