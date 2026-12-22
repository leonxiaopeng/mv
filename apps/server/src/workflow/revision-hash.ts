import {isScriptFirstProject} from '../../../../packages/shared/src/review.ts';
import path from 'node:path';
import {fileHash,safeFile} from '../artifacts/collector.ts';
import {verifyPublishedPreview,previewMatchesManifest} from '../artifacts/live-preview.ts';
import {assert,hash,planDecision} from '../../../../packages/shared/src/contracts.ts';

export const CURRENT_HASH_VERSION=2;

/** Stable approval inputs, independent of optional analysis reports/preview. */
export function approvalPlanDecision(plan:any){const value=planDecision(plan);if(!value||typeof value!=='object')return value;const {warnings,styleFrames,evidence,script,qa,preview,...decision}=value;return decision}
export function planHashInput(project:any,plan:any,script:any){
 const assets=(project.assets||[]).map((asset:any)=>{const relativePath=asset.relativePath||asset.name||asset.path;const meta=(project.assetManifest?.assets||[]).find((m:any)=>m.relativePath===relativePath);return {relativePath,fingerprint:meta?._fingerprint||asset.sha256||null}}).sort((a:any,b:any)=>String(a.relativePath).localeCompare(String(b.relativePath)));
 const skills=Object.entries(project.skillVersions||{}).map(([id,value]:any)=>[id,value?.fingerprint||null]).sort();
 return {hashVersion:CURRENT_HASH_VERSION,plan:isScriptFirstProject(project)?{...approvalPlanDecision(plan),scenes:plan?.scenes||[]}:approvalPlanDecision(plan),script:script??null,brief:project.brief||'',assets,referenceHash:project.referenceBreakdown?.snapshotHash||null,referenceSource:project.referenceSource?{id:project.referenceSource.id,videoFile:project.referenceSource.videoFile,subtitleFile:project.referenceSource.subtitleFile||null,fingerprint:project.referenceSource._fingerprint||null}:null,style:project.template||null,styleReferences:(project.styleReferences||[]).map((s:any)=>({relativePath:s.relativePath,sha256:s.sha256||null})),creativeReferences:project.creativeReferences||null,mode:project.creationMode||null,skills};
}
export function hashPlanRevision(project:any,plan:any,script:any){
 const hashInput=planHashInput(project,plan,script);
 return {hash:hash(hashInput),hashVersion:CURRENT_HASH_VERSION,hashInput};
}


/** Source/input digest: everything a render or reproducible player needs.
 *  Preview artifacts or helper screenshots are excluded unless explicitly
 *  indexed as the deliverable video. */
export function sourceDigestOf(manifest:any){
 const files=(manifest?.artifacts||[])
  .filter((item:any)=>item&&typeof item.path==='string')
  .map((item:any)=>({path:item.path,sha256:item.sha256}))
  .sort((a:any,b:any)=>a.path.localeCompare(b.path));
 return hash({hashVersion:CURRENT_HASH_VERSION,files,engine:manifest?.engine||null,source:manifest?.source||null,comp:manifest?.comp||null,timeline:manifest?.timeline||null,nmt:manifest?.nmt?{entry:manifest.nmt.entry,scenes:manifest.nmt.scenes,audioTracks:manifest.nmt.audioTracks}:null,htmlEntry:manifest?.htmlEntry||null,htmlExportable:Boolean(manifest?.htmlExportable),previewOnly:Boolean(manifest?.previewOnly)});
}

/** Preview digest is recorded separately: updating a live preview cache must
 *  not invalidate an approved source hash by itself. */
export function previewDigestOf(preview:any){
 if(!preview||preview.stale===true)return null;
 return hash({hashVersion:CURRENT_HASH_VERSION,kind:preview.kind||null,contentHash:preview.contentHash||null,durationSeconds:preview.durationSeconds??null,...(preview.snapshotDigest?{snapshotDigest:preview.snapshotDigest}:{})});
}

export function revisionHashInput({project,planDecision,sourceDigest,previewDigest=null,skillIds,mediaConfig=null}:any){
 return {
  planDecision:planDecision??null,script:project.script||null,sourceDigest:sourceDigest??null,previewDigest:previewDigest??null,
  skillIds:skillIds??project.config?.creation?.skillIds??[],brief:project.brief||'',
  referenceHash:project.referenceBreakdown?.snapshotHash||null,mediaConfig:mediaConfig??null,
 };
}

