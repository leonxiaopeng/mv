import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm} from 'node:fs/promises';
import {mkdirSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import {writeRecipeCheckReport} from './fixtures/recipe-report.mjs';
import {Store} from '../apps/server/src/database/store.ts';
import {Workflow} from '../apps/server/src/workflow/machine.ts';
import {IndexedArtifactAdapter} from '../apps/server/src/artifacts/collector.ts';

const plan=()=>({schemaVersion:2,understanding:{summary:'两镜素材'},style:{direction:'简洁'},assets:{existing:[],needs:[]},scenes:[
 {id:'s1',purpose:'开场',narration:'第一句',visual:'标题',durationSeconds:1},
 {id:'s2',purpose:'收束',narration:'第二句',visual:'图片',durationSeconds:1},
],skillSources:[]});
const storyboard=()=>({schemaVersion:1,fps:12,width:320,height:180,scenes:[
 {id:'s1',startFrame:0,durationFrames:12,narration:'第一句',design:'标题',assets:[]},
 {id:'s2',startFrame:12,durationFrames:12,narration:'第二句',design:'图片',assets:[]},
]});
const html=(mark='A')=>`<!doctype html><meta charset="utf-8"><style>html,body{margin:0;width:320px;height:180px;background:#111}#box{position:absolute;width:40px;height:40px;background:#3388ff}</style><div id="box">${mark}</div><div>第一句</div><div>第二句</div><script>window.ready=Promise.resolve(true);window.CUES=[];window.renderAt=t=>{document.querySelector('#box').style.left=(20+Math.round(t*12)*8)+'px'};window.renderAt(0)</script>`;
const nmt=()=>({entry:'s1.html',scenes:{s1:{entry:'s1.html'},s2:{entry:'s2.html'}},audioTracks:[]});
function tinyMp4(file){mkdirSync(path.dirname(file),{recursive:true});execFileSync('ffmpeg',['-y','-v','error','-f','lavfi','-i','color=c=blue:s=320x180:r=12:d=2','-f','lavfi','-i','sine=frequency=440:duration=2','-shortest','-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac',file])}

test('素材创作成片审核：审片意见走单镜 review-repair，保留方案批准与单镜预览渲染，不退回方案审核',async t=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),'studio-material-review-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const store=new Store(dir);t.after(()=>store.db.close());
 const calls=[];const sceneRenders=[];const renderCalls=[];
 const agent={id:'replacement',check:async()=>{},execute:async(task,{cwd,onLog})=>{
  calls.push({task});
  if(task.stage==='plan'){
   await writeFile(path.join(cwd,'creative-plan.json'),JSON.stringify(plan()));
   await writeFile(path.join(cwd,'creative-script.json'),JSON.stringify({source:'用户',format:'script',paragraphs:[{id:'p1',narration:'第一句',sceneId:'s1'},{id:'p2',narration:'第二句',sceneId:'s2'}]}));
   await writeFile(path.join(cwd,'storyboard.json'),JSON.stringify(storyboard()));
   await writeFile(path.join(cwd,'s1.html'),html('A'));await writeFile(path.join(cwd,'s2.html'),html('B'));
   await writeFile(path.join(cwd,'studio-artifacts.json'),JSON.stringify({engine:'nmt',storyboard:'storyboard.json',nmt:nmt()}));
   await writeFile(path.join(cwd,'draft-issues.json'),JSON.stringify({issues:[]}));
   await writeRecipeCheckReport(cwd);
  }else if(task.stage==='production'){
   await writeRecipeCheckReport(cwd);
  }else if(task.stage==='review-repair'){
   // 修复只改 s2 页面，并留下备份供版本记录
   const file=path.join(cwd,'s2.html');
   await writeFile(file+'.bak-'+task.note.id,await readFile(file));
   await writeFile(file,html('B2'));
   await writeRecipeCheckReport(cwd);
   onLog?.('[review] 已修改镜头 s2\n');
  }
  return {workDir:cwd,summary:'done'};
 }};
 const renderer={check:async()=>{},
  render:async(cwd,a,output,quality,options={})=>{renderCalls.push({quality,forceSingleSample:options.forceSingleSample});tinyMp4(output);return {captures:0,reusedScenes:a.scenes.map(s=>s.id),renderedScenes:[],warnings:[]}},
  renderScene:async(cwd,a,output,options={})=>{sceneRenders.push({sceneId:options.sceneId,quality:options.quality,forceSingleSample:options.forceSingleSample});tinyMp4(output);return {captures:0,reusedScenes:[],renderedScenes:[options.sceneId],warnings:[]}},
 };
 const w=new Workflow({store,root:path.join(dir,'projects'),uploadsRoot:path.join(dir,'uploads'),agents:{replacement:agent,codex:agent},artifacts:{indexed:new IndexedArtifactAdapter()},renderer,defaults:{storyboard:{agent:'replacement',artifact:'indexed',reviewAgent:'replacement'}}});
 const p=w.create({aspect:'16:9',title:'素材创作',brief:'素材视频',preset:'chaipian-remake'});
 // 到方案审核并批准
 w.start(p.id);await w.tick();await w.tick();
 let x=store.get(p.id);assert.equal(x.status,'PLAN_REVIEW',x.error);
 w.approve(p.id,'plan',x.revisions.plan.hash,{confirmOpenNeeds:true,confirmRenderIssues:true});
 await w.tick();
 x=store.get(p.id);
 assert.equal(x.status,'DELIVERY_REVIEW',x.error);
 assert.equal(x.checkpoints.plan.status,'approved');
 assert.ok(x.approvals.some(entry=>entry.stage==='plan'));
 // 成片审片意见派发给执行器：进入 review-repair
 const note=await w.createReviewNote(p.id,{stage:'production',sceneId:'s2',text:'第二镜换个标题',timeSeconds:1.2,assignee:'replacement'});
 const dispatched=w.dispatchReviewNote(p.id,note.id,'replacement');
 assert.equal(dispatched.id,note.id);
 const job=store.next();
 assert.equal(job.stage,'review-repair');
 await w.tick();
 x=store.get(p.id);
 assert.equal(x.status,'DELIVERY_REVIEW',x.error);
 // 方案批准保留，成片审批失效等待重新确认
 assert.equal(x.checkpoints.plan.status,'approved');
 assert.equal(x.checkpoints.delivery.status,'pending');
 const repairCall=calls.find(call=>call.task.stage==='review-repair');
 assert.ok(repairCall);
 assert.match(repairCall.task.note.text.includes('第二镜换个标题')?'第二镜换个标题':'',/第二镜/);
 const lastSceneRender=sceneRenders.at(-1);
 assert.equal(lastSceneRender.sceneId,'s2');
 assert.equal(lastSceneRender.quality,'preview');
 assert.equal(renderCalls.at(0).quality,'preview');
 assert.equal(renderCalls.at(0).forceSingleSample,true);
 // 脚本段落级审片（未走 review-repair）
 assert.equal(x.revisions.production.reviewVerified,false,'只有单镜修订时不能将旧完整预览当作新版本核验');
});
