import path from 'node:path';

const normalizeAssetPath=(value:any)=>String(value||'').replace(/\\/g,'/').replace(/^\.?\//,'').replace(/^assets\//,'');
const isVisual=(asset:any)=>['image','video','graphic'].includes(asset?.type)||/\.(png|jpe?g|webp|gif|svg|bmp|mp4|webm|mov)$/i.test(String(asset?.relativePath||''));
const isVideo=(asset:any)=>asset?.type==='video'||/\.(mp4|webm|mov)$/i.test(String(asset?.relativePath||''));

/**
 * After the user approves a creative plan, inspect the plan against the real
 * uploaded asset manifest. If the plan silently ignores videos, leaves many
 * usable assets untouched, or repeats the same decoration in most scenes,
 * pause the workflow and let the user confirm the material strategy before
 * any keyframe/pilot work starts. This is a platform workflow decision, not a
 * model-dependent prompt suggestion.
 */
export function materialStrategyConfirmation(project:any){
 const manifest=(project.assetManifest?.assets||[]).filter((asset:any)=>asset?.relativePath);
 const plan=project.revisions?.plan?.plan;
 if(!plan)return null;
 const scenes=plan.scenes||[];
 if(!scenes.length)return null;
 const openNeeds=(plan.assets?.needs||[]).filter((need:any)=>['to_retrieve','to_generate'].includes(need?.status));
 if(!manifest.length&&!openNeeds.length)return null;
 const planUsed=new Set<string>();
 for(const scene of scenes)for(const asset of scene.assets||[])planUsed.add(normalizeAssetPath(asset));
 if(plan.understanding?.narrationAsset)planUsed.add(normalizeAssetPath(plan.understanding.narrationAsset));
 const existingIds=new Set(plan.assets?.existing||[]);
 const existingPaths=new Set(manifest.filter((asset:any)=>existingIds.has(asset.id)).map((asset:any)=>normalizeAssetPath(asset.relativePath)));
 const planKnown=new Set([...planUsed,...existingPaths]);
 const visuals=manifest.filter(isVisual);
 const videos=manifest.filter(isVideo);
 const unusedVideos=videos.filter((asset:any)=>!planKnown.has(normalizeAssetPath(asset.relativePath)));
 const unusedVisuals=visuals.filter((asset:any)=>!planKnown.has(normalizeAssetPath(asset.relativePath)));
 const usage=new Map<string,number>();
 for(const scene of scenes){
  const seen=new Set<string>();
  for(const asset of scene.assets||[]){const key=normalizeAssetPath(asset);if(!key||seen.has(key))continue;seen.add(key);usage.set(key,(usage.get(key)||0)+1)}
 }
 const repeated=[...usage.entries()]
  .filter(([,count])=>scenes.length>=4&&count>=Math.ceil(scenes.length*0.6))
  .sort((a,b)=>b[1]-a[1])
  .map(([assetPath,count])=>({path:assetPath,count}));
 const direction=String(plan.style?.direction||'');
 const notes=String(plan.style?.notes||'');
 const styleText=`${direction}\n${notes}`;
 const pureMG=/纯\s*MG|不采用[^。；\n]*(?:mp4|录屏)|不使用[^。；\n]*(?:mp4|录屏)|排除[^。；\n]*(?:mp4|录屏)|无需[^。；\n]*(?:mp4|录屏)/i.test(styleText);
 const warnings:string[]=[];
 if(unusedVideos.length){
  const names=[...new Set(unusedVideos.map((asset:any)=>path.basename(asset.relativePath)))].slice(0,6).join('、');
  warnings.push(`素材库有 ${videos.length} 个视频，其中 ${unusedVideos.length} 个未进入方案（${names}）`);
 }
 if(unusedVisuals.length>=5)warnings.push(`方案之外还有 ${unusedVisuals.length} 个图片素材未被使用`);
 if(repeated.length)warnings.push(`${repeated.slice(0,3).map(item=>`${path.basename(item.path)} 在 ${item.count}/${scenes.length} 镜重复出现`).join('、')}`);
 if(openNeeds.length)warnings.push(`方案还有 ${openNeeds.length} 项待检索/待生成的素材缺口（${openNeeds.slice(0,3).map((need:any)=>`${need.id}: ${String(need.description||'').slice(0,28)}`).join('；')}）`);
 if(!warnings.length)return null;
 const videoNames=[...new Set(unusedVideos.map((asset:any)=>path.basename(asset.relativePath)))].slice(0,6).join('、');
 const searchMedia=pureMG?'图片、品牌图标或公开网页截图':'图片、视频、品牌图标或公开网页截图';
 const options:any[]=[
  {value:'search',label:`自动检索真实素材：用素材检索工具按缺口和镜头查找公开授权的${searchMedia}，下载并回填到方案与关键帧（${pureMG?'不改变当前纯 MG/排除录屏路线':'遵守已批准视觉方向'}；禁止伪造）`},
  {value:'explore',label:`全库探索素材（${pureMG?'遵守当前纯 MG 路线，不使用 mp4 动态录屏':'遵守已批准视觉方向'}）：为每个镜头从完整素材库匹配专属素材，避免整套装饰复用`},
 ];
 if(unusedVideos.length)options.push({value:'video',label:`允许录屏并全库探索：把未使用的视频（${videoNames}）纳入合适镜头${pureMG?'，本次确认覆盖纯 MG/排除录屏路线':''}`});
 options.push({value:'keep',label:'保持已批准方案：只使用方案列出的素材，不额外探索'});
 return {
  platform:'material-strategy',
  type:'choice',
  multiple:false,
  question:`方案已批准，生成关键帧前请确认素材使用策略。平台检查到：${warnings.join('；')}。请选择关键帧与后续制作如何使用这些素材：`,
  options,
  stats:{videos:videos.length,unusedVideos:unusedVideos.length,unusedVisuals:unusedVisuals.length,repeated,pureMG},
 };
}
