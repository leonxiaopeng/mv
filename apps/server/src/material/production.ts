import {mkdir,writeFile,cp} from 'node:fs/promises';
import path from 'node:path';
import {assert,hash} from '../../../../packages/shared/src/contracts.ts';
import {setState} from '../workflow/transitions.ts';
import {runMaterialQa,writeMaterialQaReport,sha256File} from './qa.ts';
import {syncMaterialSound,readSfxIndex} from './sfx.ts';
import {validateHtmlDraft,autoNarrationTrack} from './draft.ts';
import {flowFor,prevStage} from '../workflow/flow.ts';
import {prepareSoundTools} from '../skills/sound-tools.ts';
import {materialQuality} from './quality.ts';

// 素材创作正式制作：按镜头缓存渲染成片预览与混音 → 确定性质检 → 成片审核
// （DELIVERY_REVIEW）。earshot 音频校准不在本阶段自动执行：用户在成片审核页
// 选择后才由可选的 audio-review 阶段运行（见 audio-review.ts）。

export async function renderFull({ctx,cwd,projectDir,project,artifact,artifactManifest,job,onLog}:{ctx:any;cwd:string;projectDir:string;project:any;artifact:any;artifactManifest:any;job:any;onLog:(text:string)=>void}){
 const output=path.join(cwd,'.studio-render','preview.mp4');
 await mkdir(path.dirname(output),{recursive:true});
 const result=await ctx.renderer.render(cwd,artifact,output,materialQuality(project,'preview'),{manifest:artifactManifest,partial:false,forceSingleSample:true,onLog,signal:ctx.abort.signal});
 await mkdir(path.join(projectDir,'previews'),{recursive:true});
 await cp(output,path.join(projectDir,'previews',job.id+'.mp4'));
 // 实际混音参考文件：把成片音轨单独抽出，供 earshot 等工具检查对象落盘。
 const mixFile=path.join(cwd,'audio','mix.wav');
 await mkdir(path.dirname(mixFile),{recursive:true});
 let hasAudio=false;
 try{
  const {execFileSync}=await import('node:child_process');
  execFileSync('ffmpeg',['-y','-v','error','-i',output,'-vn','-ac','2','-ar','48000',mixFile]);
  hasAudio=true;
 }catch{}
 const mixManifest={file:hasAudio?'audio/mix.wav':null,sha256:hasAudio?await sha256File(mixFile):null,preview:path.relative(cwd,output),at:new Date().toISOString()};
 await writeFile(path.join(cwd,'audio','mix-manifest.json'),JSON.stringify(mixManifest,null,2));
 return {output,result,mixManifest};
}

function assertPlanApproved(project:any){
 const flow=flowFor(project);
 const prev=prevStage(flow,'production');
 assert(project.checkpoints?.plan?.status==='approved','创作方案尚未批准，不能进入制作');
 assert(project.checkpoints.plan.approvedHash===project.revisions.plan?.hash,'创作方案已变化，必须重新审核');
 if(prev&&prev!=='plan')assert(project.checkpoints?.[prev]?.status==='approved','前一检查点尚未批准，不能开始制作');
}

export async function runMaterialProduction({ctx,project,job,projectDir,cwd,onLog}:{ctx:any;project:any;job:any;projectDir:string;cwd:string;onLog:(text:string)=>void}){
 assertPlanApproved(project);
 const config=project.config.production||project.config.plan||{};
 const collector=ctx.artifacts[config.artifact];
 await ctx.prepareAgentAssets(project,cwd);
 const artifactManifest=await collector.collect(cwd,'production').catch((error:any)=>{throw new Error('成片产物无法收集：'+error.message)});
 artifactManifest.adapterId=config.artifact;
 const artifact=artifactManifest.storyboard;
 if(!artifact.narrationAsset&&project.revisions.plan?.plan?.understanding?.narrationAsset)artifact.narrationAsset=project.revisions.plan.plan.understanding.narrationAsset;
 if(artifactManifest.engine==='nmt'){artifact.renderEngine='nmt';artifact.nmt=artifactManifest.nmt;autoNarrationTrack(cwd,artifact)}
 await prepareSoundToolsSafely(cwd);
 const soundSync=await syncMaterialSound({cwd,artifact});
 // 按镜头缓存渲染成片与混音（初稿渲染过的镜头直接复用，不重截帧）
 const first=await renderFull({ctx,cwd,projectDir,project,artifact,artifactManifest,job,onLog});
 onLog(`[素材创作] 成片预览渲染完成：截图 ${first.result.captures??0} 帧，复用镜头 ${(first.result.reusedScenes||[]).join('、')||'无'}\n`);
 const finalArtifact=artifact,finalManifest=artifactManifest,finalPreview=first.output,finalMix=first.mixManifest;
 const issues=validateHtmlDraft(finalArtifact,finalManifest);
 for(const problem of issues)artifactManifest.warnings=[...(artifactManifest.warnings||[]),problem];
 // 确定性质检（不依赖 AI；earshot 声音检查默认未执行，由用户可选触发音频校准）
 const qa=await runMaterialQa({cwd,artifact:finalArtifact,previewFile:finalPreview});
 await writeMaterialQaReport(projectDir,qa);
 await cp(path.join(projectDir,'qa-report.json'),path.join(cwd,'qa-report.json')).catch(()=>{});
 // 成片审核版本
 const revisionHash=hash({artifactManifest:hash(finalManifest?.artifacts||[]),artifact:finalArtifact,qa:qa.items.map(item=>[item.id,item.status])});
 project.revisionHistory||=[];
 if(project.revisions.production)project.revisionHistory.push({stage:'production',revision:project.revisions.production});
 project.revisions.production={
  artifactManifest:finalManifest,artifactAdapterId:config.artifact,artifact:finalArtifact,cwd,jobId:job.id,hash:revisionHash,
  provenance:{agentId:config.agent||'',skillId:config.skill||'platform'},createdAt:new Date().toISOString(),
  draft:{preview:path.posix.join('previews',job.id+'.mp4'),playerUrl:`/player/${project.id}/${job.id}/index.html`,qa,changedScenes:[],mix:finalMix,sound:{assets:Object.keys((await readSfxIndex(cwd)).assets).length,events:soundSync.events.length}},
 };
 await writeFile(path.join(projectDir,'.studio','render-manifest.json'),JSON.stringify(project.revisions.production,null,2));
 await ctx.syncWorkspace(projectDir,project,onLog);
 if(ctx.library){try{const {absorbStageIntoLibrary}=await import('../library/cache.ts');await absorbStageIntoLibrary({library:ctx.library,project,cwd,projectDir,uploadsRoot:ctx.uploadsRoot,job,onLog})}catch(error:any){onLog(`\n[素材库] 入库失败（不影响项目）：${error.message}\n`)}}
 ctx.openCheckpoint(project,'delivery');
 setState(project,'DELIVERY_REVIEW',x=>ctx.store.save(x));
 job.status='completed';ctx.store.job(job);ctx.store.save(project);
 return true;
}

async function prepareSoundToolsSafely(cwd:string){
 try{return await prepareSoundTools(cwd)}catch{return []}
}
