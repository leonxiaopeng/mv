import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import os from 'node:os';import path from 'node:path';
import {Store} from '../apps/server/src/database/store.ts';
import {Workflow} from '../apps/server/src/workflow/machine.ts';
import {IndexedArtifactAdapter} from '../apps/server/src/artifacts/collector.ts';
import {enforceRecipeSelfCheck,needsRecipeSelfCheck,readStudioCheckInput} from '../apps/server/src/workflow/recipe-runtime.ts';
import {studioSourceDigest} from '../packages/shared/src/studio-check.ts';
import {RECIPE_ID} from '../apps/server/src/workflow/recipe.ts';
import {writePreviewVideo} from './fixtures/real-preview.mjs';
const plan={schemaVersion:2,understanding:{summary:'开场'},style:{direction:'亮'},assets:{existing:[],needs:[]},scenes:[{id:'s1',purpose:'开场',narration:'你好',visual:'标题',durationSeconds:1}],skillSources:[]};
const sb={schemaVersion:1,fps:12,width:320,height:180,scenes:[{id:'s1',startFrame:0,durationFrames:12,narration:'',design:'标题',assets:[]}]};
const fb={stage:'production',aspect:'16:9',motionCardIds:[],assetPaths:[]};
async function writeReport(cwd){const sourceDigest=await studioSourceDigest(cwd);await mkdir(path.join(cwd,'skills_producer/context'),{recursive:true});await writeFile(path.join(cwd,'skills_producer/context/check-report.json'),JSON.stringify({ok:true,sourceDigest,checkedAt:new Date().toISOString(),items:[]}));}
async function writeBaseProject(cwd){await writeFile(path.join(cwd,'storyboard.json'),JSON.stringify(sb));}

test('引擎判定：源码工程要自查，预览/网页/既成视频不要',()=>{
 for(const engine of ['nmt','timeline','native','comp'])assert.equal(needsRecipeSelfCheck({manifest:{engine}}),true,engine);
 for(const engine of ['html','preview','none'])assert.equal(needsRecipeSelfCheck({manifest:{engine}}),false,engine);
 assert.equal(needsRecipeSelfCheck({artifact:{renderEngine:'nmt'}}),true);
 assert.equal(needsRecipeSelfCheck({artifact:{previewPath:'previews/x.mp4'}}),false);
});

test('检查输入快照缺失或损坏时回退',async t=>{
 const cwd=await mkdtemp(path.join(os.tmpdir(),'recipe-input-'));t.after(()=>rm(cwd,{recursive:true,force:true}));
 assert.deepEqual(await readStudioCheckInput(cwd,fb),fb);
 await mkdir(path.join(cwd,'skills_producer/context'),{recursive:true});
 await writeFile(path.join(cwd,'skills_producer/context/check-input.json'),'{"broken"');
 assert.deepEqual(await readStudioCheckInput(cwd,fb),fb);
});

