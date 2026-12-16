import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,writeFile,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {Store} from '../apps/server/src/database/store.ts';
import {Workflow} from '../apps/server/src/workflow/machine.ts';
import {IndexedArtifactAdapter} from '../apps/server/src/artifacts/collector.ts';
import {validateArtifact,validatePlan} from '../packages/shared/src/contracts.ts';

const plan=()=>({schemaVersion:2,understanding:{summary:'口播与素材'},style:{direction:'推进'},assets:{existing:[],needs:[]},scenes:[{id:'one',purpose:'开场',narration:'示例',visual:'推进',durationSeconds:2}],skillSources:['SKILL.md']});

async function setup(t,execute){
 const root=await mkdtemp(path.join(os.tmpdir(),'studio-clarify-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const store=new Store(root);t.after(()=>store.db.close());
 const agent={id:'replacement',check:async()=>{},execute};
 const skillRoot=path.join(root,'fixture-skill');await mkdir(skillRoot,{recursive:true});await writeFile(path.join(skillRoot,'SKILL.md'),'# fixture skill');
 const skill={id:'alternative',check:async()=>{},prepareTask:async()=>'',validateOutput:validateArtifact,validatePlan,readDirs:async()=>[skillRoot]};
 const renderer={check:async()=>{},render:async(cwd,a,output)=>{await mkdir(path.dirname(output),{recursive:true});await writeFile(output,'test-only')}};
 const w=new Workflow({store,root,uploadsRoot:path.join(root,'uploads'),agents:{replacement:agent},skills:{alternative:skill},artifacts:{indexed:new IndexedArtifactAdapter()},renderer});
 const config=Object.fromEntries(['plan','keyframes','storyboard','production'].map(stage=>[stage,{agent:'replacement',skill:'alternative',artifact:'indexed'}]));
 const p=w.create({title:'clarify',brief:'clarify',config});
 return {w,store,p};
}

test('规划前先向 Skill 澄清：有疑问立即暂停弹窗，多轮回答后才生成方案',async t=>{
 const calls=[];
 const {w,store,p}=await setup(t,async(task,{cwd,prompt})=>{
  calls.push({stage:task.stage,planPhase:task.planPhase,prompt});
  if(task.stage==='plan'&&task.planPhase==='clarify'){
   const clarifyRound=calls.filter(call=>call.planPhase==='clarify').length;
   if(clarifyRound===1)return {workDir:cwd,interaction:{type:'choice',interactionId:'route',question:'请选择画面路线',options:[{label:'图文混排',value:'mixed'},{label:'纯动效',value:'motion'}]}};
   assert.ok(task.conversation.some(message=>message.role==='user'&&message.text==='图文混排'));
   assert.equal(task.answeredInteractions[0].question,'请选择画面路线');
   assert.deepEqual(task.answeredInteractions[0].answerLabels,['图文混排']);
   assert.match(prompt,/已由用户回答的问题/);
   assert.match(prompt,/委派型选项/);
   assert.match(prompt,/图文混排/);
   if(clarifyRound===2){
    assert.equal(task.answeredInteractions.length,1);
    return {workDir:cwd,interaction:{type:'question',interactionId:'route',question:'有没有指定主色？'}};
   }
   assert.equal(task.answeredInteractions.length,2);
   assert.deepEqual(task.answeredInteractions[1].answerLabels,['深蓝']);
   assert.ok(task.conversation.some(message=>message.role==='user'&&message.text==='深蓝'));
   return {workDir:cwd,summary:'无待确认问题'};
  }
  if(task.stage==='plan'){
   assert.match(prompt,/预创作阶段要求/);
   await writeFile(path.join(cwd,'creative-plan.json'),JSON.stringify(plan()));
  }
  return {workDir:cwd};
 });
 w.start(p.id);await w.tick();await w.tick();
 let x=store.get(p.id);
 assert.equal(x.status,'WAITING_INPUT',x.error);
 const first=store.interactions(p.id)[0];
 assert.equal(first.stage,'plan');
 assert.equal(first.question,'请选择画面路线');
 const clarifyJob=store.jobs(p.id).find(job=>job.stage==='plan');
 assert.match(calls[0].prompt,/规划前澄清/);
 assert.match(calls[0].prompt,/不要套用跨项目固定/);
 await assert.rejects(()=>readFile(path.join(w.root,p.id,'scenes',clarifyJob.id,'creative-plan.json'),'utf8'));
 w.answerInteraction(p.id,first.interactionId,first.version,'mixed');
 const resumedJob=store.jobs(p.id).find(job=>job.stage==='plan'&&job.status==='running')||store.next();
 const answeredJob=store.jobs(p.id).find(job=>job.resumeFromJobId===first.taskId);
 assert.equal(answeredJob.interactionAnswer.answer,'mixed');
 assert.deepEqual(answeredJob.interactionAnswer.answerLabels,['图文混排']);
 assert.equal(answeredJob.interactionAnswer.question,'请选择画面路线');
 await w.tick();
 x=store.get(p.id);
 assert.equal(x.status,'WAITING_INPUT',x.error);
 const second=store.interactions(p.id)[1];
 assert.equal(second.type,'question');
 assert.equal(second.question,'有没有指定主色？');
 assert.notEqual(second.interactionId,first.interactionId);
 assert.equal(x.revisions.plan,undefined);
 w.answerInteraction(p.id,second.interactionId,second.version,'深蓝');
 await w.tick();
 x=store.get(p.id);
 assert.equal(x.status,'PLAN_REVIEW',x.error);
 assert.ok(x.revisions.plan);
 assert.equal(calls.filter(call=>call.planPhase==='clarify').length,3);
 assert.equal(calls.filter(call=>call.stage==='plan'&&call.planPhase!=='clarify').length,1);
 assert.equal(store.interactions(p.id).filter(item=>item.status==='answered').length,2);
});

test('Skill 无需提问时澄清后自动继续生成方案，不等用户点击',async t=>{
 const calls=[];
 const {w,store,p}=await setup(t,async(task,{cwd})=>{
  calls.push({stage:task.stage,planPhase:task.planPhase});
  if(task.stage==='plan'&&task.planPhase==='clarify')return {workDir:cwd,summary:'无待确认问题'};
  if(task.stage==='plan')await writeFile(path.join(cwd,'creative-plan.json'),JSON.stringify(plan()));
  return {workDir:cwd};
 });
 w.start(p.id);await w.tick();await w.tick();
 const x=store.get(p.id);
 assert.equal(x.status,'PLAN_REVIEW',x.error);
 assert.deepEqual(calls.filter(call=>call.stage==='plan').map(call=>call.planPhase),[ 'clarify', undefined ]);
});
