import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import os from 'node:os';import path from 'node:path';
import {Store} from '../apps/server/src/database/store.ts';
import {Workflow} from '../apps/server/src/workflow/machine.ts';
import {IndexedArtifactAdapter} from '../apps/server/src/artifacts/collector.ts';
import {explicitPlanApproval} from '../apps/server/src/workflow/recipe-runtime.ts';
const plan={schemaVersion:2,understanding:{summary:'开场'},style:{direction:'亮'},assets:{existing:[],needs:[]},scenes:[{id:'s1',purpose:'开场',narration:'你好',visual:'标题',durationSeconds:1}],skillSources:[]};
async function setup(t,execute){
 const root=await mkdtemp(path.join(os.tmpdir(),'recipe-plangate-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const store=new Store(root);t.after(()=>store.db.close());
 const w=new Workflow({store,root,uploadsRoot:path.join(root,'uploads'),agents:{replacement:{id:'replacement',check:async()=>{},execute}},artifacts:{indexed:new IndexedArtifactAdapter()},renderer:{check:async()=>{},render:async()=>{}}});
 const p=w.create({title:'演示',brief:'开场',preset:'chaipian-remake',config:{creation:{agent:'replacement',artifact:'indexed'}}});
 return {w,store,p};
}

test('只回复摘要不算方案：补轮一次后交出方案则成功',async t=>{
 const calls=[];
 const {w,store,p}=await setup(t,async(task,{cwd,prompt})=>{
  calls.push(prompt);
  if(calls.length===1)return {workDir:cwd,summary:'我想做一个开场'};
  assert.match(prompt,/creative-plan\.json/);
  await writeFile(path.join(cwd,'creative-plan.json'),JSON.stringify(plan));
  return {workDir:cwd,summary:'方案已写'};
 });
 w.start(p.id);await w.tick();await w.tick();
 const x=store.get(p.id);assert.equal(x.status,'PLAN_REVIEW',x.error);
 assert.equal(calls.length,2);
 assert.equal(store.jobs(p.id).find(j=>j.stage==='plan').recipe.steps.find(s=>s.id==='plan').state,'done');
});

test('两次都没有有效方案文件则按本轮说明生成方案，不把用户卡死',async t=>{
 const calls=[];
 const {w,store,p}=await setup(t,async(task,{cwd})=>{calls.push(task.stage);await writeFile(path.join(cwd,'creative-plan.json'),'{"bad":true}');return {workDir:cwd,summary:'好了'}});
 w.start(p.id);await w.tick();await w.tick();
 const x=store.get(p.id);assert.equal(x.status,'PLAN_REVIEW',x.error);
 assert.equal(calls.length,2);
});

test('澄清提问暂停不触发补轮；显式批准请求算产出',async t=>{
 assert.equal(explicitPlanApproval({type:'question',interactionId:'q'}),false);
 assert.equal(explicitPlanApproval({type:'approval',approvalScope:'plan',artifactRefs:['creative-plan.json']}),true);
 assert.equal(explicitPlanApproval({type:'approval',approvalScope:'plan',artifactRefs:['./creative-script.json']}),true);
 const calls=[];
 const {w,store,p}=await setup(t,async(task,{cwd})=>{calls.push(task.stage);return {workDir:cwd,interaction:{type:'question',interactionId:'q1',question:'选哪个方向？'}}});
 w.start(p.id);await w.tick();await w.tick();
 assert.equal(store.get(p.id).status,'WAITING_INPUT');assert.equal(calls.length,1);
});

test('模型繁忙/暂时不可用：自动重试一次后继续，不把瞬时失败丢给用户',async t=>{
 process.env.MV_AGENT_BUSY_RETRY_MS='5';t.after(()=>{delete process.env.MV_AGENT_BUSY_RETRY_MS});
 let calls=0;
 const {w,store,p}=await setup(t,async(task,{cwd})=>{
  calls++;
  if(calls===1)throw new Error('model overloaded (503)');
  await writeFile(path.join(cwd,'creative-plan.json'),JSON.stringify(plan));
  return {workDir:cwd,summary:'重试后完成'};
 });
 w.start(p.id);await w.tick();await w.tick();
 const x=store.get(p.id);assert.equal(x.status,'PLAN_REVIEW',x.error);assert.equal(calls,2);
});
