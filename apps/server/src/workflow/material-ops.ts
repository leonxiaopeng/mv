import {statSync} from 'node:fs';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import path from 'node:path';

// Real capabilities of the former material workflow kept as reusable helpers:
// narration track inference, sound sync, mix extraction and optional quality
// checks. The parallel material Agent/stage pipeline is not used anymore.

export function autoNarrationTrack(cwd:string,artifact:any){
 const narration=artifact?.narrationAsset;
 const nmt=artifact?.nmt;
 if(!nmt||typeof narration!=='string'||!narration.trim())return;
 const normalized=narration.replace(/\\/g,'/').replace(/^\/+/,'');
 const candidates=[normalized,'public/assets/'+normalized];
 let file=normalized;
 for(const candidate of candidates){
  try{if(statSync(path.join(cwd,...candidate.split('/'))).isFile()){file=candidate;break}}catch{}
 }
 const tracks=Array.isArray(nmt.audioTracks)?nmt.audioTracks:[];
 if(tracks.some((track:any)=>track&&(track.kind==='voice'||track.file===file||track.file===normalized))){nmt.audioTracks=tracks;return}
 nmt.audioTracks=[{file,startFrame:0,kind:'voice'},...tracks];
}

export async function readDraftIssues(cwd:string){
 let raw:any=null;try{raw=JSON.parse(await readFile(path.join(cwd,'draft-issues.json'),'utf8'))}catch{return []}
 const list=Array.isArray(raw)?raw:Array.isArray(raw?.issues)?raw.issues:[];
 return list.filter((item:any)=>item&&typeof item==='object').map((item:any)=>({kind:String(item.kind||'other'),sceneId:item.sceneId?String(item.sceneId):null,message:String(item.message||item.text||'').trim(),source:'agent'})).filter(item=>item.message);
}

/** Extract the actual mixed audio of a finished preview for optional review. */
export async function extractMix(cwd:string,sourceOutput:string){
 const {execFileSync}=await import('node:child_process');
 const {fileHash}=await import('../artifacts/collector.ts');
 const mixFile=path.join(cwd,'audio','mix.wav');
 await mkdir(path.dirname(mixFile),{recursive:true});
 try{execFileSync('ffmpeg',['-y','-v','error','-i',sourceOutput,'-vn','-ac','2','-ar','48000',mixFile],{stdio:['ignore','ignore','ignore']})}
 catch{return null}
 const sha=await fileHash(mixFile).catch(()=>null);
 if(!sha)return null;
 const mixManifest={file:'audio/mix.wav',sha256:sha,preview:path.relative(cwd,sourceOutput),at:new Date().toISOString()};
 await writeFile(path.join(cwd,'audio','mix-manifest.json'),JSON.stringify(mixManifest,null,2));
 return mixManifest;
}

/** Shared sound helper used by audio calibration and save paths. */
export async function syncProjectSound({cwd,artifact,changedSceneIds}:{cwd:string;artifact:any;changedSceneIds?:string[]}){
 const {syncMaterialSound}=await import('../material/sfx.ts');
 try{return await syncMaterialSound({cwd,artifact,changedSceneIds})}
 catch(error:any){return {events:[],warnings:[`声音同步失败：${error.message}`]}}
}
