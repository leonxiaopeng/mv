import {createHash} from 'node:crypto';
import {copyFile,mkdir,readFile,stat,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileHash} from '../artifacts/collector.ts';

// 素材创作的音效缓存。共享音效资源池在项目 audio/sfx/（每个内容只存一份，
// 按 sha256 去重），audio/sfx-index.json 记录每个资源（sfxId、来源、工具参数、
// 授权）；sound-plan.json / audio/sfx-cues.json 里的 cue 是对共享资源的镜头引用实例
// （sceneId、eventId、帧、裁剪、增益）。修改实例不改共享文件，替换共享资源会先列出。
export interface SfxSource {kind:'library'|'generated'|'user';id?:string;tool?:string;version?:string;command?:string;parameters?:Record<string,unknown>;url?:string;author?:string;license?:string;licenseNote?:string}
export interface SfxAsset {id:string;file:string;title:string;description:string;tags:string[];durationSeconds?:number|null;sha256:string;source:SfxSource;createdAt:string}
export interface SfxIndex {schemaVersion:1;assets:Record<string,SfxAsset>}

const indexFile=(cwd:string)=>path.join(cwd,'audio','sfx-index.json');
const cuesFile=(cwd:string)=>path.join(cwd,'.runtime','sound','sfx-cues.json');
const legacyCuesFile=(cwd:string)=>path.join(cwd,'audio','sfx-cues.json');

export async function readSfxIndex(cwd:string):Promise<SfxIndex>{
 try{
  const parsed=JSON.parse(await readFile(indexFile(cwd),'utf8'));
  if(parsed&&typeof parsed==='object'&&parsed.assets&&typeof parsed.assets==='object')return {schemaVersion:1,assets:parsed.assets};
 }catch{}
 return {schemaVersion:1,assets:{}};
}
export async function writeSfxIndex(cwd:string,index:SfxIndex){
 await mkdir(path.join(cwd,'audio'),{recursive:true});
 await writeFile(indexFile(cwd),JSON.stringify({schemaVersion:1,assets:index.assets},null,2));
 return index;
}
const extOf=(file:string)=>path.extname(file).toLowerCase()||'.wav';
const sfxIdFor=(sha:string,ext:string)=>`sfx-${sha.slice(0,10)}${ext.replace(/[^a-z0-9]/g,'')}`;

/** 登记一个音效文件到共享资源池（按内容去重；相同内容永远得到同一 sfxId）。
 *  同时可选写入共享素材库。只复制实际用到的单个文件，不复制整个音效库。 */
export async function registerSfx({cwd,file,meta={},library}:{cwd:string;file:string;meta:Partial<SfxAsset>&{title?:string;description?:string;tags?:string[];source?:SfxSource;durationSeconds?:number|null};library?:any}){
 const absolute=path.resolve(file);
 const sha=await fileHash(absolute);
 const ext=extOf(absolute);
 const index=await readSfxIndex(cwd);
 const existingId=Object.keys(index.assets).find(id=>index.assets[id].sha256===sha);
 if(existingId){
  const asset=index.assets[existingId];
  // 补全已知的来源/授权信息，不覆盖已有记录。
  if(meta.source){asset.source={...meta.source,...asset.source,license:asset.source.license||meta.source.license,licenseNote:asset.source.licenseNote||meta.source.licenseNote}}
  await writeSfxIndex(cwd,index);
  return {sfxId:existingId,reused:true,asset};
 }
 const id=meta.id||sfxIdFor(sha,ext);
 const relative=path.posix.join('audio','sfx',`${sha}${ext}`);
 const target=path.join(cwd,...relative.split('/'));
 await mkdir(path.dirname(target),{recursive:true});
 await copyFile(absolute,target);
 const asset:SfxAsset={
  id,file:relative,title:meta.title||path.basename(absolute),description:meta.description||'',
  tags:Array.isArray(meta.tags)?meta.tags:[],durationSeconds:meta.durationSeconds??null,sha256:sha,
  source:meta.source||{kind:'user'},
  createdAt:new Date().toISOString(),
 };
 index.assets[id]=asset;
 await writeSfxIndex(cwd,index);
 if(library&&typeof library.ingestFile==='function'){
  await library.ingestFile({
   file:target,allowedRoot:cwd,kind:'sfx',title:asset.title,description:asset.description,tags:asset.tags,
   origin:asset.source.kind==='generated'?'generated':asset.source.kind==='library'?'provider':'upload',
   license:asset.source.license?{status:'pending_review',note:asset.source.licenseNote||asset.source.license,attribution:asset.source.author||undefined,url:asset.source.url||undefined}:undefined,
   source:{store:'library',provider:asset.source.tool||asset.source.id||'material-sfx',url:asset.source.url,relativePath:relative},
   provenance:{provider:asset.source.tool||'material-sfx',sourceUrl:asset.source.url,license:asset.source.license?{status:'pending_review',note:asset.source.licenseNote||asset.source.license}:undefined},
  }).catch(()=>{});
 }
 return {sfxId:id,reused:false,asset};
}

