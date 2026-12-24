import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm,access} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import {Store} from '../apps/server/src/database/store.ts';
import {Workflow} from '../apps/server/src/workflow/machine.ts';
import {IndexedArtifactAdapter} from '../apps/server/src/artifacts/collector.ts';
import {sha256File} from '../apps/server/src/material/qa.ts';
import {writeRecipeCheckReport} from './fixtures/recipe-report.mjs';

const plan=()=>({schemaVersion:2,understanding:{summary:'我的素材开场'},style:{direction:'亮色现代'},assets:{existing:[],needs:[]},scenes:[
 {id:'s1',purpose:'开场',narration:'第一句文案',visual:'大标题推入',durationSeconds:1},
 {id:'s2',purpose:'展开',narration:'第二句文案',visual:'图片放大',durationSeconds:1},
],skillSources:[]});
const script=()=>({source:'用户文字需求',format:'script',paragraphs:[
 {id:'p1',narration:'第一句文案',startSeconds:0,endSeconds:1,sceneId:'s1',visualIntent:'大标题推入'},
 {id:'p2',narration:'第二句文案',startSeconds:1,endSeconds:2,sceneId:'s2',visualIntent:'图片放大'},
]});
const storyboard=()=>({schemaVersion:1,fps:12,width:320,height:180,scenes:[
 {id:'s1',startFrame:0,durationFrames:12,narration:'第一句文案',design:'大标题推入',assets:[]},
 {id:'s2',startFrame:12,durationFrames:12,narration:'第二句文案',design:'图片放大',assets:[]},
]});
const html=(text='第一句文案')=>`<!doctype html><meta charset="utf-8"><style>html,body{margin:0;width:320px;height:180px;background:#111}#box{position:absolute;width:40px;height:40px;background:#3388ff}</style><div id="box"></div><div>${text}</div><script>window.ready=Promise.resolve(true);window.CUES=[];window.renderAt=t=>{document.querySelector('#box').style.left=(20+Math.round(t*12)*8)+'px'};window.renderAt(0)</script>`;
const nmt=()=>({entry:'s1.html',scenes:{s1:{entry:'s1.html'},s2:{entry:'s2.html'}},audioTracks:[]});

// 生成一个真实可解码的小 MP4（带音轨），供质检读取。
function writeTinyMp4(file,{audio=true,frequency=440}={}){
 mkdirSync(path.dirname(file),{recursive:true});
 const args=['-y','-v','error','-f','lavfi','-i','color=c=blue:s=320x180:r=12:d=2'];
 if(audio)args.push('-f','lavfi','-i',`sine=frequency=${frequency}:duration=2`,'-shortest');
 args.push('-c:v','libx264','-pix_fmt','yuv420p');
 if(audio)args.push('-c:a','aac');
 args.push(file);
 execFileSync('ffmpeg',args);
}
import {mkdirSync} from 'node:fs';

