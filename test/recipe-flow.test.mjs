import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import os from 'node:os';import path from 'node:path';
import {Store} from '../apps/server/src/database/store.ts';
import {Workflow} from '../apps/server/src/workflow/machine.ts';
import {IndexedArtifactAdapter} from '../apps/server/src/artifacts/collector.ts';
import {writeRecipeCheckReport} from './fixtures/recipe-report.mjs';
import {writePreviewVideo} from './fixtures/real-preview.mjs';
const plan={schemaVersion:2,understanding:{summary:'素材开场'},style:{direction:'现代'},assets:{existing:[],needs:[]},scenes:[{id:'s1',purpose:'开场',narration:'你好',visual:'标题',durationSeconds:1}],skillSources:[]};
const sb={schemaVersion:1,fps:12,width:320,height:180,scenes:[{id:'s1',startFrame:0,durationFrames:12,narration:'',design:'标题',assets:[]}]};

test('素材创作 recipe 全流程：方案→制作自查→成片审核→导出',async t=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'recipe-flow-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const store=new Store(root);t.after(()=>store.db.close());
 const agent={id:'replacement',check:async()=>{},execute:async(task,{cwd})=>{
  if(task.stage==='plan'){await writeFile(path.join(cwd,'creative-plan.json'),JSON.stringify(plan))}
  else if(task.stage==='production'){
   await writeFile(path.join(cwd,'storyboard.json'),JSON.stringify(sb));
   await writeRecipeCheckReport(cwd);
  }
  return {workDir:cwd,summary:'完成'};
 }};
 const renderer={check:async()=>{},render:async(cwd,a,output,quality)=>{await writePreviewVideo(cwd,a,output,quality)}};
 const w=new Workflow({store,root,uploadsRoot:path.join(root,'uploads'),agents:{replacement:agent},artifacts:{indexed:new IndexedArtifactAdapter()},renderer});
 const p=w.create({title:'素材片',brief:'用素材做片',preset:'chaipian-remake',config:{creation:{agent:'replacement',artifact:'indexed'}}});
 await mkdir(path.join(w.projectDirFor(store.get(p.id)),'audio'),{recursive:true});
 w.start(p.id);await w.tick();await w.tick();
 let x=store.get(p.id);assert.equal(x.status,'PLAN_REVIEW',x.error);
 const planJob=store.jobs(p.id).find(j=>j.stage==='plan');
 assert.deepEqual(planJob.recipe.steps.map(s=>s.state),['skipped','skipped','done']);
 w.approve(p.id,'plan',x.revisions.plan.hash,{confirmOpenNeeds:true,confirmRenderIssues:true});
 await w.tick();
 x=store.get(p.id);assert.equal(x.status,'DELIVERY_REVIEW',x.error);
 const prodJob=store.jobs(p.id).find(j=>j.stage==='production');
 for(const id of ['code','self-check','render','review','deliver'])assert.equal(prodJob.recipe.steps.find(s=>s.id===id).state,'done',id);
 assert.equal(x.revisions.production.quality.checkReport.ok,true);
 w.approve(p.id,'production',x.revisions.production.hash);
 assert.equal(store.next()?.stage,'export');
 await w.tick();
 x=store.get(p.id);assert.equal(x.status,'COMPLETED',x.error);
});

