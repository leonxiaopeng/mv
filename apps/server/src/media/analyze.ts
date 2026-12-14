import {run} from '../agents/process.ts';
import {readFile,stat} from 'node:fs/promises';
import {assetKind,relativeAssetPath} from '../../../../packages/shared/src/assets.ts';
export async function analyzeAssets(assets:any[]){
 const output=[];
 for(const asset of assets){const relativePath=relativeAssetPath(asset),kind=assetKind(relativePath);const item:any={name:asset.name,relativePath,kind,size:(await stat(asset.path)).size};
 if(['text','subtitle'].includes(kind)){const text=await readFile(asset.path,'utf8');item.text=text.slice(0,100000);item.textTruncated=text.length>100000}
 else if(['audio','video','image'].includes(kind)){try{item.probe=JSON.parse(await run('ffprobe',['-v','error','-show_entries','format=duration:stream=codec_type,width,height,sample_rate','-of','json',asset.path],{timeout:30000}))}catch(e){item.analysisError=e.message}}
 output.push(item);
 }
 return {assets:output,audioCandidates:output.filter(a=>a.kind==='audio').map(a=>a.relativePath),instruction:'此清单仅为目录与媒体元信息。由所选 Skill 阅读实际文件、分析口播与字幕、识别素材关系；多个音频不能按排列顺序认定主配音。',analyzedAt:new Date().toISOString()};
}
