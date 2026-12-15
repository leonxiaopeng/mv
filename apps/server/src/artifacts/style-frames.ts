import {readdir,copyFile,mkdir,writeFile,readFile,stat,rm} from 'node:fs/promises';
import os from 'node:os';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import path from 'node:path';
import {safeFile} from './collector.ts';
import {resolveTheme} from '../../../../packages/themes/src/index.ts';

const frameExts=new Set(['.png','.jpg','.jpeg','.webp','.gif','.svg']);
const execFileAsync=promisify(execFile);

const xml=(value:any)=>String(value??'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');

function wrapText(value:any,maxChars:number,maxLines:number){
 const text=String(value??'').replace(/\s+/g,' ').trim();
 if(!text)return [];
 const lines:string[]=[];
 for(let index=0;index<text.length&&lines.length<maxLines;index+=maxChars)lines.push(text.slice(index,index+maxChars));
 if(text.length>maxChars*maxLines&&lines.length){const last=lines.length-1;lines[last]=lines[last].slice(0,Math.max(0,maxChars-1))+'…'}
 return lines;
}

function pickTheme(plan:any){
 const style=plan?.style||{};
 const direction=String(style.direction||'');
 const tokens=style.tokens&&typeof style.tokens==='object'?style.tokens:{};
 const requested=typeof tokens.theme==='string'?tokens.theme:undefined;
 const id=requested||(/paper|light|浅|白|明亮|简洁|清新/i.test(direction)?'paper':/ink|印刷|报纸|复古|暗黑|黑金/i.test(direction)?'ink-press':'studio');
 const overrides=tokens.colors||tokens.fonts||tokens.subtitle?{colors:tokens.colors,fonts:tokens.fonts,subtitle:tokens.subtitle}:undefined;
 try{return resolveTheme(id,overrides as any)}catch{return resolveTheme('studio')}
}

function linesSvg(lines:string[],{x,y,size,lineHeight,fill,weight=500,font,anchor='start'}:{x:number;y:number;size:number;lineHeight:number;fill:string;weight?:number;font:string;anchor?:string}){
 return `<text x="${x}" y="${y}" font-family="${xml(font)}" font-size="${size}" font-weight="${weight}" fill="${fill}" text-anchor="${anchor}">${lines.map((line,index)=>`<tspan x="${x}" dy="${index===0?0:lineHeight}">${xml(line)}</tspan>`).join('')}</text>`;
}

function frameOne({theme,title,direction,summary}:any){
 const heading=wrapText(title,14,2),body=wrapText(direction,22,3),accent=theme.colors.accent,alt=theme.colors.accentAlt;
 return `<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720" viewBox="0 0 1280 720">
 <defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${xml(theme.colors.background)}"/><stop offset="1" stop-color="${xml(theme.colors.surface)}"/></linearGradient><radialGradient id="glow" cx="0.82" cy="0.18" r="0.55"><stop offset="0" stop-color="${xml(accent)}" stop-opacity="0.42"/><stop offset="1" stop-color="${xml(accent)}" stop-opacity="0"/></radialGradient></defs>
 <rect width="1280" height="720" fill="url(#bg)"/><rect width="1280" height="720" fill="url(#glow)"/>
 <circle cx="1110" cy="150" r="220" fill="${xml(alt)}" opacity="0.1"/><circle cx="1110" cy="150" r="150" fill="none" stroke="${xml(alt)}" stroke-width="2" opacity="0.35"/>
 <rect x="86" y="92" width="48" height="6" rx="3" fill="${xml(accent)}"/>
 <text x="150" y="100" font-family="${xml(theme.fonts.mono)}" font-size="18" letter-spacing="4" fill="${xml(accent)}">STYLE FRAME 01 · COVER</text>
 ${linesSvg(heading,{x:86,y:272,size:82,lineHeight:98,fill:theme.colors.text,weight:700,font:theme.fonts.heading})}
 <rect x="86" y="436" width="160" height="8" rx="4" fill="${xml(alt)}"/>
 ${linesSvg(body,{x:86,y:500,size:28,lineHeight:42,fill:theme.colors.muted,font:theme.fonts.body})}
 ${summary?`<text x="86" y="652" font-family="${xml(theme.fonts.body)}" font-size="18" fill="${xml(theme.colors.muted)}" opacity="0.85">${xml(summary.slice(0,42))}</text>`:''}
 <text x="1194" y="668" text-anchor="end" font-family="${xml(theme.fonts.mono)}" font-size="13" fill="${xml(theme.colors.muted)}" opacity="0.7">SCHEME STYLE PREVIEW</text>
 </svg>`;
}