test('自由创作 recipe 全流程：脚本方案→关键帧→制作自查与机检→成片审核',async t=>{
 const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a6XcAAAAASUVORK5CYII=','base64');
 const root=await mkdtemp(path.join(os.tmpdir(),'recipe-free-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const store=new Store(root);t.after(()=>store.db.close());
 const agent={id:'replacement',check:async()=>{},execute:async(task,{cwd})=>{
  if(task.stage==='plan')await writeFile(path.join(cwd,'creative-script.json'),JSON.stringify({paragraphs:[{id:'p1',narration:'开场白',visualAction:'标题展开',rhythm:'慢'}]}));
  else if(task.stage==='keyframes'){
   await writeFile(path.join(cwd,'frame.png'),png);
   await writeFile(path.join(cwd,'keyframes.json'),JSON.stringify({frames:[{sceneId:'p1',path:'frame.png',label:'代表画面',source:'project'}]}));
  }else if(task.stage==='production'){
   await writeFile(path.join(cwd,'storyboard.json'),JSON.stringify(sb));
   await writeRecipeCheckReport(cwd);
   await writeFile(path.join(cwd,'REPORT.md'),'- 开场白：已做到\n');
  }
  return {workDir:cwd,summary:'完成'};
 }};
 const renderer={check:async()=>{},render:async(cwd,a,output,quality)=>{await writePreviewVideo(cwd,a,output,quality)}};
 const w=new Workflow({store,root,uploadsRoot:path.join(root,'uploads'),agents:{replacement:agent},artifacts:{indexed:new IndexedArtifactAdapter()},renderer});
 const p=w.create({title:'自由片',brief:'做一个开场',preset:'custom',config:{creation:{agent:'replacement',artifact:'indexed'}}});
 w.start(p.id);await w.tick();
 let x=store.get(p.id);assert.equal(x.status,'PLAN_REVIEW',x.error);
 assert.ok(x.script?.paragraphs?.length);
 w.approve(p.id,'plan',x.revisions.plan.hash,{confirmOpenNeeds:true,confirmRenderIssues:true});await w.tick();
 x=store.get(p.id);assert.equal(x.checkpoints.keyframes.status,'pending',x.error);
 w.approve(p.id,'keyframes',x.revisions.keyframes.hash);await w.tick();
 x=store.get(p.id);assert.equal(x.status,'DELIVERY_REVIEW',x.error);
 assert.equal(x.revisions.production.quality.checkReport.ok,true);
 assert.equal(x.revisions.production.quality.mediaQa.ok,true);
 assert.equal(store.jobs(p.id).find(j=>j.stage==='production').recipe.steps.find(s=>s.id==='self-check').state,'done');
});

test('自由创作完成后对话改作品：同样走渲染机检并保存新版本',async t=>{
 const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a6XcAAAAASUVORK5CYII=','base64');
 const root=await mkdtemp(path.join(os.tmpdir(),'recipe-conv-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const store=new Store(root);t.after(()=>store.db.close());
 let design='标题';
 const agent={id:'replacement',check:async()=>{},execute:async(task,{cwd})=>{
  if(task.stage==='plan')await writeFile(path.join(cwd,'creative-script.json'),JSON.stringify({paragraphs:[{id:'p1',narration:'开场白',visualAction:'标题展开',rhythm:'慢'}]}));
  else if(task.stage==='keyframes'){
   await writeFile(path.join(cwd,'frame.png'),png);
   await writeFile(path.join(cwd,'keyframes.json'),JSON.stringify({frames:[{sceneId:'p1',path:'frame.png',label:'代表画面',source:'project'}]}));
  }else if(task.stage==='production'||task.stage==='conversation'){
   if(task.stage==='conversation')design='改过的标题';
   await writeFile(path.join(cwd,'storyboard.json'),JSON.stringify({...sb,scenes:[{...sb.scenes[0],design}]}));
   await writeRecipeCheckReport(cwd);
  }
  return {workDir:cwd,summary:'完成'};
 }};
 const renderer={check:async()=>{},render:async(cwd,a,output,quality)=>{await writePreviewVideo(cwd,a,output,quality)}};
 const w=new Workflow({store,root,uploadsRoot:path.join(root,'uploads'),agents:{replacement:agent},artifacts:{indexed:new IndexedArtifactAdapter()},renderer});
 const p=w.create({title:'对话片',brief:'开场',preset:'custom',config:{creation:{agent:'replacement',artifact:'indexed'}}});
 w.start(p.id);await w.tick();
 let x=store.get(p.id);w.approve(p.id,'plan',x.revisions.plan.hash,{confirmOpenNeeds:true,confirmRenderIssues:true});await w.tick();
 x=store.get(p.id);w.approve(p.id,'keyframes',x.revisions.keyframes.hash);await w.tick();
 x=store.get(p.id);assert.equal(x.status,'DELIVERY_REVIEW',x.error);
 w.postMessage(p.id,'把标题改一下');await w.tick();await w.tick();
 x=store.get(p.id);assert.equal(x.status,'DELIVERY_REVIEW',x.error);
 const conv=store.jobs(p.id).filter(j=>j.stage==='conversation').at(-1);
 assert.equal(conv.status,'completed',conv.error);
 assert.equal(x.revisions.production.quality.mediaQa.ok,true);
});
