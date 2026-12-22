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

const plan=()=>({schemaVersion:2,understanding:{summary:'口播与素材'},style:{direction:'推进'},assets:{existing:[],needs:[]},scenes:[{id:'one',purpose:'开场',narration:'示例',visual:'推进',durationSeconds:2}],skillSources:['SKILL.md']});

async function setup(t,execute){
 const root=await mkdtemp(path.join(os.tmpdir(),'studio-clarify-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const store=new Store(root);t.after(()=>store.db.close());
 const agent={id:'replacement',check:async()=>{},execute};
 const skillRoot=path.join(root,'fixture-skill');await mkdir(skillRoot,{recursive:true});await writeFile(path.join(skillRoot,'SKILL.md'),'# fixture skill');
 const skill={id:'alternative',check:async()=>{},prepareTask:async()=>'',validateOutput:validateArtifact,validatePlan,readDirs:async()=>[skillRoot]};
 const renderer={check:async()=>{},render:async(cwd,a,output,quality)=>writePreviewVideo(cwd,a,output,quality)};
 const w=new Workflow({store,root,uploadsRoot:path.join(root,'uploads'),agents:{replacement:agent},skills:{alternative:skill},artifacts:{indexed:new IndexedArtifactAdapter()},renderer});
 const config=Object.fromEntries(['plan','keyframes','storyboard','production'].map(stage=>[stage,{agent:'replacement',skill:'alternative',artifact:'indexed'}]));
 const p=w.create({title:'clarify',brief:'clarify',config});
 return {w,store,p};
}

test('规划前澄清与方案生成同一轮：有问题先暂停弹窗，多轮回答后生成方案',async t=>{
 const calls=[];
 const {w,store,p}=await setup(t,async(task,{cwd,prompt})=>{
  calls.push({stage:task.stage,prompt});
  if(task.stage==='plan'){
   const round=calls.filter(call=>call.stage==='plan').length;
   if(round===1)return {workDir:cwd,interaction:{type:'choice',interactionId:'route',question:'请选择画面路线',options:[{label:'图文混排',value:'mixed'},{label:'纯动效',value:'motion'}]}};
   assert.ok(task.conversation.some(message=>message.role==='user'&&message.text==='图文混排'));
   assert.equal(task.answeredInteractions[0].question,'请选择画面路线');
   assert.deepEqual(task.answeredInteractions[0].answerLabels,['图文混排']);
   assert.match(prompt,/已由用户回答的问题/);
   assert.match(prompt,/按用户授权结合当前素材与 Skill 规则自行推进/);
   assert.match(prompt,/图文混排/);
   if(round===2){
    assert.equal(task.answeredInteractions.length,1);
    return {workDir:cwd,interaction:{type:'question',interactionId:'route',question:'有没有指定主色？'}};
   }
   assert.equal(task.answeredInteractions.length,2);
   assert.deepEqual(task.answeredInteractions[1].answerLabels,['深蓝']);
   assert.ok(task.conversation.some(message=>message.role==='user'&&message.text==='深蓝'));
   assert.match(prompt,/平台阶段边界/);
   await writeFile(path.join(cwd,'creative-plan.json'),JSON.stringify(plan()));
   return {workDir:cwd,summary:'方案已生成'};
  }
  return {workDir:cwd};
 });
 w.start(p.id);await w.tick();await w.tick();
 let x=store.get(p.id);
 assert.equal(x.status,'WAITING_INPUT',x.error);
 const first=store.interactions(p.id)[0];
 assert.equal(first.stage,'plan');
 assert.equal(first.question,'请选择画面路线');
 const planJob=store.jobs(p.id).find(job=>job.stage==='plan');
 assert.match(calls[0].prompt,/统一交互协议/);
 assert.match(calls[0].prompt,/creative-plan\.json/);
 assert.equal(calls.length,1,'规划与澄清应共享一次模型调用');
 await assert.rejects(()=>readFile(path.join(w.root,p.id,'scenes',planJob.id,'creative-plan.json'),'utf8'));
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
 assert.equal(calls.filter(call=>call.stage==='plan').length,3);
 assert.equal(store.interactions(p.id).filter(item=>item.status==='answered').length,2);
});

test('Skill 无需提问时同一轮直接生成方案，不额外调用澄清',async t=>{
 const calls=[];
 const {w,store,p}=await setup(t,async(task,{cwd,prompt})=>{
  calls.push({stage:task.stage,prompt});
  if(task.stage==='plan'){assert.match(prompt,/统一交互协议/);await writeFile(path.join(cwd,'creative-plan.json'),JSON.stringify(plan()))}
  return {workDir:cwd};
 });
 w.start(p.id);await w.tick();await w.tick();
 const x=store.get(p.id);
 assert.equal(x.status,'PLAN_REVIEW',x.error);
 assert.deepEqual(calls.filter(call=>call.stage==='plan').map(call=>call.stage),['plan']);
});

test('交互协议支持一次提出多个问题（单选、多选、文字回答）并在同一轮收集答案',async t=>{
 const calls=[];
 const {w,store,p}=await setup(t,async(task,{cwd,prompt})=>{
  calls.push({stage:task.stage,prompt,task});
  if(task.stage==='plan'){
   const round=calls.filter(call=>call.stage==='plan').length;
   if(round===1){
    return {workDir:cwd,interaction:{type:'clarification',interactionId:'batch-1',question:'开始制作前需要确认几件事',questions:[
     {id:'audience',kind:'choice',question:'这段视频主要给谁看？',context:'影响镜头信息密度',options:[{label:'开发者',value:'dev'},{label:'管理者',value:'manager'},{label:'普通观众',value:'general'}]},
     {id:'highlights',kind:'choice',multiple:true,question:'你希望重点展示哪些部分？',options:[{label:'封面',value:'cover'},{label:'流程演示',value:'demo'},{label:'真实素材',value:'assets'}]},
     {id:'brand',kind:'question',question:'有没有指定主色或品牌注意事项？',placeholder:'例如蓝色 #2563eb',allowAgentDefault:true},
    ]},summary:'需要确认规划问题'};
   }
   const answered=task.interactionAnswer;
   assert.equal(answered.answer.audience,'dev');
   assert.deepEqual(answered.answer.highlights,['demo','assets']);
   assert.equal(answered.answer.brand,'深蓝色');
   assert.deepEqual(answered.answerLabels,['这段视频主要给谁看？：开发者','你希望重点展示哪些部分？：流程演示、真实素材','有没有指定主色或品牌注意事项？：深蓝色']);
   await writeFile(path.join(cwd,'creative-plan.json'),JSON.stringify(plan()));
   return {workDir:cwd,summary:'方案已生成'};
  }
  return {workDir:cwd};
 });
 w.start(p.id);await w.tick();await w.tick();
 let x=store.get(p.id);
 assert.equal(x.status,'WAITING_INPUT',x.error);
 const pending=store.interactions(p.id).find(item=>item.status==='pending');
 assert.equal(pending.type,'clarification');
 assert.equal(pending.questions.length,3);
 assert.equal(pending.questions[1].multiple,true);
 assert.equal(pending.questions[2].kind,'question');
 assert.deepEqual(pending.questions.map(q=>q.kind),['choice','multi','question']);
 // 用户回答可以部分覆盖、也可以超出选项自由输入；平台不拦截
 w.answerInteraction(p.id,pending.interactionId,pending.version,{audience:'dev',highlights:['demo','assets'],brand:'深蓝色',extra:'我还有个要求'});
 await w.tick();
 x=store.get(p.id);
 assert.equal(x.status,'PLAN_REVIEW',x.error);
 assert.equal(store.interactions(p.id).filter(item=>item.status==='answered').length,1);
 assert.ok(x.revisions.plan);
});


test('AI 以宽松形式提问不被拦截：单问题字符串、缺 interactionId、无选项参考答案、自由文本',async t=>{
 const {w,store,p}=await setup(t,async(task,{cwd})=>{
  if(task.stage==='plan')return {workDir:cwd,interaction:'你希望主色调是什么？'};
  return {workDir:cwd};
 });
 w.start(p.id);await w.tick();await w.tick();
 let x=store.get(p.id);
 assert.equal(x.status,'WAITING_INPUT',x.error);
 const pending=store.interactions(p.id).find(item=>item.status==='pending');
 assert.ok(pending,'宽松格式的问题应正常弹出');
 assert.equal(pending.type,'question');
 assert.match(pending.question,/主色调/);
 w.answerInteraction(p.id,pending.interactionId,pending.version,{answer:'深蓝色，另外希望节奏快一点'});
 const answered=store.interactions(p.id)[0];
 assert.equal(answered.status,'answered');
 assert.equal(answered.answer.answer,'深蓝色，另外希望节奏快一点');
});

test('AI 直接返回没有 type 的 question 字符串或缺少 interactionId 时也不拦截',async t=>{
 const {w,store,p}=await setup(t,async(task,{cwd})=>{
  if(task.stage==='plan')return {workDir:cwd,interaction:{question:'需要你补充一下品牌名称',options:[{label:'保持默认',value:'default'}]}};
  return {workDir:cwd};
 });
 w.start(p.id);await w.tick();await w.tick();
 const x=store.get(p.id);
 assert.equal(x.status,'WAITING_INPUT',x.error);
 const pending=store.interactions(p.id).find(item=>item.status==='pending');
 assert.ok(pending);
 assert.equal(pending.type,'question');
 assert.match(pending.question,/品牌名称/);
 assert.equal(pending.questions[0].kind,'question');
 w.answerInteraction(p.id,pending.interactionId,pending.version,{answer:'星海科技'});
 assert.equal(store.interactions(p.id)[0].answer.answer,'星海科技');
});

test('AI 挂起问题时用户补充对话消息也不会被 waiting 状态拦死',async t=>{
 const {w,store,p}=await setup(t,async(task,{cwd})=>{
  if(task.stage==='plan')return {workDir:cwd,interaction:{type:'question',question:'字幕语言用中文还是英文？'}};
  if(task.stage==='conversation')return {workDir:cwd,summary:'已记录：字幕用中文'};
  return {workDir:cwd};
 });
 w.start(p.id);await w.tick();await w.tick();
 assert.equal(store.get(p.id).status,'WAITING_INPUT');
 const pending=store.interactions(p.id).find(item=>item.status==='pending');
 w.postMessage(p.id,'字幕用中文吧，另外片头加一个标题');
 assert.ok(store.next()?.stage==='conversation');
 await w.tick();
 assert.ok(store.messages(p.id).some(message=>message.role==='agent'&&/字幕用中文/.test(message.text)));
 // 原问题仍保持等待用户点选/提交
 assert.equal(store.get(p.id).status,'WAITING_INPUT');
 assert.equal(store.interactions(p.id).find(item=>item.interactionId===pending.interactionId).status,'pending');
});