async function mk(t,agentWrite){
 const root=await mkdtemp(path.join(os.tmpdir(),'recipe-prodgate-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const store=new Store(root);t.after(()=>store.db.close());const calls=[];
 const agent={id:'replacement',check:async()=>{},execute:async(task,{cwd,prompt})=>{
  calls.push({stage:task.stage,prompt});
  if(task.stage==='plan')await writeFile(path.join(cwd,'creative-plan.json'),JSON.stringify(plan));
  else if(task.stage==='production'){const result=await agentWrite({task,cwd,prompt,round:calls.filter(c=>c.stage==='production').length});if(result)return result}
  return {workDir:cwd,summary:'完成'};
 }};
 const renderer={check:async()=>{},render:async(cwd,a,output)=>{await writePreviewVideo(cwd,a,output,'preview')}};
 const w=new Workflow({store,root,uploadsRoot:path.join(root,'uploads'),agents:{replacement:agent},artifacts:{indexed:new IndexedArtifactAdapter()},renderer});
 const p=w.create({title:'素材片',brief:'用素材做片',preset:'chaipian-remake',config:{creation:{agent:'replacement',artifact:'indexed'}}});
 await mkdir(path.join(w.projectDirFor(store.get(p.id)),'audio'),{recursive:true});
 w.start(p.id);await w.tick();await w.tick();
 let x=store.get(p.id);assert.equal(x.status,'PLAN_REVIEW',x.error);
 w.approve(p.id,'plan',x.revisions.plan.hash,{confirmOpenNeeds:true,confirmRenderIssues:true});
 await w.tick();
 return {w,store,p,calls};
}

test('缺自查报告：一次补轮后通过，平台复跑并记录 checkReport',async t=>{
 const {store,p,calls}=await mk(t,async({cwd,round})=>{
  await writeBaseProject(cwd);
  if(round>=2)await writeReport(cwd);
 });
 const x=store.get(p.id);assert.equal(x.status,'DELIVERY_REVIEW',x.error);
 assert.equal(calls.filter(c=>c.stage==='production').length,2);
 assert.equal(x.revisions.production.quality.checkReport.ok,true);
 const job=store.jobs(p.id).find(j=>j.stage==='production');
 assert.equal(job.recipe.steps.find(s=>s.id==='code').state,'done');
 assert.equal(job.recipe.steps.find(s=>s.id==='self-check').state,'done');
});

test('报告写完后改源码：两轮补轮仍过期，平台复跑通过后自动补报告继续',async t=>{
 const {store,p,calls}=await mk(t,async({cwd})=>{
  await writeBaseProject(cwd);
  await writeReport(cwd);
  await writeFile(path.join(cwd,'storyboard.json'),JSON.stringify({...sb,scenes:[{...sb.scenes[0],design:'改过'}]}));
 });
 const x=store.get(p.id);assert.equal(x.status,'DELIVERY_REVIEW',x.error);
 assert.equal(calls.filter(c=>c.stage==='production').length,3,'首轮加两轮补轮后由平台补报告');
 assert.equal(x.revisions.production.quality.checkReport.generatedBy,'platform');
 const job=store.jobs(p.id).find(j=>j.stage==='production');
 assert.equal(job.recipe.steps.find(s=>s.id==='self-check').state,'done');
});

test('agent 一直不写报告：两轮补轮后平台复跑通过并自动补报告',async t=>{
 const {store,p,calls}=await mk(t,async({cwd})=>{await writeBaseProject(cwd)});
 const x=store.get(p.id);assert.equal(x.status,'DELIVERY_REVIEW',x.error);
 assert.equal(calls.filter(c=>c.stage==='production').length,3);
 assert.equal(x.revisions.production.quality.checkReport.ok,true);
 assert.equal(x.revisions.production.quality.checkReport.generatedBy,'platform');
});

test('production 阶段 agent 提问：暂停等待输入，不以缺报告/自查失败',async t=>{
 const {store,p,calls}=await mk(t,async({cwd})=>{await writeBaseProject(cwd);return {workDir:cwd,interaction:{type:'question',interactionId:'q-prod',question:'要改风格吗？'}}});
 const x=store.get(p.id);assert.equal(x.status,'WAITING_INPUT',x.error);
 assert.equal(calls.filter(c=>c.stage==='production').length,1);
});

test('自查补轮里 agent 提问：暂停等待输入而不是忽略或失败',async t=>{
 const {store,p,calls}=await mk(t,async({cwd,round})=>{
  if(round===1){await writeBaseProject(cwd);return undefined}
  return {workDir:cwd,interaction:{type:'question',interactionId:'q-fix',question:'素材缺失，可以换吗？'}};
 });
 const x=store.get(p.id);assert.equal(x.status,'WAITING_INPUT',x.error);
 assert.equal(calls.filter(c=>c.stage==='production').length,2);
});

test('平台不信任 agent 报告：报告 ok 但工程有 error 时失败',async t=>{
 const cwd=await mkdtemp(path.join(os.tmpdir(),'recipe-mask-'));t.after(()=>rm(cwd,{recursive:true,force:true}));
 await writeBaseProject(cwd);
 await writeFile(path.join(cwd,'studio-artifacts.json'),JSON.stringify({engine:'nmt',storyboard:'storyboard.json',nmt:{entry:'missing.html',scenes:{}}}));
 await writeReport(cwd);
 const project={id:'x',preset:'chaipian-remake',recipe:RECIPE_ID,aspect:'16:9',assets:[]};
 const job={id:'j'};const ctx={store:{job(){}}};
 await assert.rejects(enforceRecipeSelfCheck({ctx,project,prepared:{motionLibrary:{cards:[]}},job,stage:'production',cwd,artifactInfo:{manifest:{engine:'timeline'},artifact:{},quality:{}}}),/自查检查未通过/);
});