/** 先检索复用：项目共享音效池 → 共享素材库（sfx/audio）。命中则取得项目内文件并登记索引。 */
export async function resolveSfx({cwd,query='',tags=[],library}:{cwd:string;query?:string;tags?:string[];library?:any}){
 const needle=String(query||'').trim().toLowerCase();
 const tagNeedles=(tags||[]).map(tag=>String(tag).toLowerCase()).filter(Boolean);
 const scored=(text:string)=>{const value=String(text||'').toLowerCase();let score=0;if(needle&&value.includes(needle))score+=3;for(const tag of tagNeedles)if(value.includes(tag))score+=1;return score};
 const index=await readSfxIndex(cwd);
 const projectHits=Object.values(index.assets).map(asset=>({asset,score:scored([asset.title,asset.description,...asset.tags].join(' '))})).filter(item=>item.score>0).sort((a,b)=>b.score-a.score);
 if(projectHits.length)return {sfxId:projectHits[0].asset.id,reused:true,from:'project',candidates:projectHits.slice(0,5).map(item=>item.asset)};
 const libraryHits:any[]=[];
 if(library&&typeof library.list==='function'){
  for(const kind of ['sfx','audio']){
   try{const listed=library.list({kind:kind as any});for(const asset of listed.assets||[]){const score=scored([asset.title,asset.description,...(asset.tags||[])].join(' '));if(score>0)libraryHits.push({asset,score})}}catch{}
  }
 }
 libraryHits.sort((a,b)=>b.score-a.score);
 if(!libraryHits.length)return {sfxId:null,reused:false,candidates:[]};
 const chosen=libraryHits[0].asset;
 const sourceFile=await library.filePath(chosen);
 const registered=await registerSfx({cwd,file:sourceFile,meta:{
  title:chosen.title||chosen.metadata?.title||path.basename(chosen.file),
  description:chosen.description||'',
  tags:chosen.tags||[],
  durationSeconds:chosen.durationSeconds??null,
  source:{kind:'library',id:chosen.id,url:chosen.provenance?.sourceUrl||chosen.provenance?.url,author:chosen.provenance?.author,license:chosen.license?.status,licenseNote:chosen.license?.note,parameters:{libraryAssetId:chosen.id}},
 }});
 return {sfxId:registered.sfxId,reused:true,from:'library',candidates:libraryHits.slice(0,5).map(item=>item.asset)};
}

async function readJson(file:string,fallback:any){try{return JSON.parse(await readFile(file,'utf8'))}catch{return fallback}}
async function planFileOf(cwd:string){const plan=await readJson(path.join(cwd,'sound-plan.json'),null);if(plan&&Array.isArray(plan.events))return {path:path.join(cwd,'sound-plan.json'),doc:plan};return null}

/** 修改某个镜头实例（帧、裁剪、增益、引用）——不改共享资源文件与其他镜头实例。 */
export async function setCueInstance({cwd,sceneId,eventId,sfxId,patch={}}:{cwd:string;sceneId:string;eventId?:string;sfxId?:string;patch?:Record<string,any>}){
 const found=await planFileOf(cwd);
 const doc=found?.doc||await readJson(cuesFile(cwd),null)||await readJson(legacyCuesFile(cwd),{events:[]});
 const events=Array.isArray(doc.events)?doc.events:[];
 const index=await readSfxIndex(cwd);
 if(sfxId&&!index.assets[sfxId])throw new Error('共享音效资源不存在：'+sfxId);
 const matches=events.filter((cue:any)=>cue.sceneId===sceneId&&(eventId?cue.eventId===eventId:true));
 if(!matches.length)throw new Error(`镜头 ${sceneId} 没有对应的音效实例${eventId?'：'+eventId:''}`);
 for(const cue of matches){
  if(sfxId){cue.sfxId=sfxId;cue.file=index.assets[sfxId].file}
  for(const key of ['gainDb','sourceOffsetSeconds','durationFrames','plannedFrame','alignment','anchorOffsetFrames']){
   if(patch[key]!==undefined)cue[key]=patch[key];
  }
 }
 const target=found?.path||path.join(cwd,'sound-plan.json');
 await mkdir(path.dirname(target),{recursive:true});
 await writeFile(target,JSON.stringify({...doc,events},null,2));
 return {updated:matches.length,events:matches};
}

