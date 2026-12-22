import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm,readFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {writePreviewVideo} from './fixtures/real-preview.mjs';
import {fileHash} from '../apps/server/src/artifacts/collector.ts';
import {runPreviewRefreshStage} from '../apps/server/src/workflow/stage-handlers.ts';

test('各创作组合刷新预览都按统一预览质量并生成新的真实核验版本',async t=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'mat-quality-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const calls=[];
 const run=async(project)=>{
  const projectDir=path.join(root,project.id);await mkdir(path.join(projectDir,'.studio'),{recursive:true});
  const source=path.join(projectDir,'s1.html');await writeFile(source,'<html><body>scene</body></html>');
  const artifact={fps:12,width:320,height:180,renderEngine:'nmt',scenes:[{id:'s1',startFrame:0,durationFrames:12}],nmt:{entry:'s1.html'}};
  const manifest={adapterId:'indexed',artifacts:[{path:'s1.html',type:'source',sha256:await fileHash(source)}],engine:'nmt'};
  const revision={artifact,artifactManifest:manifest,artifactAdapterId:'indexed',jobId:'job-1',hash:'h'};
  project.revisions={production:revision};project.checkpoints={delivery:{status:'approved'}};
  const oldFile=path.join(projectDir,'previews','job-1.mp4');await writePreviewVideo(projectDir,artifact,oldFile);
  const old=await fileHash(oldFile);
  const ctx={artifacts:{indexed:{verify:async m=>m.artifacts[0].sha256===await fileHash(source)}},renderer:{render:async(cwd,a,output,quality,options)=>{calls.push({quality,forceSingleSample:options?.forceSingleSample});await writePreviewVideo(cwd,a,output,quality)}},abort:{signal:new AbortController().signal},syncWorkspace:async()=>{},store:{save:()=>{},job:()=>{}},invalidate:(p,stage)=>{assert.equal(stage,'production');p.checkpoints.delivery.status='pending'},openCheckpoint:(p,stage)=>{assert.equal(stage,'delivery');p.checkpoints.delivery.status='pending'}};
  const job={id:'job-refresh',stage:'preview-refresh',status:'running'};
  await runPreviewRefreshStage(ctx,project,job,projectDir,projectDir,path.join(projectDir,'.studio'),()=>{});
  const next=project.revisions.production;
  assert.equal(next.reviewVerified,true);
  assert.equal(next.quality.currentReviewVideo.verified,true);
  assert.equal(next.quality.currentReviewVideo.jobId,job.id);
  assert.equal(next.jobId,job.id);
  assert.notEqual(next.hash,revision.hash);
  assert.equal(project.checkpoints.delivery.status,'pending');
  assert.equal(project.revisionHistory[0].revision,revision);
  assert.equal(await fileHash(oldFile),old);
  assert.equal((await readFile(path.join(projectDir,next.quality.currentReviewVideo.path))).subarray(4,8).toString(),'ftyp');
 };
 for(const preset of ['chaipian-remake','talkcraft-complete']){
  await run({id:preset,preset});
  assert.deepEqual(calls.pop(),{quality:'preview',forceSingleSample:undefined});
 }
});
