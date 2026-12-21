import {cp,mkdir,writeFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import path from 'node:path';
import {hash} from '../../../../packages/shared/src/contracts.ts';
import {setState} from '../workflow/transitions.ts';
import {runMaterialAgent} from './agent.ts';
import {runMaterialQa,writeMaterialQaReport,sha256File} from './qa.ts';
import {syncMaterialSound,readSfxIndex} from './sfx.ts';
import {validateHtmlDraft,autoNarrationTrack} from './draft.ts';
import {sceneContentHashes,changedMaterialScenes} from '../artifacts/nmt-cache.ts';
import {renderFull} from './production.ts';
import {prepareSoundTools} from '../skills/sound-tools.ts';

// 素材创作成片后的可选音频校准：用户点击成片审核页的「音频校准（earshot）」才会运行。
// 平台从当前成片抽出实际混音 → 同会话 Agent 按 sound-tools.json 的 review 角色工具
// 检查并写 audio/sound-review.json → 若 Agent 改了画面/声音则按 NMT 缓存重新合成并
// 再让 Agent 复核新混音（最多两轮）→ 重跑确定性质检 → 生成新成片版本、失效成片审批。

const MAX_ROUNDS=2;

async function extractMix(cwd:string,sourceOutput:string){
 const mixFile=path.join(cwd,'audio','mix.wav');
 await mkdir(path.dirname(mixFile),{recursive:true});
 try{
  execFileSync('ffmpeg',['-y','-v','error','-i',sourceOutput,'-vn','-ac','2','-ar','48000',mixFile],{stdio:['ignore','ignore','ignore']});
 }catch{
  return null;
 }
 const sha=await sha256File(mixFile);
 if(!sha)return null;
 const mixManifest={file:'audio/mix.wav',sha256:sha,preview:path.relative(cwd,sourceOutput),at:new Date().toISOString()};
 await writeFile(path.join(cwd,'audio','mix-manifest.json'),JSON.stringify(mixManifest,null,2));
 return mixManifest;
}

export async function runMaterialAudioReview({ctx,project,job,projectDir,cwd,onLog}:{ctx:any;project:any;job:any;projectDir:string;cwd:string;onLog:(text:string)=>void}){
 const revision=project.revisions?.production;
 if(!revision?.artifact)throw new Error('当前项目还没有成片，无法做音频校准');
 const config=project.config.production||project.config.plan||{};
 const collector=ctx.artifacts[config.artifact];
 await ctx.prepareAgentAssets(project,cwd);
 try{await prepareSoundTools(cwd)}catch{}
 const previewSource=path.join(projectDir,'previews',revision.jobId+'.mp4');
 const sourceOutput=existsSync(previewSource)?previewSource:path.join(cwd,'.studio-render','preview.mp4');
 if(!existsSync(sourceOutput))throw new Error('当前成片预览文件不存在，无法做音频校准');
 const mixManifest=await extractMix(cwd,sourceOutput);
 if(!mixManifest)throw new Error('当前成片没有可用的音轨，无法做音频校准');
 const collectArtifact=async()=>{
  const manifest=await collector.collect(cwd,'production').catch((error:any)=>{throw new Error('成片产物无法收集：'+error.message)});
  manifest.adapterId=config.artifact;
  const artifact=manifest.storyboard;
  if(!artifact.narrationAsset&&project.revisions.plan?.plan?.understanding?.narrationAsset)artifact.narrationAsset=project.revisions.plan.plan.understanding.narrationAsset;
  if(manifest.engine==='nmt'){artifact.renderEngine='nmt';artifact.nmt=manifest.nmt;autoNarrationTrack(cwd,artifact)}
  else if(manifest.engine)artifact.renderEngine=manifest.engine;
  return manifest;
 };
 let artifactManifest=await collectArtifact();
 let artifact=artifactManifest.storyboard;
 let synced=await syncMaterialSound({cwd,artifact});
 let lastSnapshots=await sceneContentHashes(cwd,artifact);
 let lastCuesHash=hash(synced.events);
 let currentMix=mixManifest;
 let currentOutput=sourceOutput;
 const changedScenes:string[]=[];
 for(let round=0;round<MAX_ROUNDS;round++){
  job.mixManifest=currentMix;
  onLog(round===0?`\n[音频校准] 第 ${round+1} 轮：针对实际混音 ${currentMix.file}（sha256 ${currentMix.sha256.slice(0,12)}）执行声音检查与必要微调…\n`:`\n[音频校准] 平台已重新合成成片，第 ${round+1} 轮：针对新的实际混音（sha256 ${currentMix.sha256.slice(0,12)}）复核…\n`);
  await runMaterialAgent({ctx,project,job,cwd,projectDir,onLog,stageOverride:'audio-review'});
  artifactManifest=await collectArtifact();
  artifact=artifactManifest.storyboard;
  const snapshots=await sceneContentHashes(cwd,artifact);
  const changed=changedMaterialScenes(lastSnapshots,snapshots);
  synced=await syncMaterialSound({cwd,artifact,changedSceneIds:changed.length?changed:undefined});
  const cuesHash=hash(synced.events);
  const cuesChanged=cuesHash!==lastCuesHash;
  lastSnapshots=snapshots;lastCuesHash=cuesHash;
  for(const id of changed)if(!changedScenes.includes(id))changedScenes.push(id);
  onLog(`[音频校准] 第 ${round+1} 轮检查完成：变化镜头 ${changed.join('、')||'无'}${cuesChanged?'；声音 cue 有变化':''}\n`);
  if(!changed.length&&!cuesChanged)break;
  // 有变化：重新合成整片与混音（NMT 按镜缓存复用未变镜头），然后进入下一轮复核
  const rendered=await renderFull({ctx,cwd,projectDir,project,artifact,artifactManifest,job,onLog});
  currentOutput=rendered.output;currentMix=rendered.mixManifest;
  lastCuesHash=hash((await syncMaterialSound({cwd,artifact})).events);
 }
 for(const problem of validateHtmlDraft(artifact,artifactManifest))artifactManifest.warnings=[...(artifactManifest.warnings||[]),problem];
 // 无变化时用当前成片预览作为新版本预览；有变化时 renderFull 已复制 previews/<job.id>.mp4
 if(!existsSync(path.join(projectDir,'previews',job.id+'.mp4')))await cp(currentOutput,path.join(projectDir,'previews',job.id+'.mp4'));
 const qa=await runMaterialQa({cwd,artifact,previewFile:currentOutput});
 await writeMaterialQaReport(projectDir,qa);
 await cp(path.join(projectDir,'qa-report.json'),path.join(cwd,'qa-report.json')).catch(()=>{});
 const revisionHash=hash({artifactManifest:hash(artifactManifest?.artifacts||[]),artifact,qa:qa.items.map(item=>[item.id,item.status]),mix:currentMix});
 project.revisionHistory||=[];
 if(project.revisions.production)project.revisionHistory.push({stage:'production',revision:project.revisions.production});
 const soundIndex=await readSfxIndex(cwd);
 project.revisions.production={
  artifactManifest,artifactAdapterId:config.artifact,artifact,cwd,jobId:job.id,hash:revisionHash,
  provenance:{agentId:config.agent||'',skillId:config.skill||'platform'},createdAt:new Date().toISOString(),
  draft:{preview:path.posix.join('previews',job.id+'.mp4'),playerUrl:`/player/${project.id}/${job.id}/index.html`,qa,changedScenes,mix:currentMix,sound:{assets:Object.keys(soundIndex.assets).length,events:synced.events.length}},
 };
 await writeFile(path.join(projectDir,'.studio','render-manifest.json'),JSON.stringify(project.revisions.production,null,2));
 await ctx.syncWorkspace(projectDir,project,onLog);
 if(ctx.library){try{const {absorbStageIntoLibrary}=await import('../library/cache.ts');await absorbStageIntoLibrary({library:ctx.library,project,cwd,projectDir,uploadsRoot:ctx.uploadsRoot,job,onLog})}catch(error:any){onLog(`\n[素材库] 入库失败（不影响项目）：${error.message}\n`)}}
 // 成片被音频校准更新：失效成片审批与导出，回到成片审核让用户重新确认
 ctx.invalidate(project,'production');
 delete project.outputJob;
 ctx.openCheckpoint(project,'delivery');
 setState(project,'DELIVERY_REVIEW',x=>ctx.store.save(x));
 job.status='completed';ctx.store.job(job);ctx.store.save(project);
 return true;
}
