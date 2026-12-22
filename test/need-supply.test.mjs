import {writePreviewVideo} from './fixtures/real-preview.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,writeFile,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {Store} from '../apps/server/src/database/store.ts';
import {Workflow} from '../apps/server/src/workflow/machine.ts';
import {IndexedArtifactAdapter} from '../apps/server/src/artifacts/collector.ts';
import {validateArtifact,validatePlan} from '../packages/shared/src/contracts.ts';

const planWithNeed=()=>({
 schemaVersion:2,understanding:{summary:'示例'},style:{direction:'示例'},
 assets:{existing:[],needs:[{id:'n1',kind:'document',description:'安装命令',purpose:'s01 演示',scenes:['s01'],status:'to_retrieve'}]},
 scenes:[{id:'s01',purpose:'演示',narration:'示例',visual:'终端',durationSeconds:2,assets:[],assetRefs:['n1']}],
 skillSources:['SKILL.md'],
});

async function setup(t){
 const root=await mkdtemp(path.join(os.tmpdir(),'need-supply-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const store=new Store(root);t.after(()=>store.db.close());
 const seen=[];
 const agent={id:'replacement',check:async()=>{},execute:async(task,{cwd,prompt})=>{
  seen.push({task,prompt,cwd});
  if(task.stage==='plan')await writeFile(path.join(cwd,'creative-plan.json'),JSON.stringify(planWithNeed()));
  else{await mkdir(path.join(cwd,'src'),{recursive:true});await writeFile(path.join(cwd,'src/index.tsx'),'animated');await writeFile(path.join(cwd,'artifact.json'),JSON.stringify({schemaVersion:1,fps:30,width:1080,height:1920,entry:'src/index.tsx',compositionId:'Video',scenes:[{id:'s01',startFrame:0,durationFrames:60,narration:'示例',design:'演示',assets:[],implementation:{engine:'remotion',componentId:'One'}}]}))}
  return {workDir:cwd};
 }};
 const skillRoot=path.join(root,'fixture-skill');await mkdir(skillRoot,{recursive:true});await writeFile(path.join(skillRoot,'SKILL.md'),'# fixture skill');
 const skill={id:'alternative',check:async()=>{},prepareTask:async()=>'',validateOutput:validateArtifact,validatePlan,readDirs:async()=>[skillRoot]};
 const renderer={check:async()=>{},render:async(cwd,a,output,quality)=>writePreviewVideo(cwd,a,output,quality)};
 const w=new Workflow({store,root,uploadsRoot:path.join(root,'uploads'),agents:{replacement:agent},skills:{alternative:skill},artifacts:{indexed:new IndexedArtifactAdapter()},renderer});
 const config=Object.fromEntries(['plan','keyframes','storyboard','production'].map(stage=>[stage,{agent:'replacement',skill:'alternative',artifact:'indexed'}]));
 const p=w.create({aspect:'9:16',title:'need-supply',brief:'need-supply',config});
 return {w,store,p,seen};
}

async function toPlanReview(w,p){w.start(p.id);await w.tick();await w.tick();}

function withPlan(store,id,extra={}){
 const project=store.get(id);
 project.status='PLAN_REVIEW';
 project.assetNeeds=planWithNeed().assets.needs;
 project.checkpoints={plan:{id:'plan',stage:'plan',title:'创作方案审核',status:'pending'}};
 project.revisions.plan={plan:planWithNeed(),hash:'plan-hash',cwd:'',jobId:'plan-fixture'};
 store.save({...project,...extra});
}

test('supplyNeed 把需求标为已补充、记录到项目并把方案需求同步为 supplied',async t=>{
 const {w,store,p}=await setup(t);
 withPlan(store,p.id);
 const result=w.supplyNeed(p.id,{needId:'n1',text:'npm install -g foo',urls:['https://github.com/example/foo'],note:'README'});
 const saved=store.get(p.id);
 const need=saved.assetNeeds.find((item)=>item.id==='n1');
 assert.equal(need.status,'supplied');
 assert.equal(need.supplied.text,'npm install -g foo');
 assert.deepEqual(need.supplied.urls,['https://github.com/example/foo']);
 assert.equal(saved.revisions.plan.plan.assets.needs.find((item)=>item.id==='n1').status,'supplied');
 assert.equal(result.replanned,true);
 assert.equal(saved.status,'PLANNING');
 assert.equal(saved.assetSupplies.length,1);
 assert.equal(saved.assetSupplies[0].needId,'n1');
 assert.equal(saved.assetSupplies[0].previousStatus,'to_retrieve');
});

const clearJobs=store=>store.db.exec("UPDATE jobs SET status='cancelled'");

test('重复提交覆盖原记录而不是追加',async t=>{
 const {w,store,p}=await setup(t);
 withPlan(store,p.id);
 w.supplyNeed(p.id,{needId:'n1',text:'第一版'});
 clearJobs(store);
 const running=store.get(p.id);
 running.status='PLAN_REVIEW';running.checkpoints.plan.status='pending';store.save(running);
 w.supplyNeed(p.id,{needId:'n1',text:'新文本'});
 const saved=store.get(p.id);
 assert.equal(saved.assetSupplies.length,1);
 assert.equal(saved.assetSupplies[0].text,'新文本');
});

test('提交空内容清空 supplied 并恢复原状态',async t=>{
 const {w,store,p}=await setup(t);
 withPlan(store,p.id);
 w.supplyNeed(p.id,{needId:'n1',text:'npm i'});
 clearJobs(store);
 const first=store.get(p.id);first.status='PLAN_REVIEW';first.checkpoints.plan.status='pending';store.save(first);
 const result=w.supplyNeed(p.id,{needId:'n1',text:'',urls:[]});
 const saved=store.get(p.id);
 const need=saved.assetNeeds.find((item)=>item.id==='n1');
 assert.equal(need.status,'to_retrieve');
 assert.equal(need.supplied,undefined);
 assert.equal(saved.assetSupplies.length,0);
 assert.equal(result.replanned,true);
});

test('非法链接与不存在的需求被拒绝',async t=>{
 const {w,store,p}=await setup(t);
 withPlan(store,p.id);
 assert.throws(()=>w.supplyNeed(p.id,{needId:'n1',urls:['ftp://x']}),/补充链接/);
 assert.throws(()=>w.supplyNeed(p.id,{needId:'missing',text:'x'}),/素材需求不存在/);
});

test('无方案时更新项目需求并保存，不触发重新规划',async t=>{
 const {w,store,p}=await setup(t);
 const project=store.get(p.id);
 project.assetNeeds=[{id:'n1',kind:'document',description:'安装命令',purpose:'s01 演示',scenes:['s01'],status:'to_retrieve'}];
 store.save(project);
 const result=w.supplyNeed(p.id,{needId:'n1',text:'npm i -g foo'});
 assert.equal(result.replanned,false);
 assert.equal(store.get(p.id).assetNeeds.find((item)=>item.id==='n1').status,'supplied');
});

test('重新规划后的任务提示与工作目录包含用户补充的内容',async t=>{
 const {w,store,p,seen}=await setup(t);
 withPlan(store,p.id);
 w.supplyNeed(p.id,{needId:'n1',text:'npm install -g foo',urls:['https://github.com/example/foo']});
 await w.tick();
 const planTask=seen.at(-1);
 assert.equal(planTask.task.stage,'plan');
 assert.match(planTask.prompt,/事实来源纪律/);
 assert.match(planTask.prompt,/content-facts\.json/);
 const facts=JSON.parse(await readFile(path.join(planTask.cwd,'skills_producer/context/content-facts.json'),'utf8'));
 assert.equal(facts[0].text,'npm install -g foo');
 assert.deepEqual(facts[0].urls,['https://github.com/example/foo']);
});

test('批量补充多条需求只触发一次重新规划，并保留各自内容',async t=>{
 const {w,store,p}=await setup(t);
 const project=store.get(p.id);
 const base=planWithNeed();
 base.assets.needs.push({id:'n2',kind:'image',description:'产品截图',purpose:'s01 演示',scenes:['s01'],status:'to_generate'});
 project.revisions.plan={plan:base,hash:'plan-hash',cwd:'',jobId:'plan-fixture'};
 project.assetNeeds=base.assets.needs;
 project.status='PLAN_REVIEW';
 project.checkpoints={plan:{id:'plan',stage:'plan',title:'创作方案审核',status:'pending'}};
 store.save(project);
 const result=w.supplyNeed(p.id,{items:[{needId:'n1',text:'npm i -g foo'},{needId:'n2',urls:['https://example.com/shot.png'],note:'官网'}]});
 const saved=store.get(p.id);
 assert.equal(result.replanned,true);
 assert.equal(saved.assetSupplies.length,2);
 assert.equal(saved.assetNeeds.find(need=>need.id==='n1').status,'supplied');
 assert.equal(saved.assetNeeds.find(need=>need.id==='n2').status,'supplied');
 assert.equal(saved.assetNeeds.find(need=>need.id==='n2').supplied.note,'官网');
 assert.equal(store.jobs(p.id).filter(job=>job.stage==='plan'&&job.status==='queued').length,1);
 assert.match(saved.feedback.at(-1).text,/n1.*n2/);
});
