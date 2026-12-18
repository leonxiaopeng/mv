import {createHash} from 'node:crypto';
import {access,mkdir,readFile,stat,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {contextPath,ensureContextDir} from '../workflow/context.ts';
import {run} from '../agents/process.ts';
import {assetKind,isMediaKind,isTextualKind,relativeAssetPath} from '../../../../packages/shared/src/assets.ts';
import type {AssetInference,AssetManifest,AssetRecord,CreativePlan} from '../../../../packages/shared/src/types.ts';

const textLimit=200_000,previewLimit=12_000;
const subtype=(mime:string)=>mime.split('/')[1]?.split(';')[0];
function mimeFor(file:string){
 const ext=path.extname(file).toLowerCase();
 return ({'.wav':'audio/wav','.mp3':'audio/mpeg','.m4a':'audio/mp4','.aac':'audio/aac','.flac':'audio/flac','.ogg':'audio/ogg','.aiff':'audio/aiff','.mp4':'video/mp4','.mov':'video/quicktime','.mkv':'video/x-matroska','.webm':'video/webm','.m4v':'video/mp4','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp','.gif':'image/gif','.svg':'image/svg+xml','.heic':'image/heic','.srt':'text/plain','.vtt':'text/vtt','.ass':'text/plain','.md':'text/markdown','.json':'application/json','.txt':'text/plain','.ts':'text/typescript','.tsx':'text/typescript','.go':'text/x-go','.py':'text/x-python'}[ext]||'application/octet-stream') as string;
}
async function fileExists(file:string){try{await access(file);return true}catch{return false}}

function parseSubtitle(text:string){
 const normalized=text.replace(/^﻿/,'').replace(/\r\n?/g,'\n');
 const blocks=normalized.split(/\n{2,}/).filter(block=>block.trim());
 let cues=0;let end=0;const samples:string[]=[];
 for(const block of blocks){
  const lines=block.split('\n').filter(line=>line.trim());
  const timing=lines.find(line=>line.includes('-->'));
  if(!timing)continue;
  cues++;
  const match=timing.match(/(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})\s*-->\s*(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})/);
  if(match){const toSeconds=(h:string,m:string,s:string,ms:string)=>Number(h)*3600+Number(m)*60+Number(s)+Number(ms.padEnd(3,'0'))/1000;end=Math.max(end,toSeconds(match[5],match[6],match[7],match[8]))}
  const cueText=lines.filter(line=>line!==timing&&!/^\d+$/.test(line)).join(' ').trim();
  if(cueText&&samples.length<8)samples.push(cueText);
 }
 return {cues,duration:end||null,samples};
}

export async function probeMedia(file:string){
 const info=JSON.parse(await run('ffprobe',['-v','error','-show_entries','format=duration,format_name,size:stream=codec_type,codec_name,width,height,duration,sample_rate,channels','-of','json',file],{timeout:30000}));
 const streams=info.streams||[];
 const video=streams.find((stream:any)=>stream.codec_type==='video');
 const audio=streams.find((stream:any)=>stream.codec_type==='audio');
 const duration=Number(info.format?.duration??video?.duration??audio?.duration);
 const metadata:any={};
 if(Number.isFinite(duration)&&duration>0)metadata.durationSeconds=Number(duration.toFixed(3));
 if(video){metadata.width=Number(video.width)||undefined;metadata.height=Number(video.height)||undefined;metadata.codec=video.codec_name}
 else if(audio){metadata.codec=audio.codec_name;metadata.sampleRate=Number(audio.sample_rate)||undefined;metadata.channels=Number(audio.channels)||undefined;metadata.codec=audio.codec_name}
 metadata.probe={format:info.format?.format_name,streams:streams.map((stream:any)=>({type:stream.codec_type,codec:stream.codec_name,width:stream.width,height:stream.height,sampleRate:stream.sample_rate,channels:stream.channels,duration:stream.duration}))};
 return metadata;
}

// Extract real frames with ffmpeg. These are objective captures the agent can
// look at; they are not a description of the footage.
async function extractKeyframes(file:string,duration:number,outputDir:string,assetId:string){
 await mkdir(outputDir,{recursive:true});
 const points=[0.12,0.5,0.88],files:string[]=[];
 for(const [index,point] of points.entries()){
  const target=path.join(outputDir,`${assetId}-${index+1}.jpg`);
  try{await run('ffmpeg',['-y','-v','error','-ss',String(Math.max(0,duration*point)),'-i',file,'-frames:v','1','-vf','scale=720:-2',target],{timeout:60000});if(await fileExists(target))files.push(target)}catch{}
 }
 return files;
}

export function assetIdFor(relativePath:string){return 'a_'+createHash('sha256').update(relativePath).digest('hex').slice(0,12)}

