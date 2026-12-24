import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {Store} from '../apps/server/src/database/store.ts';
import {Workflow} from '../apps/server/src/workflow/machine.ts';
import {IndexedArtifactAdapter} from '../apps/server/src/artifacts/collector.ts';
import {flowFor,flowForNewProject} from '../apps/server/src/workflow/flow.ts';
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a6XcAAAAASUVORK5CYII=','base64');
const config={creation:{agent:'agent',artifact:'indexed',skillIds:[]}};
test('自由创作已并入素材创作：新项目统一 plan→production，历史 flow 不迁移',()=>{
 assert.deepEqual(flowForNewProject({presetId:'custom',config}),['plan','production']);
 assert.deepEqual(flowFor({preset:'custom',config,flow:['plan','production']}),['plan','production']);
 assert.deepEqual(flowFor({preset:'custom',config,flow:['plan','keyframes','production']}),['plan','keyframes','production']);
 assert.deepEqual(flowForNewProject({presetId:'custom',config:{creation:{...config.creation,skillIds:['onetake']}}}),['plan','production']);
});
test('脚本获批后只生成真实关键帧，等待批准才进入制作，篡改图片不能批准',async t=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'conversation-flow-'));
 t.after(()=>rm(root,{recursive:true,force:true}));
 const store=new Store(root);t.after(()=>store.db.close());
 let calls=0;
 const w=new Workflow({root,store,agents:{agent:{id:'agent',check:async()=>{},execute:async(task,{cwd})=>{
  calls++;
  if(task.stage==='plan')await writeFile(path.join(cwd,'creative-script.json'),JSON.stringify({paragraphs:[{id:'p1',narration:'原稿',visualAction:'展开',rhythm:'停顿'}]}));
  if(task.stage==='keyframes'){
   await writeFile(path.join(cwd,'frame.png'),png);
   await writeFile(path.join(cwd,'keyframes.json'),JSON.stringify({frames:[{sceneId:'p1',path:'frame.png',label:'代表画面',source:'project'}]}));
  }
  return {workDir:cwd,summary:task.stage==='plan'?undefined:'本轮完成'};
 }}},skills:{},artifacts:{indexed:new IndexedArtifactAdapter()},renderer:{check:async()=>{},render:async()=>assert.fail('不应在讨论/关键帧阶段渲染视频')}});
 const p=w.create({title:'讨论',brief:'根据素材讨论脚本',preset:'custom',config,flow:['plan','keyframes','production']});
 w.start(p.id);await w.tick();
 let x=store.get(p.id);assert.equal(x.status,'PLAN_REVIEW',x.error);
 assert.equal(x.script.paragraphs[0].rhythm,'停顿');
 w.approve(p.id,'plan',x.revisions.plan.hash);await w.tick();
 x=store.get(p.id);assert.equal(x.status,'PRODUCTION',x.error);
 assert.equal(x.checkpoints.keyframes.status,'pending');
 assert.equal(x.revisions.keyframes.artifact.scenes[0].keyframes[0].path,'frame.png');
 assert.equal(store.next(),undefined);assert.equal(calls,2);
 const file=path.join(w.projectDirFor(x),'frame.png');
 await writeFile(file,'broken');
 assert.throws(()=>w.approve(p.id,'keyframes',x.revisions.keyframes.hash),/变化|关键帧/);
 await writeFile(file,png);
 w.approve(p.id,'keyframes',x.revisions.keyframes.hash);
 assert.equal(store.next().stage,'production');
});

test('导演脚本画面修改失效已确认脚本及关键帧，并保存原稿版本',async t=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'director-edit-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const store=new Store(root);t.after(()=>store.db.close());
 const w=new Workflow({root,store,agents:{agent:{id:'agent'}},skills:{},artifacts:{indexed:new IndexedArtifactAdapter()}});
 const p=w.create({title:'修改导演脚本',brief:'讨论',preset:'custom',config,flow:['plan','keyframes','production']});
 const current=store.get(p.id);
 current.script={paragraphs:[{id:'p1',narration:'原文',visualAction:'展开',rhythm:'慢'}]};
 current.scriptUpdatedAt=new Date().toISOString();
 current.revisions={plan:{hash:'plan',plan:{scenes:[]}},keyframes:{hash:'frames'}};
 current.checkpoints={plan:{status:'approved',approvedHash:'plan'},keyframes:{status:'approved',approvedHash:'frames'}};
 store.save(current);await mkdir(w.projectDirFor(current),{recursive:true});
 await w.editScript(p.id,{paragraphs:[{id:'p1',narration:'原文',visualAction:'合上',rhythm:'慢'}]});
 const edited=store.get(p.id);
 assert.equal(edited.status,'PLAN_REVIEW');
 assert.equal(edited.checkpoints.plan.status,'pending');
 assert.equal(edited.revisions.keyframes,undefined);
 assert.equal(edited.scriptHistory.at(-1).script.paragraphs[0].visualAction,'展开');
});

