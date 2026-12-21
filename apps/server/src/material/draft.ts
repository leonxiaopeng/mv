import {mkdir,readFile,writeFile,stat} from 'node:fs/promises';
import {existsSync,statSync} from 'node:fs';
import path from 'node:path';
import {assert,hash,validateCreativePlan,aspectWarning,planDecision} from '../../../../packages/shared/src/contracts.ts';
import {setState} from '../workflow/transitions.ts';
import {flowFor} from '../workflow/flow.ts';
import {sceneContentHashes,changedMaterialScenes} from '../artifacts/nmt-cache.ts';
import {runMaterialAgent} from './agent.ts';
import {readSfxIndex,syncMaterialSound} from './sfx.ts';
import {materialQuality} from './quality.ts';
import {checkMaterialDraft} from './check.ts';

// 素材创作初稿（plan / draft-update）收尾：校验产物、NMT 浅层预览（按镜头缓存）、
// 合并问题清单、保存每镜内容哈希快照并打开方案审核检查点。


/** NMT 的混音只读 studio-artifacts.json 的 audioTracks 与声音 cue；真实口播
 *  音频必须显式成为 voice 音轨。文生图/模型不该猜这件事：平台在这里从
 *  understanding.narrationAsset 自动推导并补齐，避免初稿预览没有口播。 */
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
const fallbackPlan=()=>({schemaVersion:2,understanding:{summary:''},style:{direction:''},assets:{existing:[],needs:[]},scenes:[],skillSources:[]});

export function validateHtmlDraft(artifact:any,manifest:any):string[]{
 const problems:string[]=[];
 if(manifest?.engine&&manifest.engine!=='nmt')problems.push(`初稿产物引擎为 ${manifest.engine}，素材创作固定使用 HTML/NMT 引擎`);
 const nmt=artifact?.nmt;
 if(!nmt?.entry)problems.push('studio-artifacts.json 缺少 nmt.entry（HTML 总入口）');
 for(const scene of artifact?.scenes||[]){
  const segment=nmt?.scenes?.[scene.id];
  if(!segment?.entry)problems.push(`镜头 ${scene.id} 缺少独立 HTML 入口（nmt.scenes.${scene.id}.entry）`);
 }
 if(Number(nmt?.motionBlurSamples)>1)problems.push('素材创作固定每帧只截图一次：nmt.motionBlurSamples 必须为 1（已忽略多采样）');
 return problems;
}

async function readJsonFile(file:string,fallback:any){try{return JSON.parse(await readFile(file,'utf8'))}catch{return fallback}}
async function hasRealNarration(project:any,plan:any){
 if(plan?.understanding?.narrationAsset)return true;
 const assets=project.assetManifest?.assets||[];
 return assets.some((asset:any)=>asset?.type==='subtitle'||(asset?.type==='audio'&&!/bgm|music|配乐|背景音/i.test(String(asset.relativePath||''))));
}

async function renderDraftPreview({ctx,cwd,artifact,artifactManifest,project,projectDir,job,onLog}:{ctx:any;cwd:string;artifact:any;artifactManifest:any;project:any;projectDir:string;job:any;onLog:(text:string)=>void}){
 const failedScenes:string[]=[];const renderErrors:Array<{sceneId:string;error:string}>=[];
 const previewFile=path.join(projectDir,'previews',job.id+'.mp4');
 await mkdir(path.dirname(previewFile),{recursive:true});
 if(artifact.renderEngine!=='nmt')return {preview:null,failedScenes,renderErrors};
 try{
  const result=await ctx.renderer.render(cwd,artifact,previewFile,qualityForProject(project),{manifest:artifactManifest,partial:true,forceSingleSample:true,onLog,signal:ctx.abort.signal});
  onLog(`\n[初稿预览] 截图 ${result.captures??0} 帧；渲染镜头 ${(result.renderedScenes||[]).join('、')||'无'}；复用缓存 ${(result.reusedScenes||[]).join('、')||'无'}${result.failedScenes?.length?`；失败镜头 ${result.failedScenes.join('、')}`:''}\n`);
  if(result.failedScenes?.length){failedScenes.push(...result.failedScenes);renderErrors.push(...(result.renderErrors||result.failedScenes.map((sceneId:string)=>({sceneId,error:'渲染失败'}))))}
  if(result.partial)return {preview:previewFile,partial:true,failedScenes,renderErrors,result};
  return {preview:previewFile,failedScenes,renderErrors,result};
 }catch(error:any){
  const failed:any=Array.isArray(error?.failedScenes)&&error.failedScenes.length?error.failedScenes:artifact.scenes.map((scene:any)=>scene.id);
  const errors:any=Array.isArray(error?.renderErrors)&&error.renderErrors.length?error.renderErrors:[{sceneId:failed[0]||'?',error:String(error?.message||error)}];
  failedScenes.push(...failed);renderErrors.push(...errors);
  onLog(`\n[初稿预览] 渲染失败：${error?.message||error}\n`);
  return {preview:null,failedScenes,renderErrors};
 }
}
function qualityForProject(project:any){return materialQuality(project,'preview')}