function frameTwo({theme,kicker,title,body,items}:any){
 const heading=wrapText(title,12,2),paras=wrapText(body,20,4),accent=theme.colors.accent,alt=theme.colors.accentAlt;
 const bars=(items?.length?items:['01','02','03']).slice(0,4).map((item:any,index:number)=>{
  const label=typeof item==='string'?item:item?.label||item?.purpose||`要点 ${index+1}`;
  const height=[118,178,146,206][index%4],y=580-height;
  return `<rect x="${790+index*92}" y="${y}" width="58" height="${height}" rx="9" fill="${xml(index%2?alt:accent)}" opacity="${0.55+index*0.12}"/><text x="${819+index*92}" y="614" text-anchor="middle" font-family="${xml(theme.fonts.mono)}" font-size="14" fill="${xml(theme.colors.muted)}">${xml(label.slice(0,5))}</text>`;
 }).join('');
 return `<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720" viewBox="0 0 1280 720">
 <rect width="1280" height="720" fill="${xml(theme.colors.background)}"/>
 <rect x="0" y="0" width="740" height="720" fill="${xml(theme.colors.surface)}" opacity="0.72"/>
 <rect x="86" y="88" width="44" height="5" rx="2.5" fill="${xml(accent)}"/>
 <text x="144" y="95" font-family="${xml(theme.fonts.mono)}" font-size="17" letter-spacing="3" fill="${xml(accent)}">${xml(kicker||'STYLE FRAME 02 · CONTENT')}</text>
 ${linesSvg(heading,{x:86,y:238,size:66,lineHeight:82,fill:theme.colors.text,weight:700,font:theme.fonts.heading})}
 ${linesSvg(paras,{x:86,y:410,size:26,lineHeight:40,fill:theme.colors.muted,font:theme.fonts.body})}
 <rect x="740" y="150" width="460" height="430" rx="26" fill="${xml(theme.colors.surface)}" stroke="${xml(accent)}" stroke-opacity="0.28" stroke-width="2"/>
 <text x="790" y="210" font-family="${xml(theme.fonts.mono)}" font-size="15" letter-spacing="2" fill="${xml(theme.colors.muted)}">LAYOUT / DATA / CALLOUT</text>
 ${bars}
 <rect x="790" y="632" width="110" height="4" rx="2" fill="${xml(alt)}"/>
 </svg>`;
}

function frameThree({theme,direction,summary}:any){
 const heading=wrapText(direction||'视觉气质与动效节奏',12,3),summaryLines=wrapText(summary,22,3),accent=theme.colors.accent,alt=theme.colors.accentAlt;
 const swatches=[theme.colors.background,theme.colors.surface,theme.colors.text,theme.colors.muted,theme.colors.accent,theme.colors.accentAlt].map((color,index)=>`<rect x="${90+index*122}" y="536" width="96" height="64" rx="12" fill="${xml(color)}" stroke="${xml(theme.colors.text)}" stroke-opacity="0.18"/><text x="${138+index*122}" y="626" text-anchor="middle" font-family="${xml(theme.fonts.mono)}" font-size="11" fill="${xml(theme.colors.muted)}">${xml(color)}</text>`).join('');
 return `<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720" viewBox="0 0 1280 720">
 <defs><linearGradient id="blob" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${xml(accent)}" stop-opacity="0.5"/><stop offset="1" stop-color="${xml(alt)}" stop-opacity="0.15"/></linearGradient></defs>
 <rect width="1280" height="720" fill="${xml(theme.colors.background)}"/>
 <circle cx="1050" cy="210" r="230" fill="url(#blob)"/><circle cx="1050" cy="210" r="150" fill="none" stroke="${xml(theme.colors.text)}" stroke-opacity="0.18" stroke-width="2"/>
 <text x="86" y="100" font-family="${xml(theme.fonts.mono)}" font-size="18" letter-spacing="4" fill="${xml(alt)}">STYLE FRAME 03 · TONE &amp; DETAIL</text>
 ${linesSvg(heading,{x:86,y:244,size:58,lineHeight:76,fill:theme.colors.text,weight:700,font:theme.fonts.heading})}
 ${linesSvg(summaryLines,{x:86,y:438,size:23,lineHeight:34,fill:theme.colors.muted,font:theme.fonts.body})}
 ${swatches}
 </svg>`;
}