export function revisionHashV2({planDecision,script,sourceDigest,previewDigest,skillIds,brief,referenceHash,mediaConfig}:any){
 return hash({hashVersion:CURRENT_HASH_VERSION,planDecision:planDecision??null,script:script??null,sourceDigest:sourceDigest??null,previewDigest:previewDigest??null,skillIds:skillIds||[],brief:brief??null,referenceHash:referenceHash??null,mediaConfig:mediaConfig??null});
}

/** Verify a stored revision with its own hash version. Legacy revisions
 *  (no hashVersion) keep the original fingerprint algorithm untouched. */
export async function verifyRevisionHash(ctx:any, revision:any){
 assert(revision?.hash,'版本缺少哈希，无法验证');
 if(revision.hashVersion!==CURRENT_HASH_VERSION){
  const fingerprint=await ctx.fingerprint(revision.cwd,revision.artifact,revision.artifactManifest);
  assert(fingerprint===revision.hash,'批准后的文件发生变化，必须返修并重新审批');
  return true;
 }
 if(revision.editorPreview){
  const relative=path.relative(revision.cwd,revision.editorFile).replace(/\\/g,'/');
  const editor=await safeFile(revision.cwd,relative);
  const {readFile}=await import('node:fs/promises');
  const editorJsonHash=hash(JSON.parse(await readFile(editor,'utf8')));
  const video=revision.quality?.currentReviewVideo;
  assert(video?.verified&&video.jobId===revision.jobId,'工作台审核视频缺少核验记录');
  const videoHash=await fileHash(await safeFile(revision.cwd,video.path));
  const sourceDigest=hash({editor:editorJsonHash,video:videoHash});
  assert(editorJsonHash===revision.editorJsonHash&&videoHash===revision.editorVideoHash&&sourceDigest===revision.sourceDigest&&sourceDigest===revision.hashInput?.sourceDigest&&previewDigestOf(video)===revision.hashInput?.previewDigest&&revision.hash===revisionHashV2(revision.hashInput),'Workbench 审批后实际输入或媒体变化，必须重新审核');
  return true;
 }
 const manifest=revision.artifactManifest;
 const collector=revision.artifactAdapterId?ctx.artifacts[revision.artifactAdapterId]:null;
 assert(manifest&&Array.isArray(manifest.artifacts)&&manifest.artifacts.length>0,'批准后的版本缺少实际产物和依赖清单，必须重新审核');
 assert(collector&&typeof collector.verify==='function'&&typeof revision.cwd==='string','批准后的版本缺少产物核验能力，必须重新审核');
 assert(await collector.verify({...manifest,workDir:revision.cwd}),'批准后的产物文件核验失败，必须重新审核');
 const currentSource=sourceDigestOf(manifest);
 assert(currentSource===revision.sourceDigest&&revision.hashInput?.sourceDigest===currentSource,'批准后的源文件或素材发生变化，必须返修并重新审批');
 assert(revision.hash===revisionHashV2(revision.hashInput),'批准后的版本哈希不一致，必须重新审批');
 if(revision.reviewVerified!==undefined){
  assert(revision.reviewVerified===true&&!revision.previewStale,'批准后的作品未经过完整播放核验');
  const video=revision.quality?.currentReviewVideo,live=revision.livePreview;
  if(video?.verified){
   const media=await safeFile(revision.cwd,video.path);
   assert(video.jobId===revision.jobId&&await fileHash(media)===video.contentHash,'已审视频内容发生变化，必须重新审核');
   assert(previewDigestOf(video)===revision.hashInput?.previewDigest,'审核视频与审批哈希不一致');
  }else{
   assert(live?.snapshotJobId===revision.jobId&&previewMatchesManifest(live,manifest)&&await verifyPublishedPreview(revision.cwd,live),'已审播放器快照内容发生变化、与实际工程不匹配或缺失');
   assert(previewDigestOf(live)===revision.hashInput?.previewDigest,'审核播放器与审批哈希不一致');
  }
 }

 return true;
}
