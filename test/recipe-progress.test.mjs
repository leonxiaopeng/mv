import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm,mkdir} from 'node:fs/promises';
import os from 'node:os';import path from 'node:path';
import {Store} from '../apps/server/src/database/store.ts';
import {Workflow} from '../apps/server/src/workflow/machine.ts';
import {IndexedArtifactAdapter} from '../apps/server/src/artifacts/collector.ts';
const plan={schemaVersion:2,understanding:{summary:'开场'},style:{direction:'亮'},assets:{existing:[],needs:[]},scenes:[{id:'s1',purpose:'开场',narration:'你好',visual:'标题',durationSeconds:1}],skillSources:[]};
async function setup(t,execute){
 const root=await mkdtemp(path.join(os.tmpdir(),'recipe-prog-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const store=new Store(root);t.after(()=>store.db.close());
 const agent={id:'replacement',check:async()=>{},execute};
 const renderer={check:async()=>{},render:async()=>{}};
 const w=new Workflow({store,root,uploadsRoot:path.join(root,'uploads'),agents:{replacement:agent},artifacts:{indexed:new IndexedArtifactAdapter()},renderer});
 const p=w.create({title:'演示',brief:'开场',preset:'custom',config:{creation:{agent:'replacement',artifact:'indexed'}}});
 return {w,store,p};
}
const ctxWrite=async(cwd,obj)=>{await mkdir(path.join(cwd,'skills_producer/context'),{recursive:true});await writeFile(path.join(cwd,'skills_producer/context/progress.json'),JSON.stringify(obj))};

test('plan job：软步骤来自 progress.json，缺证据标 skipped，plan 完成',async t=>{
 const {w,store,p}=await setup(t,async(task,{cwd})=>{
  await ctxWrite(cwd,{jobId:task.id,step:'read-input',detail:'看素材',at:new Date().toISOString()});
  await new Promise(r=>setTimeout(r,500));
  await writeFile(path.join(cwd,'creative-plan.json'),JSON.stringify(plan));
  return {workDir:cwd,summary:'完成'};
 });
 w.start(p.id);await w.tick();await w.tick();
 const x=store.get(p.id);assert.equal(x.status,'PLAN_REVIEW',x.error);
 const job=store.jobs(p.id).find(j=>j.stage==='plan');
 assert.deepEqual(job.recipe.steps.map(s=>`${s.id}:${s.state}`),['read-style:skipped','read-input:done','plan:done']);
});

test('旧 progress.json（jobId 不匹配）被忽略',async t=>{
 const {w,store,p}=await setup(t,async(task,{cwd})=>{
  await ctxWrite(cwd,{jobId:'old-job',step:'code',detail:'旧',at:new Date().toISOString()});
  await writeFile(path.join(cwd,'creative-plan.json'),JSON.stringify(plan));
  return {workDir:cwd};
 });
 w.start(p.id);await w.tick();await w.tick();
 const job=store.jobs(p.id).find(j=>j.stage==='plan');
 assert.equal(job.recipe.steps.find(s=>s.id==='code'),undefined);
 assert.equal(job.recipe.steps.find(s=>s.id==='read-input').state,'skipped');
});

test('交互暂停不把 job 记为失败；失败时 running 节点标 failed',async t=>{
 const {w,store,p}=await setup(t,async(task,{cwd})=>{
  if(task.stage==='plan')return {workDir:cwd,interaction:{type:'question',interactionId:'q1',question:'选哪个方向？'}};
  return {workDir:cwd};
 });
 w.start(p.id);await w.tick();await w.tick();
 let x=store.get(p.id);assert.equal(x.status,'WAITING_INPUT');
 let job=store.jobs(p.id).find(j=>j.stage==='plan');
 assert.equal(job.recipe.steps.find(s=>s.id==='plan').state,'waiting');
 assert.equal(job.status,'waiting');
 const {w:w2,store:s2,p:p2}=await setup(t,async(task,{cwd})=>{await ctxWrite(cwd,{jobId:task.id,step:'plan',detail:'写方案',at:new Date().toISOString()});await new Promise(r=>setTimeout(r,500));throw new Error('模型故障')});
 w2.start(p2.id);await w2.tick();await w2.tick();
 const j2=s2.jobs(p2.id).find(j=>j.stage==='plan');
 assert.equal(j2.status,'failed');
 assert.equal(j2.recipe.steps.find(s=>s.id==='plan').state,'failed');
 assert.match(j2.recipe.steps.find(s=>s.id==='plan').detail||'',/模型故障/);
});

test('非 recipe 项目 job 没有 recipe 字段',async t=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'recipe-prog-legacy-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const store=new Store(root);t.after(()=>store.db.close());
 const agent={id:'replacement',check:async()=>{},execute:async(task,{cwd})=>{await writeFile(path.join(cwd,'creative-plan.json'),JSON.stringify(plan));return {workDir:cwd}}};
 const w=new Workflow({store,root,uploadsRoot:path.join(root,'uploads'),agents:{replacement:agent},artifacts:{indexed:new IndexedArtifactAdapter()},renderer:{check:async()=>{},render:async()=>{}}});
 const p=w.create({title:'旧',brief:'开场',config:{plan:{agent:'replacement',artifact:'indexed'},production:{agent:'replacement',artifact:'indexed'}}});
 w.start(p.id);await w.tick();await w.tick();
 assert.equal(store.jobs(p.id).find(j=>j.stage==='plan').recipe,undefined);
});