export async function analyzeAsset(asset:any,{keyframeDir}:{keyframeDir?:string}={}):Promise<AssetRecord>{
 const relativePath=relativeAssetPath(asset),type=assetKind(relativePath) as any,file=asset.path;
 const info=await stat(file);
 const record:AssetRecord={
  id:asset.id||assetIdFor(relativePath),
  type,
  relativePath,
  duration:null,
  metadata:{size:info.size,mime:mimeFor(file)},
  description:'',
  inference:null,
  source:asset.source||{kind:asset.origin==='user_revision'?'user_revision':'user_upload'},
  license:asset.license||{status:'pending_review',note:'用户上传素材，商业使用权未声明，需用户确认'},
  analysisStatus:'pending',
  path:file,
  addedAt:asset.addedAt||new Date().toISOString(),
 };
 if(asset.sceneId)record.sceneId=asset.sceneId;
 if(asset.needId)record.needId=asset.needId;
 if(isMediaKind(type)){
  try{
   const probe=await probeMedia(file);
   Object.assign(record.metadata,probe);
   record.duration=probe.durationSeconds??null;
   record.analysisStatus='probed';
   if(type==='video'&&record.duration&&keyframeDir)record.keyframes=await extractKeyframes(file,record.duration,keyframeDir,record.id);
  }catch(e:any){record.analysisStatus='unreadable';record.analysisError=`无法读取媒体流：${e.message}`}
 }else if(type==='font'){
  record.metadata={...record.metadata,font:{family:path.basename(file,path.extname(file)),ext:path.extname(file).toLowerCase()}};
  record.analysisStatus='probed';
 }else if(type==='subtitle'){
  try{
   const text=await readFile(file,'utf8');
   const parsed=parseSubtitle(text);
   record.metadata.subtitleCues=parsed.cues;
   record.metadata.textPreview=parsed.samples.join('\n').slice(0,previewLimit);
   record.metadata.textTruncated=text.length>previewLimit;
   record.duration=parsed.duration;
   record.analysisStatus='probed';
  }catch(e:any){record.analysisStatus='unreadable';record.analysisError=`无法读取字幕：${e.message}`}
 }else if(isTextualKind(type)){
  try{
   const text=await readFile(file,'utf8');
   record.metadata.textPreview=text.slice(0,previewLimit);
   record.metadata.textTruncated=text.length>textLimit;
   record.analysisStatus='probed';
  }catch(e:any){record.analysisStatus='unreadable';record.analysisError=`无法读取文本：${e.message}`}
 }else{
  record.analysisStatus='unreadable';
  record.analysisError='该文件类型无法在分析阶段读取内容；如需使用，请在创作要求中说明或换用支持的格式。';
 }
 return record;
}

export async function analyzeAssets(assets:any[],{projectDir,keyframeDir}:{projectDir?:string;keyframeDir?:string}={}){
 const records:AssetRecord[]=[];
 for(const asset of assets)records.push(await analyzeAsset(asset,{keyframeDir}));
 const manifest:AssetManifest={schemaVersion:1,assets:records,generatedAt:new Date().toISOString(),note:'type、duration、metadata 与 keyframes 来自 FFprobe/FFmpeg/文本解析；description 只来自经证据支持的 AI 或用户推断，未推断时为空。'};
 if(projectDir){await ensureContextDir(projectDir);await writeFile(contextPath(projectDir,'asset-manifest.json'),JSON.stringify(manifest,null,2));}
 return manifest;
}

// Turn the plan's per-asset notes into inferences. An inference is only
// recorded as verified when the run transcript shows the agent actually opened
// the file (or its basename); otherwise it stays flagged and does not turn the
// asset into "analyzed" work.
export function mergePlanInferences(manifest:AssetManifest,plan:CreativePlan,{transcript='',planHash}:{transcript?:string;planHash?:string}={}){
 const notes=new Map<string,string>();
 for(const note of plan.understanding.assetNotes||[])if(note?.path&&typeof note.note==='string'&&note.note.trim())notes.set(note.path,note.note.trim());
 for(const asset of manifest.assets){
  const note=notes.get(asset.relativePath)||notes.get(asset.id);
  if(!note)continue;
  const base=path.basename(asset.relativePath);
  const verified=transcript.includes(asset.relativePath)||transcript.includes(base);
  asset.inference={text:note,by:'agent',evidence:verified?`运行记录中出现了 ${asset.relativePath}`:`未在运行记录中找到读取 ${asset.relativePath} 的证据`,verified,at:new Date().toISOString(),planHash} as AssetInference;
  asset.description=note;
  if(verified&&asset.analysisStatus==='probed')asset.analysisStatus='described';
 }
 return manifest;
}

// Weak sanity check used at plan review: the plan must account for every file
// in the manifest instead of silently ignoring confusing material.
export function missingAssetNotes(manifest:AssetManifest,plan:CreativePlan){
 const noted=new Set((plan.understanding.assetNotes||[]).map(note=>note.path));
 return manifest.assets.map(asset=>asset.relativePath).filter(relativePath=>!noted.has(relativePath)&&!noted.has(assetIdFor(relativePath)));
}

export async function describeKeyframePath(asset:AssetRecord){return asset.keyframes||[]}

export const __test={parseSubtitle,mimeFor,subtype};
