import {assetPath} from '../../../../packages/shared/src/assets.ts';
import {access} from 'node:fs/promises';
import path from 'node:path';
import {assert} from '../../../../packages/shared/src/contracts.ts';
export async function validateMediaPlan(cwd:string,artifact:any,analysis:any,manifest?:any){
 for(const scene of artifact.scenes)for(const asset of scene.assets){assetPath(asset);const indexed=manifest?.artifacts?.find(a=>a.path===asset||a.path.endsWith('/'+asset));if(manifest)assert(indexed,'素材引用未在实际产物中找到：'+asset);else await access(path.join(cwd,'public/assets',asset))}
 const duration=artifact.scenes.reduce((n,s)=>n+s.durationFrames,0)/artifact.fps;
 const audio=artifact.narrationAsset?analysis?.assets?.find(a=>(a.relativePath||a.name)===artifact.narrationAsset):null;if(artifact.narrationAsset)assert(audio?.probe?.streams?.some(s=>s.codec_type==='audio'),'指定的口播音频不存在或不可读取');
 if(audio){const actual=Number(audio.probe.format.duration);assert(Math.abs(actual-duration)<=Math.max(.5,1/artifact.fps),'分镜时长与配音不匹配；请先明确预剪方案并重新分析')}
 return {assetReferences:'passed',narrationDuration:audio?'passed':'no standalone narration',checkedAt:new Date().toISOString()};
}