/** 读取 Agent 的问题清单 draft-issues.json（数组或 {issues:[...]}）。 */
export async function readDraftIssues(cwd:string){
 const raw=await readJsonFile(path.join(cwd,'draft-issues.json'),null);
 const list=Array.isArray(raw)?raw:Array.isArray(raw?.issues)?raw.issues:[];
 return list.filter((item:any)=>item&&typeof item==='object').map((item:any)=>({kind:String(item.kind||'other'),sceneId:item.sceneId?String(item.sceneId):null,message:String(item.message||item.text||'').trim(),source:'agent'})).filter(item=>item.message);
}

/** 保存方案/初稿 revision，打开 plan 检查点；若方案曾批准则失效审批与下游版本。 */
export async function saveMaterialPlanRevision({ctx,project,projectDir,cwd,job,plan,artifact,artifactManifest,preview,failedScenes,issues,sceneSnapshots,sound,onLog}:{ctx:any;project:any;projectDir:string;cwd:string;job:any;plan:any;artifact:any;artifactManifest:any;preview:string|null;failedScenes:string[];issues:any[];sceneSnapshots:Record<string,string>;sound:any;onLog:(text:string)=>void}){
 const script=project.script||null;
 const manifestHash=hash(artifactManifest?.artifacts||[]);
 const revisionHash=hash({plan:planDecision(plan),script,artifactManifest:manifestHash,preview:Boolean(preview)});
 const wasApproved=project.checkpoints?.plan?.status==='approved';
 const priorRevision=project.revisions.plan;
 if(priorRevision&&priorRevision.hash!==revisionHash){project.revisionHistory||=[];project.revisionHistory.push({stage:'plan',revision:priorRevision})}
 const draft={
  preview:preview?path.posix.join('previews',path.basename(preview)):null,
  playerUrl:preview?`/player/${project.id}/${job.id}/index.html`:null,
  issues:issues.filter(item=>item.message),
  failedScenes:[...new Set(failedScenes)],
  sceneSnapshots,
  sound:{assets:Object.keys(sound?.assets||{}).length,events:(sound?.events||[]).length},
  renderedAt:new Date().toISOString(),
 };
 project.revisions.plan={plan,script,evidence:null,styleFrames:[],cwd,jobId:job.id,hash:revisionHash,provenance:{agentId:project.config.plan?.agent||'',skillId:project.config.plan?.skill||'platform'},assetManifestHash:hash(project.assetManifest||{}),createdAt:new Date().toISOString(),artifact,artifactManifest,artifactAdapterId:project.config.plan?.artifact,draft};
 await ctx.writePlanFiles(projectDir,cwd,plan);
 await writeFile(path.join(projectDir,'draft-issues.json'),JSON.stringify({issues:issues.map(({kind,sceneId,message,source}:any)=>({kind,sceneId,message,source}))},null,2));
 if(script)await writeFile(path.join(projectDir,'creative-script.json'),JSON.stringify(script,null,2));
 if(wasApproved){
  // 方案批准后被修改：方案及下游审批全部失效，下游版本归档，回到方案审核。
  ctx.invalidate(project,'plan');
  delete project.materialStrategy;
  delete project.outputJob;
  const flow=flowFor(project);
  for(const downstream of flow.slice(1))if(project.revisions[downstream]){project.revisionHistory||=[];project.revisionHistory.push({stage:downstream,revision:project.revisions[downstream]});delete project.revisions[downstream]}
  onLog('\n[素材创作] 初稿已更新并作废方案与下游审批，请重新审稿。\n');
 }
 ctx.openCheckpoint(project,'plan');
 setState(project,'PLAN_REVIEW',x=>ctx.store.save(x));
 await ctx.syncWorkspace(projectDir,project,onLog);
 return project.revisions.plan;
}