async function setup(t,{soundReview=false,onAudioReview,audio=true}={}){
 const dir=await mkdtemp(path.join(os.tmpdir(),'studio-material-prod-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const store=new Store(dir);t.after(()=>store.db.close());
 const calls=[];const renderCalls=[];
 const agent={id:'replacement',check:async()=>{},execute:async(task,{cwd,prompt})=>{
  calls.push({task,cwd,prompt});
  if(task.stage==='plan'){
   await writeFile(path.join(cwd,'creative-plan.json'),JSON.stringify(plan()));
   await writeFile(path.join(cwd,'creative-script.json'),JSON.stringify(script()));
   await writeFile(path.join(cwd,'draft-issues.json'),JSON.stringify({issues:[]}));
  }else if(task.stage==='production'){
   await writeFile(path.join(cwd,'storyboard.json'),JSON.stringify(storyboard()));
   await writeFile(path.join(cwd,'s1.html'),html('第一句文案'));await writeFile(path.join(cwd,'s2.html'),html('第二句文案'));
   await writeFile(path.join(cwd,'studio-artifacts.json'),JSON.stringify({engine:'nmt',storyboard:'storyboard.json',nmt:nmt()}));
   await writeRecipeCheckReport(cwd);
  }else if(task.stage==='audio-review'){
   if(onAudioReview)await onAudioReview({task,cwd,prompt,calls});
   else if(soundReview){
    // 模拟 earshot：针对实际混音文件写声音检查记录
    const mixPath=path.join(cwd,task.mixManifest.file);
    const sha=await sha256File(mixPath);
    await mkdir(path.join(cwd,'audio'),{recursive:true});
    await writeFile(path.join(cwd,'audio','sound-review.json'),JSON.stringify({tool:'earshot',reviewedFile:task.mixManifest.file,reviewedSha256:sha,overall:'passed',summary:'音画同步与混音检查通过',tools:['earshot']},null,2));
   }
  }
  return {workDir:cwd,summary:'完成'};
 }};
 const renderer={check:async()=>{},
  render:async(cwd,a,output,quality,options={})=>{
   renderCalls.push({quality,partial:options.partial,forceSingleSample:options.forceSingleSample,scenes:a.scenes.map(s=>s.id)});
   writeTinyMp4(output,{audio,frequency:440+renderCalls.length*40});
   return {captures:0,reusedScenes:a.scenes.map(s=>s.id),renderedScenes:[],warnings:[]};
  },
  renderScene:async()=>{},
 };
 const w=new Workflow({store,root:path.join(dir,'projects'),uploadsRoot:path.join(dir,'uploads'),agents:{replacement:agent},artifacts:{indexed:new IndexedArtifactAdapter()},renderer,defaults:{storyboard:{agent:'replacement',artifact:'indexed'}}});
 const p=w.create({aspect:'16:9',title:'素材创作',brief:'用我的图片做一支视频',preset:'chaipian-remake'});
 return {w,store,p,calls,renderCalls};
}
async function toPlanApproved(w,store,p){
 await mkdir(path.join(w.projectDirFor(w.store.get(p.id)),'audio'),{recursive:true});
 w.start(p.id);await w.tick();await w.tick();
 const x=store.get(p.id);assert.equal(x.status,'PLAN_REVIEW',x.error);
 w.approve(p.id,'plan',x.revisions.plan.hash,{confirmOpenNeeds:true,confirmRenderIssues:true});
 return store.get(p.id);
}
async function toDeliveryReview(w,store,p){
 await toPlanApproved(w,store,p);
 await w.tick();
 const x=store.get(p.id);
 assert.equal(x.status,'DELIVERY_REVIEW',x.error);
 return x;
}

test('素材创作成片：批准后调用制作 Agent，客观核验真实媒体后进入成片审核',async t=>{
 const {w,store,p,calls,renderCalls}=await setup(t);
 const approved=await toPlanApproved(w,store,p);
 const prodJob=store.next();
 assert.equal(prodJob.stage,'production');
 await w.tick();
 const x=store.get(p.id);
 assert.equal(x.status,'DELIVERY_REVIEW',x.error);
 assert.equal(calls.some(call=>call.task.stage==='production'),true,'production 应在批准后制作工程');
 const prodRender=renderCalls.at(-1);
 assert.equal(prodRender.quality,'preview');
 assert.equal(prodRender.partial,false);
 assert.equal(prodRender.forceSingleSample,true);
 const revision=x.revisions.production;
 assert.equal(revision.reviewVerified,true);
 assert.equal(revision.quality.currentReviewVideo.verified,true);
 assert.equal(revision.quality.currentReviewVideo.jobId,revision.jobId);
 assert.equal(revision.draft.qa,null,'不默认执行额外主观质检');
 assert.equal(x.checkpoints.delivery.status,'pending');
 assert.ok(approved.approvals.some(entry=>entry.stage==='plan'));
 await assert.rejects(access(path.join(w.projectDirFor(x),'audio','mix-manifest.json')),{code:'ENOENT'});
 await assert.rejects(access(path.join(w.projectDirFor(x),'qa-report.json')),{code:'ENOENT'});
});

test('素材创作成片：没有 earshot 记录时声音检查标未检查并提示可在成片审核页触发音频校准',async t=>{
 const {w,store,p}=await setup(t,{soundReview:false});
 await toPlanApproved(w,store,p);
 await w.tick();
 const x=store.get(p.id);
 assert.equal(x.status,'DELIVERY_REVIEW',x.error);
 const {runMaterialQa}=await import('../apps/server/src/material/qa.ts');
 const qa=await runMaterialQa({cwd:w.projectDirFor(x),artifact:x.revisions.production.artifact,previewFile:path.join(w.projectDirFor(x),x.revisions.production.quality.currentReviewVideo.path)});
 const sfxReview=qa.items.find(item=>item.id==='sfx-review');
 assert.equal(sfxReview.status,'not_checked');
 assert.match(sfxReview.detail,/未执行|没有/);
 assert.match(sfxReview.detail,/音频校准/);
 // 未提供配音：音画同步未检查，字幕检查仍按页面文字核对
 const av=qa.items.find(item=>item.id==='av-sync');
 assert.equal(av.status,'not_checked');
 assert.equal(qa.items.find(item=>item.id==='subtitles').status,'passed');
});

test('素材创作成片：声音检查记录的实际混音哈希不符时标警告（音频检查后变化需重查）',async t=>{
 const {w,store,p}=await setup(t,{soundReview:true});
 await toDeliveryReview(w,store,p);
 w.startAudioReview(p.id);await w.tick();
 const x=store.get(p.id);assert.equal(x.status,'DELIVERY_REVIEW',x.error);
 const dir=w.projectDirFor(x);
 // 写入声音检查记录，对象为当前实际混音
 const mix=JSON.parse(await readFile(path.join(dir,'audio','mix-manifest.json'),'utf8'));
 const reviewFile=path.join(dir,'audio','sound-review.json');
 await writeFile(reviewFile,JSON.stringify({tool:'earshot',reviewedFile:mix.file,reviewedSha256:mix.sha256,overall:'passed',summary:'通过',tools:['earshot']}));
 const {runMaterialQa}=await import('../apps/server/src/material/qa.ts');
 let qa=await runMaterialQa({cwd:dir,artifact:x.revisions.production.artifact,previewFile:path.join(dir,'previews',x.revisions.production.jobId+'.mp4')});
 assert.equal(qa.items.find(entry=>entry.id==='sfx-review').status,'passed');
 // 篡改声音检查记录的哈希，模拟检查对象不是当前混音
 const review=JSON.parse(await readFile(reviewFile,'utf8'));
 review.reviewedSha256='0'.repeat(64);
 await writeFile(reviewFile,JSON.stringify(review));
 qa=await runMaterialQa({cwd:dir,artifact:x.revisions.production.artifact,previewFile:path.join(dir,'previews',x.revisions.production.jobId+'.mp4')});
 const item=qa.items.find(entry=>entry.id==='sfx-review');
 assert.equal(item.status,'warning');
 assert.match(item.detail,/哈希不一致|实际混音/);
});

test('素材创作音频校准：用户触发后针对实际混音检查，生成新成片版本并失效成片审批',async t=>{
 const {w,store,p,calls,renderCalls}=await setup(t,{soundReview:true});
 const x=await toDeliveryReview(w,store,p);
 const dir=w.projectDirFor(x);
 const oldRevision=x.revisions.production;
 const rendersBefore=renderCalls.length;
 const job=w.startAudioReview(p.id);
 assert.equal(job.stage,'audio-review');
 await w.tick();
 const after=store.get(p.id);
 assert.equal(after.status,'DELIVERY_REVIEW',after.error);
 const audioCalls=calls.filter(call=>call.task.stage==='audio-review');
 assert.equal(audioCalls.length,1);
 assert.equal(audioCalls[0].task.mixManifest.file,'audio/mix.wav');
 assert.ok(audioCalls[0].task.mixManifest.sha256);
 assert.match(audioCalls[0].prompt,/音频校准/);
 assert.equal(renderCalls.length,rendersBefore,'没有改动时不应重新渲染');
 assert.equal(after.revisions.production.jobId,job.id);
 assert.equal(after.revisions.production.hash!==oldRevision.hash,true);
 assert.ok(after.revisionHistory.some(entry=>entry.stage==='production'&&entry.revision.jobId===oldRevision.jobId));
 assert.equal(after.checkpoints.delivery.status,'pending');
 assert.equal(after.approvals.some(entry=>entry.stage==='production'),false);
 assert.ok(after.revisions.production.draft.qa.items.find(item=>item.id==='sfx-review').status==='passed');
 await readFile(path.join(dir,'previews',job.id+'.mp4'));
});

test('素材创作音频校准：Agent 改动画面后平台重新合成并再复核一轮新混音',async t=>{
 let round=0;
 const shas=[];
 const {w,store,p,calls,renderCalls}=await setup(t,{onAudioReview:async({task,cwd})=>{
  round++;
  shas.push(task.mixManifest.sha256);
  if(round===1){
   // 第一轮改动镜头入口，触发重新合成与混音
   await writeFile(path.join(cwd,'s1.html'),html()+'<!-- tuned -->');
   await writeRecipeCheckReport(cwd);
  }
  await mkdir(path.join(cwd,'audio'),{recursive:true});
  await writeFile(path.join(cwd,'audio','sound-review.json'),JSON.stringify({tool:'earshot',reviewedFile:task.mixManifest.file,reviewedSha256:task.mixManifest.sha256,overall:'passed',summary:'通过',tools:['earshot']},null,2));
 }});
 const x=await toDeliveryReview(w,store,p);
 const rendersBefore=renderCalls.length;
 w.startAudioReview(p.id);
 await w.tick();
 const after=store.get(p.id);
 assert.equal(after.status,'DELIVERY_REVIEW',after.error);
 const audioCalls=calls.filter(call=>call.task.stage==='audio-review');
 assert.equal(audioCalls.length,2,'改动后应自动再复核一轮新混音');
 assert.equal(renderCalls.length,rendersBefore+1);
 assert.notEqual(shas[0],shas[1],'第二轮拿到的是新合成的实际混音');
 const sfx=after.revisions.production.draft.qa.items.find(item=>item.id==='sfx-review');
 assert.equal(sfx.status,'passed');
 const finalMix=JSON.parse(await readFile(path.join(w.projectDirFor(after),'audio','mix-manifest.json'),'utf8'));
 assert.equal(sfx.evidence.includes(finalMix.sha256.slice(0,12)),true);
});

test('素材创作音频校准：没有成片或已有任务时报错拒绝',async t=>{
 const {w,store,p}=await setup(t);
 if(true){
  // 未开始项目没有成片
  assert.throws(()=>w.startAudioReview(p.id),/还没有成片/);
 }
 w.start(p.id);await w.tick();await w.tick();
 let x=store.get(p.id);assert.equal(x.status,'PLAN_REVIEW',x.error);
 assert.throws(()=>w.startAudioReview(p.id),/还没有成片/);
 w.approve(p.id,'plan',x.revisions.plan.hash,{confirmOpenNeeds:true,confirmRenderIssues:true});
 // production 已在队列中
 assert.throws(()=>w.startAudioReview(p.id),/已有任务正在执行/);
 await w.tick();
 x=store.get(p.id);assert.equal(x.status,'DELIVERY_REVIEW',x.error);
});

test('素材创作音频校准：成片没有音轨时失败并恢复成片待审，不破坏原成片版本',async t=>{
 const {w,store,p,calls}=await setup(t,{audio:false});
 const x=await toDeliveryReview(w,store,p);
 const oldRevision=x.revisions.production;
 const job=w.startAudioReview(p.id);
 await w.tick();
 const after=store.get(p.id);
 assert.equal(after.status,'DELIVERY_REVIEW');
 assert.match(after.error,/没有.*音轨|音轨/);
 assert.equal(calls.some(call=>call.task.stage==='audio-review'),false,'无音轨时不应调用 Agent');
 assert.equal(after.revisions.production.jobId,oldRevision.jobId);
 const saved=store.jobs(p.id).find((entry)=>entry.id===job.id);
 assert.equal(saved.status,'failed');
});
