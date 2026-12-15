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