const maxAgentFrameBytes=2*1024*1024;
async function collectAgentFrames(cwd:string,plan:any){
 const entries:{file:string;title?:string;note?:string}[]=[];
 const declared=plan?.style?.frames||plan?.styleFrames;
 if(Array.isArray(declared)){
  for(const item of declared){
   const relative=typeof item==='string'?item:item?.file||item?.path;
   if(typeof relative!=='string'||!relative.trim())continue;
   try{
    const file=await safeFile(cwd,relative);
    if(!frameExts.has(path.extname(file).toLowerCase()))continue;
    entries.push({file,title:typeof item==='object'?item.title:undefined,note:typeof item==='object'?item.note:undefined});
   }catch{}
  }
 }
 if(!entries.length){
  for(const directory of ['style-frames','styleframes','design-frames']){
   let items;try{items=await readdir(path.join(cwd,directory),{withFileTypes:true})}catch{continue}
   const byStem=new Map<string,{file:string;ext:string;title:string}>();
   for(const item of items.sort((a,b)=>a.name.localeCompare(b.name))){
    if(!item.isFile()||item.name.startsWith('.'))continue;
    const ext=path.extname(item.name).toLowerCase();if(!frameExts.has(ext))continue;
    try{
     const file=await safeFile(cwd,`${directory}/${item.name}`);
     const stem=path.basename(item.name,path.extname(item.name));
     const existing=byStem.get(stem);
     // Many agents emit SVG + raster of the same frame. Prefer the raster and
     // never copy multi-megabyte SVGs (e.g. embedded fonts) into the review UI.
     if(!existing||(!existing.ext.match(/^\.(png|jpe?g|webp|gif)$/i)&&ext.match(/^\.(png|jpe?g|webp|gif)$/i)))byStem.set(stem,{file,ext,title:stem});
    }catch{}
   }
   for(const entry of byStem.values())entries.push({file:entry.file,title:entry.title});
  }
 }
 const unique=new Set<string>();
 const result:{file:string;title?:string;note?:string}[]=[];
 for(const entry of entries){
  if(unique.has(entry.file))continue;
  try{const info=await stat(entry.file);if(!info.isFile()||info.size===0||info.size>maxAgentFrameBytes)continue}catch{continue}
  unique.add(entry.file);result.push(entry);
 }
 return result.slice(0,6);
}