test('已批准关键帧在对话中替换会重新确认，历史图片保留原始字节',async t=>{
 const {readFile}=await import('node:fs/promises');
 const root=await mkdtemp(path.join(os.tmpdir(),'frame-version-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const store=new Store(root);t.after(()=>store.db.close());
 let replacement=false;
 const w=new Workflow({root,store,agents:{agent:{id:'agent',check:async()=>{},execute:async(task,{cwd})=>{
  if(task.stage==='plan')await writeFile(path.join(cwd,'creative-script.json'),JSON.stringify({paragraphs:[{id:'p1',narration:'口播'}]}));
  if(task.stage==='keyframes'){
   await writeFile(path.join(cwd,'frame.png'),png);
   await writeFile(path.join(cwd,'keyframes.json'),JSON.stringify({frames:[{path:'frame.png',sceneId:'p1'}]}));
  }
  if(task.stage==='conversation'&&replacement)await writeFile(path.join(cwd,'frame.png'),Buffer.concat([png,Buffer.from('new version')]));
  return {workDir:cwd,summary:'本轮修改完成'};
 }}},skills:{},artifacts:{indexed:new IndexedArtifactAdapter()},renderer:{check:async()=>{},render:async()=>{}}});
 const p=w.create({title:'画面版本',brief:'讨论',preset:'custom',config,flow:['plan','keyframes','production']});
 w.start(p.id);await w.tick();let x=store.get(p.id);
 w.approve(p.id,'plan',x.revisions.plan.hash);await w.tick();x=store.get(p.id);
 const previous=x.revisions.keyframes;
 assert.ok(previous.keyframeSnapshotRoot);
 w.approve(p.id,'keyframes',previous.hash);
 // Simulate completion of the queued production before the user returns to frames.
 const job=store.next();job.status='completed';store.job(job);
 x=store.get(p.id);x.revisions.production={jobId:'finished',hash:'finished',artifact:{scenes:[]}};x.checkpoints.delivery={status:'approved',approvedHash:'finished'};x.status='COMPLETED';store.save(x);
 replacement=true;w.postMessage(p.id,'修改这张关键帧');await w.tick();
 x=store.get(p.id);
 assert.equal(x.checkpoints.keyframes.status,'pending');
 assert.notEqual(x.revisions.keyframes.hash,previous.hash);
 assert.equal(x.checkpoints.delivery.status,'pending');
 assert.equal(x.revisions.production,undefined);
 assert.deepEqual(await readFile(path.join(previous.keyframeSnapshotRoot,'frame.png')),png);
 assert.ok(x.revisionHistory.some(entry=>entry.stage==='production'));
});

test('脚本和关键帧的原生确认合并到同一平台节点，避免重复询问',async t=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'frame-confirm-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const store=new Store(root);t.after(()=>store.db.close());
 const w=new Workflow({root,store,agents:{agent:{id:'agent',check:async()=>{},execute:async(task,{cwd})=>{
  if(task.stage==='plan')await writeFile(path.join(cwd,'creative-script.json'),JSON.stringify({paragraphs:[{narration:'讨论后的口播'}]}));
  else{await writeFile(path.join(cwd,'frame.png'),png);await writeFile(path.join(cwd,'keyframes.json'),JSON.stringify({frames:[{path:'frame.png'}]}));}
  return {workDir:cwd,interaction:{type:'approval',question:'请确认本轮结果',approvalScope:task.stage,artifactRefs:[task.stage==='plan'?'creative-script.json':'keyframes.json']}};
 }}},skills:{},artifacts:{indexed:new IndexedArtifactAdapter()},renderer:{}});
 const p=w.create({title:'统一确认',brief:'讨论',preset:'custom',config,flow:['plan','keyframes','production']});
 w.start(p.id);await w.tick();
 let current=store.get(p.id);
 assert.ok(current.checkpoints.plan.interactionId);
 w.approve(p.id,'plan',current.revisions.plan.hash);await w.tick();
 current=store.get(p.id);assert.ok(current.checkpoints.keyframes.interactionId);
 w.approve(p.id,'keyframes',current.revisions.keyframes.hash);
 assert.equal(store.interactions(p.id).filter(item=>item.status==='pending').length,0);
 assert.equal(store.next().stage,'production');
});

test('对话轮次只提问不产出作品时不失败：问题进入待回答并暂停',async t=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'conv-ask-'));
 t.after(()=>rm(root,{recursive:true,force:true}));
 const store=new Store(root);t.after(()=>store.db.close());
 let resumed=null;
 const w=new Workflow({root,store,agents:{agent:{id:'agent',check:async()=>{},execute:async(task,{cwd})=>{
  if(task.stage==='plan')await writeFile(path.join(cwd,'creative-script.json'),JSON.stringify({paragraphs:[{id:'p1',narration:'口播'}]}));
  if(task.stage==='conversation'){
   if(task.interactionAnswer){resumed=task.interactionAnswer;return {workDir:cwd,summary:'按选择继续'}}
   return {workDir:cwd,interaction:{type:'clarification',questions:[{id:'route',kind:'choice',question:'画面用哪种组合？',options:[{label:'纯 MG',value:'mg'},{label:'MG＋录屏',value:'mg+screen'}]}]},summary:'画面路线待你选定'};
  }
  return {workDir:cwd,summary:'本轮完成'};
 }}},skills:{},artifacts:{indexed:new IndexedArtifactAdapter()},renderer:{}});
 const p=w.create({title:'对话提问',brief:'根据素材',preset:'custom',config});
 w.start(p.id);await w.tick();
 let x=store.get(p.id);assert.equal(x.status,'PLAN_REVIEW',x.error);
 w.postMessage(p.id,'继续');await w.tick();
 x=store.get(p.id);
 assert.equal(x.status,'WAITING_INPUT',x.error);
 const pending=store.interactions(p.id).find(item=>item.status==='pending');
 assert.ok(pending,'对话里的提问应生成待回答交互');
 assert.match(pending.question,/画面用哪种组合/);
 assert.ok(store.messages(p.id).some(message=>message.role==='agent'&&/画面路线待你选定/.test(message.text)));
 w.answerInteraction(p.id,pending.interactionId,pending.version,{route:'mg'});
 await w.tick();
 x=store.get(p.id);
 assert.equal(x.status,'PLAN_REVIEW',x.error);
 assert.equal(resumed?.answer.route,'mg');
 assert.ok(store.messages(p.id).some(message=>message.role==='agent'&&/按选择继续/.test(message.text)));
});
