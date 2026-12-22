import {readFile} from 'node:fs/promises';
import {safeFile} from '../artifacts/collector.ts';
import {parseSubtitleCues} from '../../../../packages/media-utils/src/index.ts';
import {access} from 'node:fs/promises';
import path from 'node:path';
import {assetPath} from '../../../../packages/shared/src/assets.ts';
import type {AssetManifest} from '../../../../packages/shared/src/types.ts';

// Media sanity checks. Material claims, narration duration and audio presence
// are reported as warnings: a single missing file or a 0.8s duration drift is
// something the agent can fix on revision, and blocking the whole production
// for it helps nobody. Hard failures stay in the rendering layer (a render that
// cannot start at all) and in the user's approval gates.
export async function validateMediaPlan(cwd:string,artifact:any,manifest:AssetManifest|undefined,artifactFiles?:any){
 const warnings:string[]=[];
 const missingAssets:string[]=[];
 const known=new Map((manifest?.assets||[]).map(asset=>[asset.relativePath,asset]));
 for(const scene of artifact.scenes){
  for(const relative of scene.assets){
   try{assetPath(relative)}catch{warnings.push(`镜头 ${scene.id} 的素材路径无效：${relative}`);continue}
   const indexed=artifactFiles?.artifacts?.find((item:any)=>item.path===relative||item.path.endsWith('/'+relative));
   if(indexed)continue;
   try{await access(path.join(cwd,'public/assets',relative))}
   catch{
    if(!known.has(relative)){missingAssets.push(relative);warnings.push(`镜头 ${scene.id} 引用的素材不在清单或工作目录：${relative}`)}
   }
  }
 }
 const duration=artifact.scenes.reduce((sum:number,scene:any)=>sum+scene.durationFrames,0)/artifact.fps;
 const narration=artifact.narrationAsset?(known.get(artifact.narrationAsset)||(manifest?.assets||[]).find(asset=>asset.relativePath===artifact.narrationAsset)):null;
 if(artifact.narrationAsset&&!narration)warnings.push(`指定的口播音频不在素材清单中：${artifact.narrationAsset}`);
 if(narration&&narration.type!=='audio')warnings.push(`指定的主口播不是音频：${artifact.narrationAsset}`);
 if(narration&&!['probed','described'].includes(narration.analysisStatus))warnings.push(`主口播音频未被成功分析（${narration.analysisStatus}）；音画同步未核对`);
 if(narration&&Number.isFinite(narration.duration)&&narration.duration>0){
  const drift=Math.abs((narration.duration as number)-duration);
  if(drift>Math.max(.5,1/artifact.fps))warnings.push(`分镜时长 ${duration.toFixed(2)}s 与配音 ${(narration.duration as number).toFixed(2)}s 相差 ${drift.toFixed(2)}s`);
 }else if(narration)warnings.push('主口播音频缺少可读时长，无法核对音画同步');
 return {
  assetReferences:missingAssets.length?'missing':'passed',
  narrationDuration:narration?(warnings.some(warning=>warning.includes('配音'))?'drift':'passed'):'no standalone narration',
  narrationAsset:Boolean(narration),
  missingAssets:[...new Set(missingAssets)],
  warnings,
  checkedAt:new Date().toISOString(),
 };
}


// Exact text evidence is separate from any AI judgement about phrasing or listening.
export async function checkSubtitleConsistency(cwd:string,artifact:any,script:any){
 const narration=Array.isArray(script?.paragraphs)?script.paragraphs.map((item:any)=>item.narration||'').join(''):Array.isArray(script?.sentences)?script.sentences.map((item:any)=>item.text||'').join(''):script?.text;
 const subtitles=artifact?.timeline?.subtitles||artifact?.subtitles;
 if(!narration||!subtitles)return {status:'not_checked',detail:'缺少明确关联的脚本或字幕，未检查文本一致性'};
 try{
  let cues=subtitles.cues;
  if(!Array.isArray(cues)&&subtitles.src){
   let file:string;
   try{file=await safeFile(cwd,subtitles.src)}
   catch{file=await safeFile(cwd,path.posix.join('public/assets',subtitles.src))}
   const parsed=parseSubtitleCues(await readFile(file,'utf8'),artifact.fps||30);
   if(parsed.skipped)throw new Error('字幕包含无法解析的条目');
   cues=parsed.cues;
  }
  if(!Array.isArray(cues)||!cues.length)throw new Error('没有可核对的字幕条目');
  const normalize=(text:string)=>String(text).normalize('NFKC').replace(/[\p{P}\p{Z}\s]/gu,'');
  const expected=normalize(narration),actual=normalize(cues.map((cue:any)=>cue.text||'').join(''));
  const expectedChars=[...expected],actualChars=[...actual];
  const mismatch=expectedChars.findIndex((character,index)=>character!==actualChars[index]);
  return {status:expected===actual?'passed':'mismatch',detail:expected===actual?'字幕文本与当前口播脚本一致（忽略标点和空白）':'字幕文本与当前口播脚本不同',source:subtitles.src||'declared-cues',expectedCharacters:[...expected].length,subtitleCharacters:[...actual].length,firstDifference:mismatch<0&&expected!==actual?[...expected].length:mismatch};
 }catch(error:any){return {status:'error',detail:'字幕一致性核对失败：'+error.message}}
}
