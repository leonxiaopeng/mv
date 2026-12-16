import {copyFile,link,mkdir,readdir,stat,writeFile} from 'node:fs/promises';
import path from 'node:path';

/** Directory name mirroring the user's uploaded folder (e.g. video-001).
 *  Characters unsafe for filesystems are replaced instead of traversing. */
export function workspaceFolderName(project:any){
 const raw=String(project?.sourceFolder||project?.title||'').trim();
 const clean=raw.replace(/[\\/:*?"<>|\x00-\x1f]/g,'_').replace(/^\.+/,'').trim();
 return clean||('project-'+String(project?.id||'unknown').slice(0,8));
}

const safeFileName=(name:any)=>String(name||'未命名').replace(/[\\/:*?"<>|\x00-\x1f]/g,'_').slice(0,60)||'未命名';

async function copyOnce(src:string,dst:string){
 try{await mkdir(path.dirname(dst),{recursive:true});await copyFile(src,dst,1)}
 catch(error:any){if(error.code!=='EEXIST'&&error.code!=='ENOENT')throw error}
}
async function copyLatest(src:string,dst:string){
 try{await stat(src);await mkdir(path.dirname(dst),{recursive:true});await copyFile(src,dst)}
 catch(error:any){if(error.code!=='ENOENT')throw error}
}
async function linkOrCopy(src:string,dst:string){
 try{await mkdir(path.dirname(dst),{recursive:true});await link(src,dst);return}
 catch(error:any){if(error.code==='EEXIST')return;if(error.code!=='EXDEV'&&error.code!=='EPERM'&&error.code!=='ENOTSUP')throw error}
 await copyOnce(src,dst);
}

const sceneFolderName=(index:number,scene:any,planScene:any)=>{
 const raw=String(planScene?.purpose||scene.purpose||scene.title||scene.design||scene.id||'镜头');
 const cleaned=raw.replace(/[，。！？：；、,.!?:;\s]+/g,' ').trim();
 const label=safeFileName(cleaned).slice(0,16).trim()||safeFileName(scene.id);
 return `D${String(index+1).padStart(2,'0')}_${label}`;
};
const mdCell=(value:any)=>String(value||'').replace(/\|/g,'\\|').replace(/\r?\n/g,' ');
const secondsFor=(artifact:any,scene:any)=>Number.isFinite(scene.startFrame)&&Number.isFinite(scene.durationFrames)&&artifact?.fps?`${(scene.startFrame/artifact.fps).toFixed(2)}s – ${((scene.startFrame+scene.durationFrames)/artifact.fps).toFixed(2)}s`:'';

const strippedRelative=(project:any,asset:any)=>{
 let relative=String(asset?.relativePath||asset?.name||'');
 const prefix=project.sourceFolder?String(project.sourceFolder).replace(/\/+$/,'')+'/':'';
 if(prefix&&relative.startsWith(prefix))relative=relative.slice(prefix.length);
 return relative.replace(/^\/+/, '');
};
async function copyQaFrames(revision:any,sceneId:string,dstDir:string){
 if(!revision?.cwd)return;
 const safe=sceneId.toLowerCase();
 for(const relative of ['out/qa','remotion/out/qa','out/stills','remotion/out/stills']){
  let entries;try{entries=await readdir(path.join(revision.cwd,relative),{withFileTypes:true})}catch{continue}
  for(const entry of entries){
   if(!entry.isFile()||!/\.(png|jpe?g|webp)$/i.test(entry.name))continue;
   if(!entry.name.toLowerCase().startsWith(safe))continue;
   await copyLatest(path.join(revision.cwd,relative,entry.name),path.join(dstDir,entry.name));
  }
 }
}
async function copyTree(srcDir:string,dstDir:string,{overwrite=false}={}){
 let items;try{items=await readdir(srcDir,{withFileTypes:true})}catch{return}
 for(const item of items){
  const src=path.join(srcDir,item.name),dst=path.join(dstDir,item.name);
  if(item.isDirectory())await copyTree(src,dst,{overwrite});
  else if(item.isFile()){if(overwrite)await copyLatest(src,dst);else await copyOnce(src,dst)}
 }
}

/** Publish the project's real artifacts into a readable workspace mirror named
 *  after the uploaded folder. The controller still keeps its canonical files
 *  under projects/<id>; this mirror is for people opening the project folder. */
export async function syncProjectWorkspace({projectDir,project}:{projectDir:string;project:any}){
 const folder=workspaceFolderName(project);
 const root=path.join(projectDir,'workspace',folder);
 for(const dir of ['上传素材','素材/关键帧','口播与字幕/字幕文件','视觉设计/静态预览帧','视觉设计/首镜风格帧','分镜','动效','预览','成片','任务记录'])await mkdir(path.join(root,...dir.split('/')),{recursive:true});
 // Original uploaded material, preserving the user's folder structure inside 上传素材/.
 for(const asset of project.assets||[]){
  if(!asset?.path)continue;
  let relative=String(asset.relativePath||asset.name||path.basename(asset.path));
  const prefix=project.sourceFolder?String(project.sourceFolder).replace(/\/+$/,'')+'/':'';
  if(prefix&&relative.startsWith(prefix))relative=relative.slice(prefix.length);
  else if(asset.origin&&asset.origin!=='user_initial')relative=path.posix.join('补充素材',path.posix.basename(relative));
  if(relative.includes('..'))relative=path.posix.basename(relative);
  await copyOnce(asset.path,path.join(root,'上传素材',...relative.split('/')));
 }
 await copyLatest(path.join(projectDir,'asset-manifest.json'),path.join(root,'素材','asset-manifest.json'));
 await copyTree(path.join(projectDir,'keyframes'),path.join(root,'素材','关键帧'));
 const planRevision=project.revisions?.plan;
 const plan=planRevision?.plan;
 if(plan){
  await copyLatest(path.join(projectDir,'creative-plan.json'),path.join(root,'视觉设计','creative-plan.json'));
  await writeFile(path.join(root,'分镜','分镜草案.json'),JSON.stringify({sourcePlanHash:planRevision.hash,generatedAt:planRevision.createdAt,scenes:plan.scenes||[]},null,2));
  // Organized narration / subtitle script from the Skill or later stages.
  // project.script is the live dynamic document; plan.script is the planning
  // snapshot kept for older projects.
  const script=project.script||plan.script;
  if(script){
   await writeFile(path.join(root,'口播与字幕','script.json'),JSON.stringify(script,null,2));
   const lines=[];
   if(script.source)lines.push('来源：'+script.source);
   if(script.format)lines.push('格式：'+script.format);
   if(lines.length)lines.push('');
   if(script.text)lines.push(script.text,'');
   if(script.paragraphs?.length){
    lines.push('## 语义段落','');
    const list=value=>typeof value==='string'?value:(Array.isArray(value)?value.join('、'):'');
    for(const [index,paragraph] of script.paragraphs.entries()){
     const start=paragraph.startSeconds!==undefined?Number(paragraph.startSeconds).toFixed(1)+'s':'?';
     const end=paragraph.endSeconds!==undefined?Number(paragraph.endSeconds).toFixed(1)+'s':'?';
     lines.push(`### 段落 ${index+1} · ${start} – ${end}${paragraph.sceneId?` (${paragraph.sceneId})`:''}`,'');
     lines.push('口播：'+(paragraph.narration||'（无口播）'),'');
     if(paragraph.onScreen){
      const prompts=list(paragraph.onScreen.prompts||paragraph.onScreen.text);
      const keywords=list(paragraph.onScreen.keywords);
      if(prompts)lines.push('画面提示词：'+prompts);
      if(keywords)lines.push('关键词：'+keywords);
      if(paragraph.onScreen.notes)lines.push('补充说明：'+paragraph.onScreen.notes);
     }
     if(paragraph.visualIntent)lines.push('创作意图与画面表达：'+paragraph.visualIntent);
     if(paragraph.materials?.length){
      lines.push('素材与片段：');
      for(const material of paragraph.materials){
       if(typeof material==='string'){lines.push(`- ${material}`);continue}
       const clip=material.startSeconds!==undefined||material.endSeconds!==undefined?` [${material.startSeconds??'?'}s – ${material.endSeconds??'?'}s]`:'';
       lines.push(`- ${material.path}${clip}${material.note?` · ${material.note}`:''}`);
      }
     }
     if(paragraph.questions?.length){lines.push('待讨论问题：');for(const question of paragraph.questions)lines.push(`- ${question}`)}
     if(paragraph.notes)lines.push('备注：'+paragraph.notes);
     lines.push('');
    }
   }
   if(script.sentences?.length){
    lines.push('## 逐句时间轴','');
    for(const sentence of script.sentences){
     const start=sentence.startSeconds!==undefined?Number(sentence.startSeconds).toFixed(1)+'s':'?';
     const end=sentence.endSeconds!==undefined?Number(sentence.endSeconds).toFixed(1)+'s':'?';
     lines.push(`- [${start} – ${end}]${sentence.sceneId?` (${sentence.sceneId})`:''} ${sentence.text}`);
    }
   }
   if(script.questions?.length){lines.push('','## 需要与用户讨论的问题','');for(const question of script.questions)lines.push(`- ${question}`)}
   if(script.notes)lines.push('','## 备注','',script.notes);
   await writeFile(path.join(root,'口播与字幕','口播稿.md'),lines.join('\n'));
  }else{
   const fallback=(plan.scenes||[]).map((scene:any)=>`## ${scene.id} ${scene.purpose||''}\n${scene.narration||'（无口播）'}\n`).join('\n');
   await writeFile(path.join(root,'口播与字幕','口播稿.md'),fallback||'（本方案没有口播稿记录）\n');
  }
  for(const frame of planRevision.styleFrames||[]){
   const src=path.join(projectDir,'previews',`${planRevision.jobId}-plan-style-${frame.index+1}.${frame.ext}`);
   const name=`${String(frame.index+1).padStart(2,'0')}-${safeFileName(frame.title)}.${frame.ext}`;
   await copyLatest(src,path.join(root,'视觉设计','静态预览帧',name));
  }
  for(const record of project.assetManifest?.assets||[]){
   if(record.type!=='subtitle'||!record.path)continue;
   await copyOnce(record.path,path.join(root,'口播与字幕','字幕文件',safeFileName(record.relativePath||path.basename(record.path))));
  }
 }
 // Source-material lookup used to mirror per-scene material folders like the
 // reference production layout (素材/分段/<sceneId>/...).
 const assetByRelative=new Map<string,string>();
 for(const asset of project.assets||[])if(asset?.path)assetByRelative.set(strippedRelative(project,asset),asset.path);
 for(const asset of project.assetManifest?.assets||[])if(asset?.path)assetByRelative.set(strippedRelative(project,asset),asset.path);
 const resolveAsset=(reference:string)=>{
  const clean=String(reference||'').replace(/^public\/assets\//,'').replace(/^assets\//,'').replace(/^\/+/, '');
  if(assetByRelative.has(clean))return assetByRelative.get(clean);
  for(const [relative,file] of assetByRelative)if(relative.endsWith('/'+clean))return file;
  return null;
 };
 const keyframesRevision=project.revisions?.keyframes;
 const board=project.revisions?.storyboard||keyframesRevision;
 if(board){
  await copyLatest(path.join(projectDir,'storyboard.json'),path.join(root,'分镜','storyboard.json'));
  for(let index=0;index<(board.styleFrames||[]).length;index++)await copyLatest(path.join(projectDir,'previews',`${board.jobId}-style-${index+1}.jpg`),path.join(root,'视觉设计','首镜风格帧',`首镜-${index+1}.jpg`));
  const scenes=board.artifact?.scenes||[];
  const keyframeSource=keyframesRevision||board;
  const planById=new Map((plan?.scenes||[]).map((scene:any)=>[scene.id,scene]));
  const folderNames=scenes.map((scene:any,index:number)=>sceneFolderName(index,scene,planById.get(scene.id)));
  // Reference-style design folder: 视觉设计/正文镜头剧本.md + one folder per
  // segment (D01_… / 01_干净设计图 / 02_运动标注图 / 参考 / 方案.md).
  const scriptLines=[`# ${project.title} · 正文镜头剧本`,'',`> 同步时间：${new Date().toISOString()}`,''];
  if(plan?.understanding?.summary)scriptLines.push('## 内容理解','',String(plan.understanding.summary),'');
  if(plan?.style?.direction)scriptLines.push('## 视觉方向','',String(plan.style.direction),'');
  if(scenes.length){
   scriptLines.push('## 镜头总表','','| 分段 | 镜头 | 时长 | 配音原文 | 看到什么 | 使用素材 |','| --- | --- | --- | --- | --- | --- |');
   for(let index=0;index<scenes.length;index++){
    const scene=scenes[index],planScene:any=planById.get(scene.id);
    scriptLines.push(`| ${mdCell(folderNames[index])} | ${mdCell(scene.id)} | ${mdCell(secondsFor(board.artifact,scene)||'-')} | ${mdCell(scene.narration||planScene?.narration||'（无口播）')} | ${mdCell(scene.design||scene.visual||planScene?.visual||'')} | ${mdCell((scene.assets||[]).join('、'))} |`);
   }
   scriptLines.push('','## 分段说明','');
   for(let index=0;index<scenes.length;index++){
    const scene=scenes[index],planScene:any=planById.get(scene.id);
    scriptLines.push(`### ${folderNames[index]}（${scene.id}）`,'',`- 配音原文：${scene.narration||planScene?.narration||'（无口播）'}`,`- 看到什么：${scene.design||scene.visual||planScene?.visual||'（未填写）'}`,`- 镜头怎么走：${scene.motionNote||scene.motionSummary||(scene.motionRefs||[]).join('、')||'按分镜节奏推进'}`, (scene.assets||[]).length?`- 使用素材：${scene.assets.join('、')}`:'- 使用素材：待确认','');
   }
  }
  await writeFile(path.join(root,'视觉设计','正文镜头剧本.md'),scriptLines.join('\n'));
  const referenceImages=project.styleReferences||[];
  if(scenes.length&&referenceImages.length){
   const refDir=path.join(root,'视觉设计',folderNames[0],'参考');
   await mkdir(refDir,{recursive:true});
   for(const reference of referenceImages){if(reference?.path)await copyOnce(reference.path,path.join(refDir,safeFileName(reference.name||path.basename(reference.path))))}
   await writeFile(path.join(refDir,'参考说明_v01.md'),`# 参考说明\n\n${referenceImages.map((reference:any)=>`- ${reference.name||path.basename(reference.path||'')}`).join('\n')}\n`);
  }
  for(let index=0;index<scenes.length;index++){
   const scene=scenes[index],sceneId=safeFileName(scene.id),designDir=path.join(root,'视觉设计','镜头设计',sceneId),materialDir=path.join(root,'素材','分段',sceneId);
   const seconds=Number.isFinite(scene.startFrame)&&Number.isFinite(scene.durationFrames)&&board.artifact?.fps?`${(scene.startFrame/board.artifact.fps).toFixed(2)}s – ${((scene.startFrame+scene.durationFrames)/board.artifact.fps).toFixed(2)}s`:'';
   const lines=[`# ${sceneId} 设计说明`,'',`- 时长：${seconds||'未记录'}`,'', '## 口播',scene.narration||'（无口播）','','## 画面设计',scene.design||'（未填写）',''];
   if(scene.assets?.length){lines.push('## 使用素材','');for(const asset of scene.assets)lines.push(`- ${asset}`);lines.push('');}
   if(scene.motionRefs?.length){lines.push('## 动效来源','');for(const ref of scene.motionRefs)lines.push(`- ${typeof ref==='string'?ref:ref.id}`);lines.push('');}
   if(scene.assetRequests?.length){lines.push('## 待补素材','');for(const request of scene.assetRequests)lines.push(`- [${request.kind}] ${request.description}`);lines.push('');}
   await mkdir(designDir,{recursive:true});await mkdir(materialDir,{recursive:true});
   await writeFile(path.join(designDir,'设计说明.md'),lines.join('\n'));
   if(index===0)for(let i=0;i<(board.styleFrames||[]).length;i++)await copyLatest(path.join(projectDir,'previews',`${board.jobId}-style-${i+1}.jpg`),path.join(designDir,'首镜风格帧',`首镜-${i+1}.jpg`));
   if(keyframeSource?.cwd){
    for(const [keyIndex,item] of (scene.keyframes||[]).entries()){
     const relative=typeof item==='string'?item:item?.path;
     if(typeof relative!=='string'||!relative)continue;
     const base=path.resolve(keyframeSource.cwd),src=path.resolve(base,relative);
     if(!src.startsWith(base+path.sep))continue;
     const ext=path.extname(src)||'.png';
     await copyLatest(src,path.join(designDir,'关键帧设计',`${String(keyIndex+1).padStart(2,'0')}-${safeFileName(path.basename(relative,path.extname(relative)))}${ext}`));
    }
   }
   await copyQaFrames(board,scene.id||sceneId,path.join(designDir,'关键帧设计'));
   for(const asset of scene.assets||[]){const src=resolveAsset(asset);if(src)await linkOrCopy(src,path.join(materialDir,...String(asset).replace(/^public\/assets\//,'').replace(/^assets\//,'').replace(/^\/+/, '').split('/')))}
   const folderName=folderNames[index],segmentDir=path.join(root,'视觉设计',folderName);
   for(const asset of scene.assets||[]){const src=resolveAsset(asset);if(src)await linkOrCopy(src,path.join(root,'素材','分段',folderName,...String(asset).replace(/^public\/assets\//,'').replace(/^assets\//,'').replace(/^\/+/, '').split('/')))}
   const cleanDir=path.join(segmentDir,'01_干净设计图'),motionDir=path.join(segmentDir,'02_运动标注图');
   await mkdir(cleanDir,{recursive:true});await mkdir(motionDir,{recursive:true});
   const planScene:any=planById.get(scene.id);
   const segmentPlan=[`# ${folderName} · ${sceneId} 镜头方案`,'',`- 时长：${seconds||'未记录'}`,`- 配音原文：${scene.narration||planScene?.narration||'（无口播）'}`,`- 看到什么：${scene.design||scene.visual||planScene?.visual||'（未填写）'}`,`- 镜头怎么走：${scene.motionNote||scene.motionSummary||(scene.motionRefs||[]).join('、')||'按分镜节奏推进'}`,''];
   if(scene.assets?.length){segmentPlan.push('## 使用素材','');for(const asset of scene.assets)segmentPlan.push(`- ${asset}`);segmentPlan.push('');}
   if(scene.assetRequests?.length){segmentPlan.push('## 待补素材','');for(const request of scene.assetRequests)segmentPlan.push(`- [${request.kind}] ${request.description}`);segmentPlan.push('');}
   await writeFile(path.join(segmentDir,`${folderName}_方案_v01.md`),segmentPlan.join('\n'));
   let copiedClean=false;
   if(keyframeSource?.cwd){
    for(const [keyIndex,item] of (scene.keyframes||[]).entries()){
     const relative=typeof item==='string'?item:item?.path;
     if(typeof relative!=='string'||!relative)continue;
     const base=path.resolve(keyframeSource.cwd),src=path.resolve(base,relative);
     if(!src.startsWith(base+path.sep))continue;
     const ext=path.extname(src)||'.png';
     await copyLatest(src,path.join(cleanDir,`${folderName}_${sceneId}_${String(keyIndex+1).padStart(2,'0')}-${safeFileName(path.basename(relative,path.extname(relative)))}${ext}`));
     copiedClean=true;
    }
   }
   if(!copiedClean){
    const planFrame=(planRevision?.styleFrames||[]).find((frame:any)=>frame.sceneId===scene.id)||(planRevision?.styleFrames||[])[index];
    if(planFrame){const ext=planFrame.ext||'svg';await copyLatest(path.join(projectDir,'previews',`${planRevision.jobId}-plan-style-${planFrame.index+1}.${ext}`),path.join(cleanDir,`${folderName}_${sceneId}_平台示意关键帧.${ext}`));copiedClean=true}
   }
   const motionLines=[`# ${folderName} 运动标注`,'',`- 镜头：${sceneId}`,`- 运动组件：${(scene.motionRefs||[]).map((ref:any)=>typeof ref==='string'?ref:ref?.id||JSON.stringify(ref)).join('、')||'未指定'}`,`- 节奏说明：${scene.motionNote||scene.motionSummary||scene.design||planScene?.visual||'按分镜节奏推进'}`,''];
   await copyQaFrames(board,scene.id||sceneId,motionDir);
   if((scene.motionRefs||[]).length){motionLines.push('## 组件依据','');for(const ref of scene.motionRefs)motionLines.push(`- ${typeof ref==='string'?ref:ref?.id||JSON.stringify(ref)}`);motionLines.push('');}
   await writeFile(path.join(motionDir,`${folderName}_运动标注_v01.md`),motionLines.join('\n'));
  }
 }
 const production=project.revisions?.production;
 const latest=production||board||planRevision;
 const motionRevs=[production,board,keyframesRevision,planRevision];
 let motionSource:string|null=null;
 for(const revision of motionRevs){
  if(!revision?.cwd)continue;
  const candidate=path.join(revision.cwd,'motion-registry.json');
  try{await stat(candidate);motionSource=candidate;break}catch{}
 }
 if(motionSource)await copyLatest(motionSource,path.join(root,'动效','motion-registry.json'));
 if(latest?.jobId)await copyLatest(path.join(projectDir,'previews',`${latest.jobId}.mp4`),path.join(root,'预览','当前预览.mp4'));
 for(const [stage,revision] of Object.entries(project.revisions||{})){
  const cwd=(revision as any)?.cwd;
  if(!cwd)continue;
  await copyLatest(path.join(cwd,'agent-transcript.log'),path.join(root,'任务记录',`${stage}-${(revision as any).jobId||'job'}.log`));
 }
 await copyLatest(path.join(projectDir,'output','final.mp4'),path.join(root,'成片','final.mp4'));
 const updatedAt=new Date().toISOString();
 const directories={
  上传素材:'用户上传的原始素材镜像（保持原来的文件夹结构）',
  素材:'平台规范化的素材清单、视频关键帧，以及按镜头分段（含 Dxx 分镜目录）的素材引用副本',
  口播与字幕:'Skill 整理的口播稿、逐句时间轴与字幕文件',
  视觉设计:'正文镜头剧本、创作预演方案、静态预览帧、首镜风格帧，以及按 Dxx 分段组织的 01_干净设计图 / 02_运动标注图 / 参考 / 方案',
  分镜:'分镜草案与最终 storyboard.json',
  动效:'动效注册表，记录可复用组件与配方依据',
  预览:'当前审核预览视频',
  成片:'审批通过后的高清成片 final.mp4',
  任务记录:'各阶段 Agent 运行记录',
 };
 const info={
  projectId:project.id,
  title:project.title,
  brief:project.brief,
  preset:project.preset,
  status:project.status,
  sourceFolder:project.sourceFolder||null,
  workspaceFolder:folder,
  updatedAt,
  directories,
 };
 await writeFile(path.join(root,'项目信息.json'),JSON.stringify(info,null,2));
 await writeFile(path.join(root,'README.md'),`# ${project.title} 项目工作区\n\n本目录由 AI Video Studio 自动维护，以用户上传的目录名「${folder}」组织。\n\n| 目录 | 内容 |\n| --- | --- |\n${Object.entries(directories).map(([name,description])=>`| ${name}/ | ${description} |`).join('\n')}\n`);
 return {folder,root,relativePath:`projects/${project.id}/workspace/${folder}`,updatedAt};
}
