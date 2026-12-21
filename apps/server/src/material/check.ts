import {readFile,stat} from 'node:fs/promises';
import path from 'node:path';

// 素材创作初稿的确定性校验。这份逻辑只以“平台实际收集与渲染时会消费什么”
// 为准，供 Agent 写完初稿后自检，也供测试直接调用：不用读平台源码就能知道
// 哪些文件/字段/路径会让收集、渲染或审稿失败。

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
 const renderAt=/renderAt\s*=/.test(text)||/function\s+renderAt\b/.test(text);
 const ready=/(window\.)?ready\s*=/.test(text)||/Object\.defineProperty\s*\(\s*window\s*,\s*['"]ready['"]/.test(text);
 return {renderAt,ready};
}

export async function checkMaterialDraft(cwd:string,{stage='plan'}:{stage?:string}={}):Promise<MaterialCheckReport>{
 const errors:string[]=[];
 const warnings:string[]=[];
 const resolved=path.resolve(cwd);
 const info:MaterialCheckReport['info']={scenes:0,durationFrames:0,fps:null,durationSeconds:null,narrationFile:null,sfxEvents:0,sfxAssets:0};

 // —— creative-plan.json ——
 const planFile=await readJsonFile(resolved,'creative-plan.json',warnings,'creative-plan.json');
 const plan=planFile.value;
 const planSceneIds:string[]=[];
 if(!planFile.exists){if(stage==='plan')errors.push('缺少 creative-plan.json');}
 else if(plan&&typeof plan==='object'&&!Array.isArray(plan)){
  if(plan.schemaVersion!==2)warnings.push('creative-plan.json 建议写 schemaVersion: 2');
  if(!plan.understanding||typeof plan.understanding!=='object')warnings.push('creative-plan.json 缺少 understanding（建议包含 summary）');
  if(!plan.style||typeof plan.style!=='object'||typeof plan.style.direction!=='string'||!plan.style.direction.trim())warnings.push('creative-plan.json 缺少 style.direction');
  if(!Array.isArray(plan.scenes))errors.push('creative-plan.json 的 scenes 必须是数组');
  else{
   if(!plan.scenes.length)errors.push('creative-plan.json 的 scenes 为空：至少需要一个镜头');
   const seen=new Set<string>();
   plan.scenes.forEach((scene:any,index:number)=>{
    if(!scene||typeof scene!=='object'){errors.push(`creative-plan.json scenes[${index}] 必须是对象`);return}
    if(typeof scene.id!=='string'||!scene.id.trim())errors.push(`creative-plan.json scenes[${index}] 缺少字符串 id`);
    else if(seen.has(scene.id))errors.push(`creative-plan.json 镜头 id 重复：${scene.id}`);
    else{seen.add(scene.id);planSceneIds.push(scene.id)}
    if(scene.durationSeconds!==undefined&&(!Number.isFinite(Number(scene.durationSeconds))||Number(scene.durationSeconds)<=0))errors.push(`creative-plan.json 镜头 ${scene.id||index} 的 durationSeconds 必须为正数`);
   });
  }
  if(plan.assets&&typeof plan.assets==='object'&&plan.assets.needs!==undefined&&!Array.isArray(plan.assets.needs))errors.push('creative-plan.json 的 assets.needs 必须是数组');
  const narrationAsset=plan.understanding&&typeof plan.understanding==='object'?plan.understanding.narrationAsset:undefined;
  if(typeof narrationAsset==='string'&&narrationAsset.trim()){
   const candidates=[posix(narrationAsset).replace(/^\/+/,''),'public/assets/'+posix(narrationAsset).replace(/^\/+/,'')];
   let found:string|null=null;
   for(const candidate of candidates){const checked=await resolveWorkspaceFile(resolved,candidate);if(checked.ok){found=candidate;break}}
   if(found){info.narrationFile=found}
   else errors.push(`creative-plan.json 的 understanding.narrationAsset 指向的文件在工程内不存在：${narrationAsset}（工作区实际路径通常是 public/assets/${posix(narrationAsset).replace(/^\/+/,'')}）`);
  }
 }else if(planFile.exists&&!planFile.invalid){errors.push('creative-plan.json 必须是 JSON 对象');}

 // —— creative-script.json ——
 const scriptFile=await readJsonFile(resolved,'creative-script.json',warnings,'creative-script.json');
 if(!scriptFile.exists){if(stage==='plan')warnings.push('缺少 creative-script.json（脚本段落）');}
 else if(scriptFile.value){
  const script=scriptFile.value;
  if(!script||typeof script!=='object'||Array.isArray(script))errors.push('creative-script.json 必须是 JSON 对象');
  else{
   if(!Array.isArray(script.paragraphs))warnings.push('creative-script.json 建议提供 paragraphs 数组');
   else if(script.paragraphs.length){
    const ids=new Set(planSceneIds);
    script.paragraphs.forEach((paragraph:any,index:number)=>{
     if(!paragraph||typeof paragraph!=='object'){warnings.push(`creative-script.json paragraphs[${index}] 不是对象`);return}
     if(paragraph.sceneId&&ids.size&&!ids.has(paragraph.sceneId))errors.push(`creative-script.json 段落 ${paragraph.id||index+1} 的 sceneId 不在 creative-plan 中：${paragraph.sceneId}`);
    });
   }
  }
 }

 // —— storyboard.json ——
 const storyboardFile=await readJsonFile(resolved,'storyboard.json',warnings,'storyboard.json');
 const storyboardSceneIds:string[]=[];
 let fps:number|null=null;
 if(!storyboardFile.exists)errors.push('缺少 storyboard.json');
 else if(storyboardFile.value){
  const board=storyboardFile.value;
  if(!board||typeof board!=='object'||Array.isArray(board))errors.push('storyboard.json 必须是 JSON 对象');
  else{
   if(!(Number.isInteger(board.fps)&&board.fps>0&&board.fps<=60))errors.push('storyboard.json 的 fps 必须是 1–60 的整数');
   else fps=board.fps;
   for(const key of ['width','height'])if(!(Number.isInteger(board[key])&&board[key]>0&&board[key]<=3840))errors.push(`storyboard.json 的 ${key} 必须是正整数`);
   if(!Array.isArray(board.scenes))errors.push('storyboard.json 的 scenes 必须是数组');
   else{
    if(!board.scenes.length)errors.push('storyboard.json 的 scenes 为空');
    let cursor=0;const seen=new Set<string>();
    board.scenes.forEach((scene:any,index:number)=>{
     if(!scene||typeof scene!=='object'){errors.push(`storyboard.json scenes[${index}] 必须是对象`);return}
     if(typeof scene.id!=='string'||!scene.id.trim())errors.push(`storyboard.json scenes[${index}] 缺少字符串 id`);
     else if(seen.has(scene.id))errors.push(`storyboard.json 镜头 id 重复：${scene.id}`);
     else{seen.add(scene.id);storyboardSceneIds.push(scene.id)}
     if(!Number.isInteger(scene.durationFrames)||scene.durationFrames<=0){errors.push(`storyboard.json 镜头 ${scene.id||index} 的 durationFrames 必须是正整数`);return}
     if(!Number.isInteger(scene.startFrame)||scene.startFrame!==cursor)errors.push(`storyboard.json 镜头 ${scene.id||index} 的 startFrame 应为 ${cursor}（时间轴必须连续且不重叠），实际为 ${scene.startFrame}`);
     cursor+=scene.durationFrames;
    });
    info.scenes=storyboardSceneIds.length;info.durationFrames=cursor;info.fps=fps;
    if(fps&&cursor)info.durationSeconds=Number((cursor/fps).toFixed(3));
   }
   if(planSceneIds.length){
    const storySet=new Set(storyboardSceneIds),planSet=new Set(planSceneIds);
    const missing=planSceneIds.filter(id=>!storySet.has(id));
    const extra=storyboardSceneIds.filter(id=>!planSet.has(id));
    if(missing.length)errors.push(`storyboard.json 缺少 creative-plan 中的镜头：${missing.join('、')}`);
    if(extra.length)errors.push(`storyboard.json 包含 creative-plan 中没有的镜头：${extra.join('、')}`);
   }
  }
 }

 // —— studio-artifacts.json + HTML/NMT 入口与依赖 ——
 const indexFile=await readJsonFile(resolved,'studio-artifacts.json',warnings,'studio-artifacts.json');
 const index=indexFile.value;
 if(!indexFile.exists)errors.push('缺少 studio-artifacts.json');
 else if(index&&typeof index==='object'&&!Array.isArray(index)){
  if(index.engine!=='nmt')errors.push('studio-artifacts.json 的 engine 必须为 "nmt"（素材创作固定 HTML/NMT 渲染）');
  const storyboardPath=typeof index.storyboard==='string'?index.storyboard:(indexFile.exists?'storyboard.json':null);
  if(index.storyboard!==undefined){
   const checked=await resolveWorkspaceFile(resolved,index.storyboard);
   if(!checked.ok)errors.push(`studio-artifacts.json 的 storyboard 文件不可用：${index.storyboard}（${checked.reason}）`);
  }else if(storyboardPath&&!storyboardFile.exists)warnings.push('studio-artifacts.json 建议显式写 storyboard 路径');
  const nmt=index.nmt;
  if(!nmt||typeof nmt!=='object'||Array.isArray(nmt))errors.push('studio-artifacts.json 缺少 nmt 配置');
  else{
   if(typeof nmt.entry!=='string'||!nmt.entry.trim())errors.push('studio-artifacts.json 缺少 nmt.entry（HTML 总入口，例如 index.html）');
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
     if(!protocol.ready)warnings.push(`${normalized} 没有声明 window.ready（页面协议要求 ready Promise）`);
     if(/setInterval\s*\(/.test(text))warnings.push(`${normalized} 使用了 setInterval；确定性 HTML 禁止用真实时钟驱动画面`);
    }catch{}
   };
   if(nmt.entry)await checkEntry(nmt.entry,'nmt.entry');
   const checkDeps=async(list:any,label:string)=>{
    if(list===undefined)return;
    if(!Array.isArray(list)){errors.push(`${label} 必须是数组`);return}
    for(const dep of list){const checked=await resolveWorkspaceFile(resolved,dep);if(!checked.ok)errors.push(`${label} 依赖文件不可用：${dep}（${checked.reason}）`)}
   };
   await checkDeps(nmt.dependencies,'nmt.dependencies');
   if(nmt.scenes!==undefined&&(typeof nmt.scenes!=='object'||Array.isArray(nmt.scenes)||nmt.scenes===null))errors.push('nmt.scenes 必须是对象');
   else{
    const scenes=nmt.scenes||{};
    for(const sceneId of storyboardSceneIds){
     const segment=scenes[sceneId];
     if(!segment||typeof segment!=='object'){errors.push(`nmt.scenes 缺少镜头 ${sceneId} 的独立入口（nmt.scenes.${sceneId}.entry）`);continue}
     await checkEntry(segment.entry,`nmt.scenes.${sceneId}.entry`);
     await checkDeps(segment.dependencies,`nmt.scenes.${sceneId}.dependencies`);
    }
    for(const key of Object.keys(scenes))if(storyboardSceneIds.length&&!storyboardSceneIds.includes(key))warnings.push(`nmt.scenes 包含 storyboard 中没有的镜头：${key}`);
   }
   if(nmt.audioTracks!==undefined){
    if(!Array.isArray(nmt.audioTracks))errors.push('nmt.audioTracks 必须是数组');
    else for(const [trackIndex,track] of nmt.audioTracks.entries()){
     if(!track||typeof track!=='object'){errors.push(`nmt.audioTracks[${trackIndex}] 必须是对象`);continue}
     const checked=await resolveWorkspaceFile(resolved,track.file);
     if(!checked.ok)errors.push(`nmt.audioTracks[${trackIndex}].file 不可用：${track.file}（${checked.reason}）`);
     if(track.startFrame!==undefined&&(!Number.isInteger(track.startFrame)||track.startFrame<0))errors.push(`nmt.audioTracks[${trackIndex}].startFrame 必须是非负整数`);
    }
   }
   if(Number(nmt.motionBlurSamples)>1)warnings.push('nmt.motionBlurSamples > 1 会被平台忽略（素材创作固定每帧只截图一次）');
  }
 }else if(indexFile.exists&&!indexFile.invalid)errors.push('studio-artifacts.json 必须是 JSON 对象');

 // —— 声音：sound-plan.json / audio/sfx-index.json ——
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
   const sceneSet=new Set(storyboardSceneIds);
   doc.events.forEach((cue:any,index:number)=>{
    if(!cue||typeof cue!=='object'){errors.push(`sound-plan.json events[${index}] 必须是对象`);return}
    const label=cue.id||`#${index+1}`;
    if(!cue.sceneId)errors.push(`sound-plan.json 事件 ${label} 缺少 sceneId`);
    else if(sceneSet.size&&!sceneSet.has(cue.sceneId))errors.push(`sound-plan.json 事件 ${label} 的 sceneId 不在 storyboard 中：${cue.sceneId}`);
    if(cue.sfxId&&!sfxAssets[cue.sfxId])errors.push(`sound-plan.json 事件 ${label} 引用的 sfxId 不在 audio/sfx-index.json：${cue.sfxId}`);
   });
   for(const [index,cue] of doc.events.entries()){
    if(cue&&typeof cue==='object'&&cue.file){const checked=await resolveWorkspaceFile(resolved,cue.file);if(!checked.ok)errors.push(`sound-plan.json 事件 ${cue.id||`#${index+1}`} 的 file 不可用：${cue.file}（${checked.reason}）`)}
   }
  }
 }

 // —— draft-issues.json（可选） ——
 const issuesFile=await readJsonFile(resolved,'draft-issues.json',warnings,'draft-issues.json');
 if(issuesFile.exists&&issuesFile.value){
  const raw=issuesFile.value;
  const list=Array.isArray(raw)?raw:Array.isArray(raw?.issues)?raw.issues:null;
  if(!list)errors.push('draft-issues.json 必须是数组或 {issues:[...]}');
  else for(const [index,item] of list.entries()){
   if(!item||typeof item!=='object'||typeof item.message!=='string'||!item.message.trim())warnings.push(`draft-issues.json issues[${index}] 缺少 message`);
  }
 }

 if(info.narrationFile){
  // 平台会在收集后自动把 understanding.narrationAsset 作为 voice 音轨加入混音。
  // 这是提示而不是要求 Agent 自己写 audioTracks。
  warnings.push(`已识别口播 ${info.narrationFile}；平台会自动把它作为 voice 音轨加入混音（无需在 nmt.audioTracks 重复声明）`);
 }
 return {ok:errors.length===0,errors,warnings,info};
}
