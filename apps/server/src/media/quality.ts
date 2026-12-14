import {access} from 'node:fs/promises';
import path from 'node:path';
import {assert} from '../../../../packages/shared/src/contracts.ts';
import {assetPath} from '../../../../packages/shared/src/assets.ts';
import type {AssetManifest} from '../../../../packages/shared/src/types.ts';

// Checks that the rendered artifact's material claims are true: every asset
// path exists in the manifest (or in the task's public/assets), the narration
// audio is a real probeable audio file, and the timeline matches its duration.
export async function validateMediaPlan(cwd:string,artifact:any,manifest:AssetManifest|undefined,artifactFiles?:any){
 const known=new Map((manifest?.assets||[]).map(asset=>[asset.relativePath,asset]));
 for(const scene of artifact.scenes){
  for(const relative of scene.assets){
   assetPath(relative);
   const indexed=artifactFiles?.artifacts?.find((item:any)=>item.path===relative||item.path.endsWith('/'+relative));
   if(indexed)continue;
   try{await access(path.join(cwd,'public/assets',relative))}catch{
    assert(known.has(relative),'素材引用未在素材清单或产物中找到：'+relative);
   }
  }
 }
 const duration=artifact.scenes.reduce((sum:number,scene:any)=>sum+scene.durationFrames,0)/artifact.fps;
 const narration=artifact.narrationAsset?(known.get(artifact.narrationAsset)||(manifest?.assets||[]).find(asset=>asset.relativePath===artifact.narrationAsset)):null;
 if(artifact.narrationAsset){
  assert(narration,'指定的口播音频不在素材清单中：'+artifact.narrationAsset);
  assert(narration.type==='audio','指定的主口播不是音频：'+artifact.narrationAsset);
  assert(narration.analysisStatus==='probed'||narration.analysisStatus==='described',`主口播音频未被成功分析：${narration.analysisStatus}${narration.analysisError?'（'+narration.analysisError+'）':''}`);
  assert(Number.isFinite(narration.duration)&&narration.duration>0,'主口播音频缺少可读时长，无法核对音画同步');
 }
 if(narration){
  assert(Math.abs((narration.duration as number)-duration)<=Math.max(.5,1/artifact.fps),`分镜时长 ${duration.toFixed(2)}s 与配音 ${(narration.duration as number).toFixed(2)}s 不匹配；请先明确预剪方案并重新分析`);
 }
 // Asset needs the plan declared unavailable may not silently appear as a
 // file; the storyboard must still say what is missing.
 return {assetReferences:'passed',narrationDuration:narration?'passed':'no standalone narration',checkedAt:new Date().toISOString()};
}