const materialMimes:Record<string,string>={'.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp','.gif':'image/gif','.svg':'image/svg+xml'};
function assetPathCandidates(relative:string){
 const cleaned=relative.replace(/^\/+/,'');
 return [...new Set([cleaned,cleaned.replace(/^public\//,''),cleaned.replace(/^public\/assets\//,''),cleaned.replace(/^assets\//,'')])];
}
async function fileDataUri(file:string,mime:string,max=5*1024*1024){
 try{const info=await stat(file);if(!info.isFile()||info.size>max)return null;const data=await readFile(file);return `data:${mime};base64,${data.toString('base64')}`}catch{return null}
}
export async function scaledImageDataUri(file:string,maxWidth=480,mime='image/jpeg'){
 const ext=path.extname(file).toLowerCase();
 if(ext==='.svg'){
  const raw=await fileDataUri(file,'image/svg+xml');if(raw)return raw;
 }
 const tmp=path.join(os.tmpdir(),`studio-thumb-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.jpg`);
 try{
  await execFileAsync('ffmpeg',['-y','-loglevel','error','-i',file,'-vf',`scale=${maxWidth}:-2:force_original_aspect_ratio=decrease`,'-frames:v','1','-q:v','5',tmp],{maxBuffer:1024*1024});
  const data=await readFile(tmp);
  return `data:image/jpeg;base64,${data.toString('base64')}`;
 }catch{return fileDataUri(file,mime)}finally{await rm(tmp,{force:true}).catch(()=>{})}
}
/** Resolve the real uploaded files referenced by a scene into embeddable data
 *  URIs. Image assets are used directly; videos contribute their extracted
 *  keyframe. This keeps preview frames grounded in the user's actual material
 *  (IP characters, products, screenshots) instead of redrawing substitutes. */
export async function sceneImages(cwd:string,scene:any,assetManifest:any,{limit=4,maxWidth}:{limit?:number;maxWidth?:number}={}){
 const images:{dataUri:string;label:string;relative:string;priority:number}[]=[];
 const seen=new Set<string>();
 const manifestAssets=assetManifest?.assets||[];
 const subjectPattern=/(?:cat|kitten|mascot|character|avatar|ip[_-]?|角色|橘猫|猫|吉祥物|人物|产品|product|logo|封面|cover|主图|hero|welcome)/i;
 const references=Array.isArray(scene?.assets)?scene.assets:[];
 for(const entry of references){
  if(typeof entry!=='string'||!entry)continue;
  const matched=manifestAssets.find((asset:any)=>asset.relativePath===entry||asset.id===entry||(typeof asset.relativePath==='string'&&asset.relativePath.endsWith('/'+entry)));
  const relative=String(matched?.relativePath||entry);
  const type=matched?.type;
  const ext=path.extname(relative).toLowerCase();
  const labelText=`${relative} ${matched?.description||''} ${matched?.inference?.text||''}`;
  const priority=subjectPattern.test(labelText)?2:0;
  if(type==='image'||(!type&&materialMimes[ext])){
   const mime=materialMimes[ext];if(!mime)continue;
   const root=path.resolve(cwd,'public','assets');
   for(const candidate of assetPathCandidates(relative)){
    const file=path.resolve(root,candidate);
    if(!file.startsWith(root+path.sep)||seen.has(file))continue;
    const dataUri=(maxWidth&&mime!=='image/svg+xml'?await scaledImageDataUri(file,maxWidth,mime):null)||await fileDataUri(file,mime);
    if(dataUri){seen.add(file);images.push({dataUri,label:path.basename(relative),relative,priority});break}
   }
  }else if(type==='video'||(!type&&['.mp4','.webm','.mov'].includes(ext))){
   for(const frame of (matched?.keyframes||[]).slice(0,1)){
    const name=path.basename(String(frame));
    const file=path.join(cwd,'keyframes',name);
    if(seen.has(file))continue;
    const dataUri=await fileDataUri(file,'image/jpeg');
    if(dataUri){seen.add(file);images.push({dataUri,label:`${path.basename(relative)} · 关键帧`,relative:path.join('keyframes',name),priority:priority+1})}
   }
  }
 }
 return images.sort((a,b)=>b.priority-a.priority).slice(0,limit).map(({dataUri,label,relative})=>({dataUri,label,relative}));
}

function sceneFrameSvg({theme,scene,projectTitle,images=[]}:any){
 const accent=theme.colors.accent,alt=theme.colors.accentAlt,text=theme.colors.text,muted=theme.colors.muted,surface=theme.colors.surface,background=theme.colors.background;
 const heading=wrapText(scene.purpose||`镜头 ${scene.id}`,22,2);
 const narration=wrapText(scene.narration||'（无口播）',38,2);
 const visual=wrapText(scene.visual||'',58,1);
 const duration=scene.durationSeconds?`${scene.durationSeconds}s`:'';
 const base=`<defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${xml(background)}"/><stop offset="1" stop-color="${xml(surface)}"/></linearGradient><radialGradient id="glow" cx="0.82" cy="0.18" r="0.55"><stop offset="0" stop-color="${xml(accent)}" stop-opacity="0.3"/><stop offset="1" stop-color="${xml(accent)}" stop-opacity="0"/></radialGradient></defs><rect width="1280" height="720" fill="url(#bg)"/><rect width="1280" height="720" fill="url(#glow)"/>`;
 const material=images.length?`
 <rect x="624" y="92" width="604" height="338" rx="18" fill="${xml(surface)}" opacity="0.88" stroke="${xml(accent)}" stroke-opacity="0.3" stroke-width="2"/>
 <text x="646" y="120" font-family="${xml(theme.fonts.mono)}" font-size="13" letter-spacing="2" fill="${xml(accent)}">真实上传素材 · ${images.length}</text>
 ${images.slice(0,4).map((img:any,index:number)=>{
  const col=index%2,row=Math.floor(index/2);
  const x=646+col*282,y=136+row*142,w=264,h=126;
  return `<g><rect x="${x}" y="${y}" width="${w}" height="${h}" rx="10" fill="${xml(background)}" stroke="${xml(accent)}" stroke-opacity="0.22"/><image href="${img.dataUri}" x="${x+4}" y="${y+4}" width="${w-8}" height="${h-24}" preserveAspectRatio="xMidYMid meet"/><text x="${x+8}" y="${y+h-7}" font-family="${xml(theme.fonts.mono)}" font-size="11" fill="${xml(muted)}">${xml(String(img.label).slice(0,24))}</text></g>`;
 }).join('')}`:'';
 return `<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720" viewBox="0 0 1280 720">
 ${base}${material}
 <rect x="64" y="48" width="268" height="38" rx="19" fill="${xml(surface)}" opacity="0.88"/>
 <text x="88" y="73" font-family="${xml(theme.fonts.mono)}" font-size="15" letter-spacing="2" fill="${xml(accent)}">SCENE PREVIEW · ${xml(scene.id)}</text>
 ${duration?`<rect x="1136" y="48" width="80" height="38" rx="19" fill="${xml(surface)}" opacity="0.88"/><text x="1176" y="73" text-anchor="middle" font-family="${xml(theme.fonts.mono)}" font-size="15" fill="${xml(muted)}">${xml(duration)}</text>`:''}
 ${projectTitle?`<text x="1216" y="116" text-anchor="end" font-family="${xml(theme.fonts.body)}" font-size="15" fill="${xml(muted)}" opacity="0.85">${xml(String(projectTitle).slice(0,28))}</text>`:''}
 <rect x="64" y="448" width="1152" height="224" rx="22" fill="${xml(surface)}" opacity="0.92" stroke="${xml(accent)}" stroke-opacity="0.25" stroke-width="2"/>
 <rect x="96" y="472" width="44" height="5" rx="2.5" fill="${xml(accent)}"/>
 <text x="154" y="480" font-family="${xml(theme.fonts.mono)}" font-size="15" letter-spacing="2" fill="${xml(muted)}">${images.length?'真实素材 · 静态预览帧':'SKILL DRAFT · STATIC FRAME'}</text>
 ${linesSvg(heading,{x:96,y:524,size:38,lineHeight:46,fill:text,weight:700,font:theme.fonts.heading})}
 ${linesSvg(narration,{x:96,y:598,size:20,lineHeight:28,fill:text,font:theme.fonts.body})}
 ${linesSvg(visual,{x:96,y:646,size:15,lineHeight:22,fill:muted,font:theme.fonts.body})}
 </svg>`;
}
async function frameUsesUploadedMaterial(file:string){
 const ext=path.extname(file).toLowerCase();
 if(ext!=='.svg')return true;
 try{const content=await readFile(file,'utf8');return /data:image\//i.test(content)||/<image[^>]+href=["']data:image\//i.test(content)}catch{return false}
}
function planHasImageMaterial(plan:any,assetManifest:any){
 const assets=assetManifest?.assets||[];
 for(const scene of plan?.scenes||[]){
  for(const entry of scene.assets||[]){
   if(typeof entry!=='string')continue;
   const matched=assets.find((asset:any)=>asset.relativePath===entry||asset.id===entry||(typeof asset.relativePath==='string'&&asset.relativePath.endsWith('/'+entry)));
   if(matched?.type==='image')return true;
   if(!matched&&/\.(png|jpe?g|webp|gif|svg)$/i.test(entry))return true;
  }
 }
 return false;
}

export async function preparePlanStyleFrames({cwd,plan,project,jobId,previewsDir,assetManifest,forcePlatform=false}:{cwd:string;plan:any;project:any;jobId:string;previewsDir:string;assetManifest?:any;forcePlatform?:boolean}){
 await mkdir(previewsDir,{recursive:true});
 const frames:any[]=[];
 let agentFrames=forcePlatform?[]:await collectAgentFrames(cwd,plan);
 let fallbackReason='';
 if(agentFrames.length&&planHasImageMaterial(plan,assetManifest)){
  const checks=await Promise.all(agentFrames.map(item=>frameUsesUploadedMaterial(item.file)));
  const materialFrames=agentFrames.filter((_,index)=>checks[index]);
  if(materialFrames.length<agentFrames.length)fallbackReason=materialFrames.length?'部分 Skill 静态预览帧没有嵌入上传的真实素材，平台已忽略这些帧并用真实素材重新合成':'Skill 静态预览帧没有使用上传的真实素材（例如用自绘图形替代了上传的 IP/角色/产品/截图），平台已改用真实素材合成静态预览帧';
  agentFrames=materialFrames;
 }
 for(const item of agentFrames){
  const ext=path.extname(item.file).toLowerCase().replace('.','');
  const index=frames.length;
  const target=path.join(previewsDir,`${jobId}-plan-style-${index+1}.${ext}`);
  try{await copyFile(item.file,target)}catch{continue}
  frames.push({index,ext,title:item.title||path.basename(item.file),note:item.note||'由 AI / Skill 根据方案生成的风格帧',generatedBy:'agent'});
 }
 if(frames.length)return frames;
 const theme=pickTheme(plan);
 const direction=String(plan?.style?.direction||'视觉方向');
 const summary=String(plan?.understanding?.summary||'');
 const scenes=Array.isArray(plan?.scenes)?plan.scenes:[];
 const projectTitle=String(project?.title||'未命名视频');
 if(scenes.length){
  for(const [index,scene] of scenes.slice(0,6).entries()){
   const images=await sceneImages(cwd,scene,assetManifest);
   const target=path.join(previewsDir,`${jobId}-plan-style-${index+1}.svg`);
   await writeFile(target,sceneFrameSvg({theme,scene,projectTitle,images}));
   const note=fallbackReason?`${fallbackReason}（本帧内嵌 ${images.length} 个真实素材）`:'平台依据 Skill 方案与真实上传素材合成的静态预览帧（供确认构图与风格，不是最终动效画面）';
   frames.push({index,ext:'svg',sceneId:scene.id,title:`${scene.id} · ${scene.purpose||'镜头预览'}`,note,assetsUsed:images.map((image:any)=>image.relative),generatedBy:'platform'});
  }
  return frames;
 }
 const first=scenes[0]||{};
 const second=scenes[1]||scenes[0]||{};
 const definitions=[
  {title:first.purpose||projectTitle,render:()=>frameOne({theme,title:first.purpose||projectTitle,direction,summary})},
  {title:second.purpose||'核心内容布局',render:()=>frameTwo({theme,kicker:'STYLE FRAME 02 · CONTENT',title:second.purpose||'核心内容布局',body:second.narration||second.visual||summary,items:scenes.slice(0,4).map((scene:any)=>scene.purpose||scene.id)})},
  {title:'配色、字体与气质',render:()=>frameThree({theme,direction,summary})},
 ];
 for(const [index,definition] of definitions.entries()){
  const target=path.join(previewsDir,`${jobId}-plan-style-${index+1}.svg`);
  await writeFile(target,definition.render());
  frames.push({index,ext:'svg',title:definition.title,note:'平台依据方案风格参数生成的示意风格帧，供确认视觉方向；不是成片画面',generatedBy:'platform'});
 }
 return frames;
}

/** Render a real keyframe preview for a recommended style using the user's
 *  uploaded materials (and optionally their style reference image). */
export async function renderStylePreviewFrame({cwd,plan,project,assetManifest,style,referenceImage}:{cwd:string;plan:any;project:any;assetManifest?:any;style:any;referenceImage?:any}){
 const manifest=assetManifest||project?.assetManifest;
 const scenes=Array.isArray(plan?.scenes)?plan.scenes:[];
 let chosen:any=scenes[0]||{id:'S01',purpose:'风格关键帧预览',narration:'',visual:'',assets:[]};
 let images:any[]=[];
 for(const scene of scenes){
  const found=await sceneImages(cwd,scene,manifest,{limit:2,maxWidth:480});
  if(found.length){chosen=scene;images=found;break}
 }
 if(!images.length&&scenes[0])images=await sceneImages(cwd,scenes[0],manifest,{limit:2,maxWidth:480});
 if(referenceImage?.path){
  const uri=await scaledImageDataUri(referenceImage.path,480).catch(()=>null);
  if(uri)images=[...images.slice(0,1),{dataUri:uri,label:`参考图 · ${referenceImage.name||path.basename(referenceImage.path)}`}];
 }
 const theme=resolveTheme(style?.themeId||'studio',{colors:style?.colors});
 const label=style?.name||style?.id||'风格预览';
 const previewScene={
  ...chosen,
  id:chosen.id||'S01',
  purpose:`${label} · ${chosen.purpose||'关键帧预览'}`,
  narration:chosen.narration||'',
  visual:chosen.visual||chosen.design||'',
 };
 return sceneFrameSvg({theme,scene:previewScene,projectTitle:project?.title||'风格关键帧预览',images});
}

const keyframeExts=new Set(['.png','.jpg','.jpeg','.webp','.svg']);
const safeSceneSegment=(value:any)=>String(value??'scene').replace(/[^a-zA-Z0-9._-]+/g,'_').replace(/^\.+/,'').slice(0,60)||'scene';

/** Keyframe confirmation is a fast gate before any Remotion work. Validate the
 *  Skill-authored per-scene keyframe paths; when a scene has none (or only
 *  invalid paths), generate an explicitly labelled static fallback in the same
 *  work directory so the user can still review and confirm every shot. */
export async function ensureStoryboardKeyframes({cwd,artifact,project,assetManifest}:{cwd:string;artifact:any;project:any;assetManifest?:any}){
 const warnings:string[]=[];let changed=false;
 const theme=pickTheme(project?.revisions?.plan?.plan);
 const projectTitle=String(project?.title||'未命名视频');
 for(const scene of artifact.scenes||[]){
  const valid:any[]=[];
  const declared=Array.isArray(scene.keyframes)?scene.keyframes:[];
  for(const item of declared){
   const relative=typeof item==='string'?item:item?.path;
   if(typeof relative!=='string'||!relative.trim())continue;
   try{
    const file=await safeFile(cwd,relative);
    if(!keyframeExts.has(path.extname(file).toLowerCase())){warnings.push(`镜头 ${scene.id} 的关键帧格式不受支持：${relative}`);changed=true;continue}
    const info=await stat(file);
    if(!info.isFile()||info.size===0){warnings.push(`镜头 ${scene.id} 的关键帧为空文件：${relative}`);changed=true;continue}
    valid.push(item);
   }catch{warnings.push(`镜头 ${scene.id} 的关键帧路径无效：${relative}`);changed=true}
  }
  if(valid.length){scene.keyframes=valid;continue}
  const segment=safeSceneSegment(scene.id);
  const relative=`design-keyframes/${segment}/01-平台示意关键帧.svg`;
  const file=path.join(cwd,...relative.split('/'));
  await mkdir(path.dirname(file),{recursive:true});
  const images=await sceneImages(cwd,{assets:scene.assets||[]},assetManifest);
  const svg=sceneFrameSvg({
   theme,
   scene:{...scene,purpose:`${scene.id} · ${String(scene.design||'').slice(0,18)}`,visual:String(scene.design||'')},
   projectTitle,images,
  });
  await writeFile(file,svg);
  if(!declared.length)warnings.push(`镜头 ${scene.id} 没有关键帧设计，平台已生成静态示意关键帧兜底（不是 Skill 创意设计），建议返修补齐`);
  else warnings.push(`镜头 ${scene.id} 的关键帧均不可用，平台已生成静态示意关键帧兜底`);
  scene.keyframes=[relative];changed=true;
 }
 return {changed,warnings};
}