/** plan / draft-update 阶段收尾（Agent 已执行完毕或由上层调用）。 */
export async function finishMaterialDraft({ctx,project,projectDir,cwd,job,onLog,plan,hintedChangedScenes,renderPreview=true}:{ctx:any;project:any;projectDir:string;cwd:string;job:any;onLog:(text:string)=>void;plan?:any;hintedChangedScenes?:string[];renderPreview?:boolean}){
 const issues:any[]=[];
 let raw:any=null;
 try{raw=await ctx.readPlanFile(cwd)}catch(error:any){issues.push({kind:'script',sceneId:null,message:`未找到或无法读取 creative-plan.json：${error.message}`,source:'platform'})}
 let resolvedPlan:any;
 try{resolvedPlan=validateCreativePlan(raw||fallbackPlan())}
 catch(error:any){issues.push({kind:'script',sceneId:null,message:`creative-plan.json 内容按兼容方式读取：${error.message}`,source:'platform'});resolvedPlan={...fallbackPlan(),...(raw&&typeof raw==='object'?raw:{})};resolvedPlan.scenes=Array.isArray(resolvedPlan.scenes)?resolvedPlan.scenes:[]}
 if(plan)resolvedPlan=plan;
 // 脚本先落盘并采集。
 await ctx.ingestStageScript(project,cwd,projectDir,onLog);
 // 产物收集（NMT 索引）。
 let artifact:any=null,artifactManifest:any=null,collectError:string|null=null;
 const config=project.config[job.stage]||project.config.plan||{};
 try{
  const collector=ctx.artifacts[config.artifact];
  artifactManifest=await collector.collect(cwd,'production');
  artifactManifest.adapterId=config.artifact;
  artifact=artifactManifest.storyboard;
  if(!artifact.narrationAsset&&resolvedPlan?.understanding?.narrationAsset)artifact.narrationAsset=resolvedPlan.understanding.narrationAsset;
  if(artifactManifest.engine==='nmt'){artifact.renderEngine='nmt';artifact.nmt=artifactManifest.nmt;autoNarrationTrack(cwd,artifact)}
  else if(artifactManifest.engine)artifact.renderEngine=artifactManifest.engine;
 }catch(error:any){
  collectError=error.message;
  issues.push({kind:'artifact',sceneId:null,message:`初稿工程无法收集：${error.message}`,source:'platform'});
  const scenes=(resolvedPlan.scenes||[]).map((scene:any,index:number)=>{const fps=30;const durationFrames=Math.max(1,Math.round((Number(scene.durationSeconds)||3)*fps));return {id:scene.id,startFrame:0,durationFrames,narration:scene.narration||'',design:scene.purpose||'',assets:scene.assets||[]}});
  artifact={schemaVersion:1,fps:30,width:1920,height:1080,scenes,renderEngine:'none'};
  artifactManifest={schemaVersion:1,artifacts:[],storyboard:artifact,engine:'none',warnings:[]};
 }
 // 静音判断：无配音时不依赖语音合成，requireAudio=false 并列出缺口。
 const narration=await hasRealNarration(project,resolvedPlan);
 artifact.requireAudio=narration;
 if(!narration)issues.push({kind:'voiceover',sceneId:null,message:'未提供配音音频：初稿无口播，待补充配音后更新（不做语音合成）',source:'platform'});
 // 契约问题：先用 Agent 可运行的同一套确定性自检，把具体文件/字段/路径问题直接写进问题清单。
 try{
  const check=await checkMaterialDraft(cwd,{stage:job.stage});
  for(const error of check.errors)issues.push({kind:'artifact',sceneId:null,message:error,source:'platform'});
  for(const warning of check.warnings)onLog(`\n[初稿自检提示] ${warning}\n`);
  onLog(`\n[初稿自检] ${check.ok?'通过':'未通过：'+check.errors.length+' 个错误'}（镜头 ${check.info.scenes}，总帧 ${check.info.durationFrames}，时长 ${check.info.durationSeconds??'未知'}s）\n`);
 }catch(error:any){onLog(`\n[初稿自检] 未能执行：${error.message}\n`)}
 if(!collectError)for(const problem of validateHtmlDraft(artifact,artifactManifest))issues.push({kind:'artifact',sceneId:null,message:problem,source:'platform'});
 const aspectNote=aspectWarning(project.aspect,artifact);if(aspectNote)issues.push({kind:'visual',sceneId:null,message:aspectNote,source:'platform'});
 for(const warning of artifactManifest?.warnings||[])issues.push({kind:'artifact',sceneId:null,message:String(warning),source:'platform'});
 // 声音：同步共享资源引用，未解析项进入问题清单。
 const soundIndex=await readSfxIndex(cwd);
 let soundSync:any={events:[],warnings:[]};
 if(!collectError){try{soundSync=await syncMaterialSound({cwd,artifact,changedSceneIds:undefined})}catch(error:any){soundSync={events:[],warnings:[`声音同步失败：${error.message}`]}}}
 for(const warning of soundSync.warnings||[])issues.push({kind:'sound',sceneId:null,message:String(warning),source:'platform'});
 if(artifact.requireAudio===false&&soundSync.events?.length===0){/* 静音初稿允许无音效 */}
 // 渲染初稿预览（NMT 按镜缓存 + 局部允许失败）。
 let preview:string|null=null;let failedScenes:string[]=[];
 let renderResult:any=null;
 if(renderPreview&&!collectError&&artifact.renderEngine==='nmt'){
  const rendered=await renderDraftPreview({ctx,cwd,artifact,artifactManifest,project,projectDir,job,onLog});
  preview=rendered.preview;failedScenes=rendered.failedScenes;renderResult=rendered.result;
  for(const failure of rendered.renderErrors||[])issues.push({kind:'render',sceneId:failure.sceneId||null,message:`镜头 ${failure.sceneId||'?'} 渲染失败：${failure.error}`,source:'platform'});
 }else if(!renderPreview){
  onLog('\n[初稿预览] 方案阶段只完成结构化产物与确定性自检；视频预览将在方案批准后生成。\n');
 }else if(!collectError){
  issues.push({kind:'artifact',sceneId:null,message:'没有可渲染的 NMT 初稿，预览未生成',source:'platform'});
 }
 if(renderResult?.soundEvents)artifact.soundEvents=renderResult.soundEvents;
 if(renderResult?.warnings?.length)for(const warning of renderResult.warnings)issues.push({kind:'sound',sceneId:null,message:String(warning),source:'platform'});
 // Agent 自己的问题清单与未回答的交互请求。
 for(const item of await readDraftIssues(cwd))issues.push(item);
 for(const item of project.draftInteractions||[])if(!item.handled){issues.push({kind:'question',sceneId:null,message:String(item.question||'').trim(),source:'agent'})}
 // 每镜内容哈希快照：供后续局部更新只重渲变化镜头。
 const sceneSnapshots=artifact.renderEngine==='nmt'?await sceneContentHashes(cwd,artifact):{};
 const previousSnapshots=project.revisions.plan?.draft?.sceneSnapshots||null;
 const changed=(hintedChangedScenes||[]).length?hintedChangedScenes:changedMaterialScenes(previousSnapshots,sceneSnapshots);
 const revision=await saveMaterialPlanRevision({ctx,project,projectDir,cwd,job,plan:resolvedPlan,artifact,artifactManifest,preview,failedScenes,issues,sceneSnapshots,sound:{assets:soundIndex.assets,events:soundSync.events},onLog});
 await writeFile(path.join(projectDir,'.studio','draft-report.json'),JSON.stringify({jobId:job.id,changedScenes:changed,failedScenes,issues:issues.length,renderedAt:new Date().toISOString()},null,2)).catch(()=>{});
 return {revision,changedScenes:changed,issues,artifact,artifactManifest,preview,failedScenes};
}