/** 替换共享音效资源：先返回受影响实例；只有 confirm=true 才切换引用。
 *  旧资源文件保留（仍可回退），新资源按内容入库。 */
export async function replaceSfxAsset({cwd,oldSfxId,file,meta={},confirm=false,library}:{cwd:string;oldSfxId:string;file?:string;meta?:any;confirm?:boolean;library?:any}){
 const index=await readSfxIndex(cwd);
 if(!index.assets[oldSfxId])throw new Error('共享音效资源不存在：'+oldSfxId);
 const found=await planFileOf(cwd);
 const doc=found?.doc||await readJson(cuesFile(cwd),null)||await readJson(legacyCuesFile(cwd),{events:[]});
 const events=Array.isArray(doc.events)?doc.events:[];
 const affected=events.filter((cue:any)=>cue.sfxId===oldSfxId||cue.file===index.assets[oldSfxId].file).map((cue:any)=>({sceneId:cue.sceneId,eventId:cue.eventId||cue.id||null}));
 if(!confirm||!file)return {affected,switched:false};
 const registered=await registerSfx({cwd,file,meta:{...meta,title:meta.title||index.assets[oldSfxId].title,description:meta.description||index.assets[oldSfxId].description,tags:meta.tags||index.assets[oldSfxId].tags},library});
 if(registered.sfxId===oldSfxId)return {affected,switched:false,sfxId:oldSfxId};
 const newAsset=registered.asset;
 let switched=0;
 for(const cue of events){
  if(cue.sfxId===oldSfxId||cue.file===index.assets[oldSfxId].file){cue.sfxId=registered.sfxId;cue.file=newAsset.file;switched++}
 }
 const target=found?.path||path.join(cwd,'sound-plan.json');
 await mkdir(path.dirname(target),{recursive:true});
 await writeFile(target,JSON.stringify({...doc,events},null,2));
 return {affected,switched:true,sfxId:registered.sfxId,switchedCount:switched};
}

/** 局部更新后只刷新变化镜头的声音事件；未变化镜头的 cue 原样保留。 */
export async function syncMaterialSound({cwd,artifact,changedSceneIds,previous}:{cwd:string;artifact:any;changedSceneIds?:string[];previous?:any[]}){
 const warnings:string[]=[];
 const plan=await readJson(path.join(cwd,'sound-plan.json'),null);
 const planned=Array.isArray(plan?.events)?plan.events:artifact?.scenes?.flatMap((scene:any)=>(scene.soundEvents||[]).map((event:any)=>({...event,sceneId:scene.id})))||[];
 const priorDoc=await readJson(cuesFile(cwd),null)||await readJson(legacyCuesFile(cwd),{events:[]});
 const previousEvents=Array.isArray(previous)?previous:(priorDoc?.events||[]);
 const changed=Array.isArray(changedSceneIds)?new Set(changedSceneIds):null;
 const index=await readSfxIndex(cwd);
 const events:any[]=[];
 for(const cue of planned){
  if(changed&&!changed.has(cue.sceneId)){
   const old=previousEvents.find((item:any)=>item.id===cue.id&&item.sceneId===cue.sceneId);
   if(old){events.push(old);continue}
  }
  const next={...cue};
  if(next.sfxId){
   const asset=index.assets[next.sfxId];
   if(!asset){warnings.push(`音效 ${next.id} 引用的共享资源不存在：${next.sfxId}`);next.status='missing'}
   else{
    next.file=asset.file;
    try{await stat(path.join(cwd,...asset.file.split('/')));if(!next.status||next.status==='missing')next.status='resolved'}
    catch{next.status='missing';warnings.push(`音效 ${next.id} 文件不可用：${asset.file}`)}
   }
  }else if(next.file){
   try{await stat(path.join(cwd,...String(next.file).split('/')));if(!next.status)next.status='resolved'}
   catch{next.status='missing';warnings.push(`音效 ${next.id} 文件不可用：${next.file}`)}
  }
  events.push(next);
 }
 if(changed)for(const old of previousEvents)if(!changed.has(old.sceneId)&&!events.some(item=>item.id===old.id&&item.sceneId===old.sceneId))events.push(old);
 await mkdir(path.dirname(cuesFile(cwd)),{recursive:true});
 const doc={schemaVersion:1,fps:artifact?.fps||30,events,warnings};
 await writeFile(cuesFile(cwd),JSON.stringify(doc,null,2));
 return {events,warnings};
}