export async function runMaterialPlanStage({ctx,project,job,projectDir,cwd,onLog}:{ctx:any;project:any;job:any;projectDir:string;cwd:string;onLog:(text:string)=>void}){
 project.capabilityReport=await (async()=>{try{return await (await import('../skills/capability-planner.ts')).planCapabilities({presetId:project.preset,skills:ctx.skills,editors:ctx.editors})}catch{return project.capabilityReport||null}})();
 await runMaterialAgent({ctx,project,job,cwd,projectDir,onLog});
 // 自动收录检索到的素材（若 Agent 使用 asset-finder/found）。
 try{const {ingestFoundAssets}=await import('../workflow/found-assets.ts');const found=await ingestFoundAssets({project,cwd,projectDir,uploadsRoot:ctx.uploadsRoot,onLog});if(found.length)await ctx.refreshAssetManifestFile(project,projectDir)}catch(error:any){onLog(`\n[素材检索] 自动收录失败（不影响当前阶段）：${error.message}\n`)}
 if(ctx.library){try{const {absorbStageIntoLibrary}=await import('../library/cache.ts');await absorbStageIntoLibrary({library:ctx.library,project,cwd,projectDir,uploadsRoot:ctx.uploadsRoot,job,onLog})}catch(error:any){onLog(`\n[素材库] 入库失败（不影响项目）：${error.message}\n`)}}
 const result=await finishMaterialDraft({ctx,project,projectDir,cwd,job,onLog,renderPreview:false});
 project.assetNeeds=result.revision.plan.assets?.needs||[];
 ctx.store.save(project);
 return true;
}
