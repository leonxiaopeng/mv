import {writePreviewVideo} from './fixtures/real-preview.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,writeFile,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {Store} from '../apps/server/src/database/store.ts';
import {Workflow} from '../apps/server/src/workflow/machine.ts';
import {IndexedArtifactAdapter} from '../apps/server/src/artifacts/collector.ts';
import {validateArtifact,validatePlan,validateCreativePlan} from '../packages/shared/src/contracts.ts';
import {sameOtherScenes} from '../apps/server/src/workflow/guards.ts';
const artifact=()=>({schemaVersion:1,fps:30,width:1080,height:1920,entry:'src/index.tsx',compositionId:'Video',scenes:[{id:'one',startFrame:0,durationFrames:60,narration:'示例',design:'相机推进',assets:[],implementation:{engine:'remotion',componentId:'One'}}]});
const plan=()=>({schemaVersion:2,understanding:{summary:'一段口播与若干参考图'},style:{direction:'推进式动效'},assets:{existing:[],needs:[]},scenes:[{id:'one',purpose:'开场',narration:'示例',visual:'文字推进',durationSeconds:2}],skillSources:['SKILL.md']});
async function setup(t,{planScenes,planFile='creative-plan.json'}={}){
 const root=await mkdtemp(path.join(os.tmpdir(),'studio-test-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const store=new Store(root);t.after(()=>store.db.close());
 const agent={id:'replacement',check:async()=>{},execute:async(task,{cwd})=>{
  if(task.stage==='plan'){await writeFile(path.join(cwd,planFile),JSON.stringify(planScenes?planScenes():plan()))}
  else{await mkdir(path.join(cwd,'src'),{recursive:true});await writeFile(path.join(cwd,'src/index.tsx'),'animated');await writeFile(path.join(cwd,'artifact.json'),JSON.stringify(artifact()))}
  return {workDir:cwd}
 }};
 const skillRoot=path.join(root,'fixture-skill');await mkdir(skillRoot,{recursive:true});await writeFile(path.join(skillRoot,'SKILL.md'),'# fixture skill');
 const skill={id:'alternative',check:async()=>{},prepareTask:async()=>'',validateOutput:validateArtifact,validatePlan,readDirs:async()=>[skillRoot]};
 const renderer={check:async()=>{},render:async(cwd,a,output,quality)=>writePreviewVideo(cwd,a,output,quality)};
 const w=new Workflow({store,root,uploadsRoot:path.join(root,'uploads'),agents:{replacement:agent},skills:{alternative:skill},artifacts:{indexed:new IndexedArtifactAdapter()},renderer});
 const config=Object.fromEntries(['plan','storyboard','production'].map(s=>[s,{agent:'replacement',skill:'alternative',artifact:'indexed'}]));
 const p=w.create({aspect:'9:16',title:'test',brief:'test',config});
 return {w,store,p,agent,skill};
}
// analysis → plan review
async function toPlanReview(w,p){w.start(p.id);await w.tick();await w.tick()}
// analysis → plan approved
async function approvePlan(w,store,p){await toPlanReview(w,p);const x=store.get(p.id);w.approve(p.id,'plan',x.revisions.plan.hash)}
async function toKeyframesReview(w,store,p){await approvePlan(w,store,p);await w.tick();return store.get(p.id)}
async function toStoryboardReview(w,store,p){await toKeyframesReview(w,store,p);await w.tick();return store.get(p.id)}
async function approveStoryboard(w,store,p){const x=await toStoryboardReview(w,store,p);assert.equal(x.status,'PRODUCTION',x.error);w.approve(p.id,'storyboard',x.revisions.storyboard.hash);return x}
async function toDelivery(w,store,p){await approveStoryboard(w,store,p);await w.tick();return store.get(p.id)}

test('创作方案先审核：分析后停在 PLAN_REVIEW，未批准不能生成分镜',async t=>{
 const {w,store,p}=await setup(t);await toPlanReview(w,p);
 let x=store.get(p.id);
 assert.equal(x.status,'PLAN_REVIEW');
 assert.equal(x.revisions.storyboard,undefined);
 assert.equal(store.next(),undefined);
 assert.equal(x.checkpoints.plan.status,'pending');
 assert.throws(()=>w.approve(p.id,'storyboard','x'));
 assert.throws(()=>w.approve(p.id,'plan','wrong-hash'),/版本已变化/);
 assert.equal(store.get(p.id).status,'PLAN_REVIEW');
});
test('autoProduce 不能绕过方案与分镜审批，旧项目标记也必须等待审核',async t=>{
 const {w,store,p}=await setup(t);
 const project=store.get(p.id);project.autoProduce=true;store.save(project);
 w.start(p.id);for(let i=0;i<4;i++)await w.tick();
 let result=store.get(p.id);
 assert.equal(result.status,'PLAN_REVIEW',result.error);
 assert.equal(result.revisions.storyboard,undefined);
 assert.equal(result.approvals.length,0);
 w.approve(p.id,'plan',result.revisions.plan.hash);await w.tick();
 result=store.get(p.id);
 assert.equal(result.status,'PRODUCTION',result.error);
 assert.equal(result.checkpoints.keyframes,undefined);
 assert.ok(result.revisions.keyframes);
 assert.equal(result.revisions.storyboard,undefined);
 assert.equal(result.approvals.length,1);
 assert.equal(store.next().stage,'storyboard');
 await w.tick();
 result=store.get(p.id);
 assert.equal(result.status,'PRODUCTION',result.error);
 assert.equal(result.checkpoints.storyboard.status,'pending');
 assert.equal(result.revisions.production,undefined);
 assert.equal(result.approvals.length,1);
});
test('项目素材可以在其他已上传素材文件夹中，但必须是安全的相对路径',async t=>{
 const {w,p}=await setup(t);
 assert.throws(()=>w.create({title:'bad',brief:'bad',sourceFolder:'用户素材',assets:[{name:'other.mp4',relativePath:'other.mp4'}],config:p.config}),/所选上传目录/);
 assert.throws(()=>w.create({title:'bad',brief:'bad',sourceFolder:'用户素材',assets:[{name:'other.mp4',relativePath:'../evil/other.mp4'}],config:p.config}),/越界/);
 const other=w.create({title:'reuse',brief:'reuse',sourceFolder:'new-001',assets:[{name:'voice.wav',relativePath:'video-001/audio/voice.wav',path:'/tmp/voice.wav'}],config:p.config});
 assert.equal(other.sourceFolder,'new-001');
 assert.equal(other.assets[0].relativePath,'video-001/audio/voice.wav');
});
test('顶层 model 传递到各阶段任务，阶段自己的 model 优先',async t=>{
 const {w,agent}=await setup(t);
 const stageConfig=()=>Object.fromEntries(['plan','storyboard','production'].map(s=>[s,{agent:'replacement',skill:'alternative',artifact:'indexed'}]));
 const created=w.create({title:'model',brief:'model',config:{...stageConfig(),model:'claude-test-model'}});
 assert.equal(created.config.plan.model,'claude-test-model');
 assert.equal(created.config.storyboard.model,'claude-test-model');
 assert.equal(created.config.production.model,'claude-test-model');
 let received;
 const execute=agent.execute;agent.execute=async(task,ctx)=>{received=task.model;return execute(task,ctx)};
 w.start(created.id);await w.tick();await w.tick();
 assert.equal(received,'claude-test-model');
 const override=w.create({title:'override',brief:'override',config:{...stageConfig(),plan:{agent:'replacement',skill:'alternative',artifact:'indexed',model:'plan-only'},model:'shared'}});
 assert.equal(override.config.plan.model,'plan-only');
 assert.equal(override.config.storyboard.model,'shared');
});
test('批准创作方案后自动生成关键帧与首镜样片，一次确认后开始整片制作',async t=>{
 const {w,store,p}=await setup(t);
 await approvePlan(w,store,p);await w.tick();
 let x=store.get(p.id);
 assert.equal(x.status,'PRODUCTION',x.error);
 assert.ok(x.approvals.some(a=>a.stage==='plan'));
 assert.equal(x.approvals.some(a=>a.stage==='keyframes'),false);
 assert.equal(x.checkpoints.keyframes,undefined);
 assert.ok(x.revisions.keyframes);
 assert.equal(x.revisions.storyboard,undefined);
 assert.equal(store.next().stage,'storyboard');
 await w.tick();x=store.get(p.id);
 assert.equal(x.status,'PRODUCTION',x.error);
 assert.equal(x.checkpoints.storyboard.status,'pending');
 assert.equal(x.checkpoints.storyboard.title,'分镜与首镜确认');
 assert.ok(x.revisions.storyboard);
});
test('分镜缺少已批准方案的镜头时记录审核警告，不中断制作',async t=>{
 const {w,store,p}=await setup(t,{planScenes:()=>({...plan(),scenes:[{id:'two',purpose:'开场',narration:'示例',visual:'文字推进',durationSeconds:2}]})});
 await approvePlan(w,store,p);await w.tick();
 const x=store.get(p.id);
 assert.equal(x.status,'PRODUCTION',x.error);
 assert.match(x.revisions.keyframes.artifact.reviewWarnings.join('\n'),/缺少已批准方案中的镜头：two/);
});
test('返修创作方案会失效自身与下游审批、产物，并重跑规划',async t=>{
 const {w,store,p}=await setup(t);
 await toDelivery(w,store,p);
 assert.ok(store.get(p.id).revisions.production);
 w.revise(p.id,'plan','调整叙事');
 let x=store.get(p.id);
 assert.equal(x.revisions.keyframes,undefined);
 assert.equal(x.revisions.storyboard,undefined);
 assert.equal(x.revisions.production,undefined);
 assert.equal(x.approvals.length,0);
 assert.equal(x.checkpoints.plan.status,'pending');
 assert.equal(x.checkpoints.keyframes,undefined);
 assert.equal(x.checkpoints.storyboard.status,'pending');
 await w.tick();x=store.get(p.id);
 assert.equal(x.status,'PLAN_REVIEW',x.error);
});
test('替换 Agent 和 Skill 后完整执行；四次人工审批；重复审批幂等',async t=>{
 const {w,store,p}=await setup(t);
 await approvePlan(w,store,p);await w.tick();
 let x=store.get(p.id);
 assert.equal(x.status,'PRODUCTION');
 assert.equal(x.checkpoints.keyframes,undefined);
 assert.ok(x.revisions.keyframes);
 await w.tick();x=store.get(p.id);
 const hash=x.revisions.storyboard.hash;
 w.approve(p.id,'storyboard',hash);w.approve(p.id,'storyboard',hash);
 assert.equal(store.jobs(p.id).filter(job=>['queued','running'].includes(job.status)).length,1);
 assert.equal(store.jobs(p.id).length,4);
 await w.tick();x=store.get(p.id);
 assert.equal(x.status,'DELIVERY_REVIEW');
 w.approve(p.id,'production',x.revisions.production.hash);
 await w.tick();
 assert.equal(store.get(p.id).status,'COMPLETED');
});
test('返修清除旧审批，拒绝旧哈希',async t=>{
 const {w,store,p}=await setup(t);
 await approveStoryboard(w,store,p);await w.tick();
 const old=store.get(p.id).revisions.storyboard.hash;
 w.approve(p.id,'storyboard',old);
 w.revise(p.id,'storyboard','调整首镜');
 assert.equal(store.get(p.id).approvals.filter(a=>a.stage==='storyboard').length,0);
 assert.throws(()=>w.approve(p.id,'storyboard',old));
 await w.tick();assert.equal(store.get(p.id).status,'PRODUCTION');
});
test('逐镜返修携带新增素材与额外画面要求，并保留上一版结果',async t=>{
 const {w,store,p,agent}=await setup(t);
 await toStoryboardReview(w,store,p);
 const old=store.get(p.id).revisions.storyboard;
 const uploadRoot=path.join(w.root,'uploads'),upload=path.join(uploadRoot,'new.png');
 await mkdir(uploadRoot,{recursive:true});await writeFile(upload,'image');
 const asset={name:'new.png',relativePath:'new.png',path:upload};
 let received;
 const execute=agent.execute;
 agent.execute=async(task,ctx)=>{received=task;return execute(task,ctx)};
 w.revise(p.id,'storyboard','调整构图',{sceneId:'one',visualNotes:'画面展示口播未提到的示意图',assets:[asset]});
 let x=store.get(p.id);
 assert.equal(x.feedback.at(-1).sceneId,'one');
 assert.deepEqual(x.feedback.at(-1).assets,['new.png']);
 assert.equal(x.approvals.some(a=>a.stage==='storyboard'),false);
 assert.equal(x.revisions.storyboard,undefined);
 assert.equal(x.checkpoints.keyframes,undefined);
 await w.tick();x=store.get(p.id);
 assert.equal(x.status,'PLAN_REVIEW',x.error);
 assert.equal(x.checkpoints.plan.status,'pending','新增素材需重新确认方案');
 assert.equal(store.next(),undefined);
 assert.ok(received.assets.includes('new.png'));
 assert.equal(received.feedback.at(-1).visualNotes,'画面展示口播未提到的示意图');
 assert.ok(x.revisionHistory.some(entry=>entry.revision.jobId===old.jobId));
 assert.equal(x.revisions.storyboard,undefined);
 assert.equal(x.revisions.keyframes,undefined);
});
test('批准分镜后一次完成整片制作，最终渲染整片预览',async t=>{
 const scenes=[artifact().scenes[0],{...artifact().scenes[0],id:'two',startFrame:60,implementation:{engine:'remotion',componentId:'Two'}}];
 const {w,store,p,agent}=await setup(t,{planScenes:()=>({...plan(),scenes:[{id:'one',purpose:'开场',narration:'示例',visual:'推进',durationSeconds:2},{id:'two',purpose:'收束',narration:'示例',visual:'收束',durationSeconds:2}]})});
 const calls=[],renders=[];
 w.renderer.render=async(cwd,a,output,quality)=>{renders.push(quality);await writePreviewVideo(cwd,a,output,quality)};
 agent.execute=async(task,{cwd})=>{
  if(task.stage==='plan')await writeFile(path.join(cwd,'creative-plan.json'),JSON.stringify({...plan(),scenes:[{id:'one',purpose:'开场',narration:'示例',visual:'推进',durationSeconds:2},{id:'two',purpose:'收束',narration:'示例',visual:'收束',durationSeconds:2}]}));
  else{calls.push({stage:task.stage,sceneId:task.sceneId,repairOnly:task.repairOnly,visible:task.approvedStoryboard?.scenes.map(s=>s.id)});await mkdir(path.join(cwd,'src'),{recursive:true});await writeFile(path.join(cwd,'src/index.tsx'),'animated');await writeFile(path.join(cwd,'artifact.json'),JSON.stringify({...artifact(),scenes}))}
 };
 await approveStoryboard(w,store,p);
 const productionJob=store.next();
 assert.equal(productionJob.stage,'production');
 assert.equal(productionJob.sceneId,undefined);
 await w.tick();assert.equal(store.get(p.id).status,'DELIVERY_REVIEW');
 assert.equal(store.next(),undefined);
 assert.deepEqual(calls.filter(c=>c.stage==='production').map(c=>[c.sceneId,c.repairOnly,c.visible]),[[undefined,false,['one','two']]]);
 assert.deepEqual(renders,['pilot','preview']);
});
test('指定单镜的成片返修只重做该镜头，其他镜头保持原样',async t=>{
 const scenes=[artifact().scenes[0],{...artifact().scenes[0],id:'two',startFrame:60,design:'收束画面',implementation:{engine:'remotion',componentId:'Two'}}];
 const {w,store,p,agent}=await setup(t,{planScenes:()=>({...plan(),scenes:[{id:'one',purpose:'开场',narration:'示例',visual:'推进',durationSeconds:2},{id:'two',purpose:'收束',narration:'示例',visual:'收束',durationSeconds:2}]})});
 const calls=[];
 const execute=agent.execute;
 agent.execute=async(task,ctx)=>{
  if(task.stage==='plan')return execute(task,ctx);
  await mkdir(path.join(ctx.cwd,'src'),{recursive:true});await writeFile(path.join(ctx.cwd,'src/index.tsx'),'animated');
  if(task.stage==='production')calls.push({sceneId:task.sceneId,repairOnly:task.repairOnly,visible:task.approvedStoryboard?.scenes.map(s=>s.id)});
  const output=task.stage==='production'&&task.sceneId==='two'?scenes.map(s=>s.id==='two'?{...s,design:'收束画面·已返修'}:s):scenes;
  await writeFile(path.join(ctx.cwd,'artifact.json'),JSON.stringify({...artifact(),scenes:output}));
  return {workDir:ctx.cwd};
 };
 await approveStoryboard(w,store,p);await w.tick();
 assert.equal(store.get(p.id).status,'DELIVERY_REVIEW');
 w.revise(p.id,'production','只调整收束镜头',{sceneId:'two'});
 const revisionJob=store.next();
 assert.equal(revisionJob.sceneId,'two');
 assert.equal(revisionJob.repairOnly,true);
 await w.tick();const x=store.get(p.id);
 assert.equal(x.status,'DELIVERY_REVIEW',x.error);
 assert.deepEqual(calls.map(c=>[c.sceneId,c.repairOnly,c.visible]),[[undefined,false,['one','two']],['two',true,['two']]]);
 assert.equal(x.revisions.production.artifact.scenes[1].design,'收束画面·已返修');
 assert.equal(x.revisionHistory.at(-1).stage,'production');
 assert.deepEqual(x.revisions.production.artifact.scenes.map(s=>s.id),['one','two']);
});
test('指定镜头返修不能暗改其他镜头',()=>{
 const before={scenes:[{id:'one',startFrame:0,durationFrames:60,design:'旧'},{id:'two',startFrame:60,durationFrames:60,design:'保留'}]};
 const changed={scenes:[{...before.scenes[0],design:'展示 Go 代码逐行高亮'},{...before.scenes[1]}]};
 assert.doesNotThrow(()=>sameOtherScenes(changed,before,'one'));
 changed.scenes[1].design='被暗改';
 assert.throws(()=>sameOtherScenes(changed,before,'one'),/其他镜头/);
});
test('Workbench 保存新版本会失效成片审批并排队生成新预览',async t=>{
 const {w,store,p}=await setup(t);
 await toDelivery(w,store,p);
 const old=store.get(p.id).revisions.production;
 const approved=store.get(p.id);approved.approvals.push({stage:'production',hash:old.hash});store.save(approved);
 const editor={id:'fixture-editor',forSkills:['alternative'],session:{sourceHash:old.hash},verify:()=>{}};
 w.editors[editor.id]=editor;
 const project={kbProjectRoot:'fixture',width:1080,height:1920,fps:30,tracks:[]};
 w.saveEditor(p.id,editor,'token',project);
 const updated=store.get(p.id);
 assert.equal(updated.status,'PRODUCTION');
 assert.equal(updated.editorDraft.sourceHash,old.hash);
 assert.equal(updated.approvals.some(a=>a.stage==='production'),false);
 assert.equal(updated.checkpoints.delivery.status,'pending');
 assert.equal(store.next().stage,'editor-preview');
});
test('批准后代码发生变化不能导出',async t=>{
 const {w,store,p}=await setup(t);
 await toDelivery(w,store,p);
 const r=store.get(p.id).revisions.production;
 w.approve(p.id,'production',r.hash);
 await writeFile(path.join(r.cwd,'src/index.tsx'),'changed');
 await w.tick();
 assert.equal(store.get(p.id).status,'FAILED');
 assert.match(store.get(p.id).error,/发生变化/);
});
test('无效输出失败后可重试',async t=>{
 const {w,store,p,agent}=await setup(t);
 await approvePlan(w,store,p);
 const original=agent.execute;agent.execute=async()=>({});
 await w.tick();await w.tick();
 assert.equal(store.get(p.id).status,'FAILED');
 agent.execute=original;w.retry(p.id);await w.tick();
 assert.equal(store.get(p.id).status,'PRODUCTION');
});
test('重试沿用失败任务的工作目录和阶段',async t=>{
 const {w,store,p,agent}=await setup(t);
 let attempts=0;
 agent.execute=async(task,ctx)=>{
  if(task.stage!=='plan')return {workDir:ctx.cwd};
  attempts++;
  if(attempts===1){await writeFile(path.join(ctx.cwd,'draft.txt'),'已完成的草稿');throw Error('规划中断')}
  assert.equal(await readFile(path.join(ctx.cwd,'draft.txt'),'utf8'),'已完成的草稿');
  assert.match(task.resumeError,/规划中断/);
  await writeFile(path.join(ctx.cwd,'creative-plan.json'),JSON.stringify(plan()));
  return {workDir:ctx.cwd};
 };
 await toPlanReview(w,p);
 assert.equal(store.get(p.id).status,'FAILED');
 w.retry(p.id);await w.tick();
 assert.equal(store.get(p.id).status,'PLAN_REVIEW');
 assert.equal(attempts,2);
 assert.equal(store.jobs(p.id).filter(job=>job.stage==='plan').length,2);
});
test('重试时旧分镜目录缺失也不会因复制旧产物失败',async t=>{
 const {w,store,p,agent}=await setup(t);
 await approvePlan(w,store,p);await w.tick();
 const original=agent.execute;let fail=true;
 agent.execute=async(task,ctx)=>{if(task.stage==='storyboard'&&fail){fail=false;throw Error('首镜模拟中断')}return original(task,ctx)};
 await w.tick();
 let x=store.get(p.id);assert.equal(x.status,'FAILED');
 // 模拟上次中断留下的旧分镜记录指向已删除目录：恢复时跳过缺失文件而不是 lstat ENOENT
 const project=store.get(p.id);
 project.revisions.storyboard={cwd:path.join(w.root,p.id,'scenes','deleted-old-job'),artifactManifest:{artifacts:[{path:'agent-transcript.log'},{path:'approved-storyboard.json'},{path:'public/assets/old.png'}]},artifact:project.revisions.keyframes.artifact};
 store.save(project);
 w.retry(p.id);await w.tick();
 x=store.get(p.id);
 assert.equal(x.status,'PRODUCTION',x.error);
 assert.ok(x.revisions.storyboard);
 assert.notEqual(x.revisions.storyboard.cwd,path.join(w.root,p.id,'scenes','deleted-old-job'));
});

test('Agent 连续提问、重启等待、重复回答保护及继续制作',async t=>{
 const {w,store,p,agent}=await setup(t);
 let round=0;
 agent.execute=async(task,ctx)=>{
  if(task.stage!=='plan')return {workDir:ctx.cwd};
  round++;
  if(round===1)return {workDir:ctx.cwd,interaction:{type:'question',interactionId:'q1',question:'想要什么风格？'}};
  if(round===2)return {workDir:ctx.cwd,interaction:{type:'choice',interactionId:'q3',question:'选择比例',options:[{label:'横屏',value:'wide'},{label:'竖屏',value:'tall'}]}};
  await writeFile(path.join(ctx.cwd,'creative-plan.json'),JSON.stringify(plan()));return {workDir:ctx.cwd};
 };
 await toPlanReview(w,p);
 assert.equal(store.get(p.id).status,'WAITING_INPUT');assert.equal(store.next(),undefined);
 const first=store.interactions(p.id)[0];
 const reopened=new Store(w.root);assert.equal(reopened.interactions(p.id)[0].status,'pending');assert.equal(reopened.next(),undefined);reopened.db.close();
 w.answerInteraction(p.id,first.interactionId,first.version,'明亮');
 assert.throws(()=>w.answerInteraction(p.id,first.interactionId,first.version,'重复'),/已回答/);
 await w.tick();await w.tick();
 const second=store.interactions(p.id)[1];assert.equal(second.type,'choice');
 assert.throws(()=>w.answerInteraction(p.id,second.interactionId,'旧版本','wide'),/版本/);
 w.answerInteraction(p.id,second.interactionId,second.version,'wide');await w.tick();
 assert.equal(store.get(p.id).status,'PLAN_REVIEW');assert.equal(round,3);
 assert.equal(store.messages(p.id).filter(message=>message.role==='user').length,2);
 assert.equal(store.jobs(p.id).filter(job=>job.stage==='storyboard').length,0);
});
test('不同 Skill 的交互使用同一协议',async t=>{
 for(const [skillId,type] of [['alternative','question'],['another-skill','revision_request']]){
  const {w,store,p,agent,skill}=await setup(t);
  w.skills[skillId]={...skill,id:skillId};
  const project=store.get(p.id);project.config.plan.skill=skillId;store.save(project);
  agent.execute=async(task,ctx)=>task.stage==='plan'?{workDir:ctx.cwd,interaction:{type,interactionId:skillId,question:'请确认风格',artifactRefs:[]}}:{workDir:ctx.cwd};
  await toPlanReview(w,p);
  const item=store.interactions(p.id)[0];assert.equal(item.type,type);assert.equal(item.status,'pending');
 }
});
test('运行中用户消息排队并在当前任务结束后交给 Agent',async t=>{
 const {w,store,p,agent}=await setup(t);
 let release;const gate=new Promise(resolve=>{release=resolve});
 let entered;const started=new Promise(resolve=>{entered=resolve});
 let chatSeen=false;
 agent.execute=async(task,ctx)=>{
  if(task.stage==='plan'){await writeFile(path.join(ctx.cwd,'creative-plan.json'),JSON.stringify(plan()));entered();await gate;return {workDir:ctx.cwd}}
  if(task.stage==='conversation'){chatSeen=task.latestUserMessage.includes('改成蓝色');return {workDir:ctx.cwd,summary:'已记录风格要求'}}
  return {workDir:ctx.cwd};
 };
 w.start(p.id);const running=w.tick();await started;
 w.postMessage(p.id,'改成蓝色');assert.equal(store.messages(p.id).at(-1).status,'queued');
 release();await running;
 assert.equal(store.get(p.id).status,'PLAN_REVIEW');
 assert.ok(store.jobs(p.id).some(job=>job.stage==='conversation'),JSON.stringify(store.jobs(p.id).map(job=>({stage:job.stage,status:job.status}))));
 await w.tick();assert.equal(chatSeen,true);
 assert.equal(store.get(p.id).status,'PLAN_REVIEW');
});
test('对话执行中收到的第二条消息会自动排入下一轮',async t=>{
 const {w,store,p,agent}=await setup(t);
 let release,entered;const gate=new Promise(resolve=>{release=resolve}),started=new Promise(resolve=>{entered=resolve});
 let chats=0;
 agent.execute=async(task)=>{if(task.stage==='conversation'){chats++;if(chats===1){entered();await gate}return {workDir:'',summary:'收到'}}return {workDir:''}};
 w.postMessage(p.id,'第一条');const first=w.tick();await started;
 w.postMessage(p.id,'第二条');release();await first;
 assert.equal(store.messages(p.id).find(message=>message.text==='第二条').status,'queued');
 await w.tick();
 assert.equal(chats,2);
 assert.equal(store.messages(p.id).find(message=>message.text==='第二条').status,'delivered');
 assert.equal(store.get(p.id).status,'CREATED');
});
test('重启恢复运行中的任务',async t=>{
 const {w,store,p}=await setup(t);
 const job=w.start(p.id);job.status='running';store.job(job);
 const other=new Store(w.root);
 assert.equal(other.next().id,job.id);
 other.db.close();
});
test('协议把重叠的镜头时间轴自动重排为连续时间轴，不阻断制作',()=>{const a=artifact();a.scenes[0].startFrame=10;assert.equal(validateArtifact(a,'storyboard').scenes[0].startFrame,0)});
test('方案校验只强制平台下游需要的字段，其余按 Skill 原生内容兼容',()=>{
 const ok=validatePlan(plan());assert.equal(ok.schemaVersion,2);
 const missingPurpose=validatePlan({...plan(),scenes:[{id:'one',purpose:'',narration:'',visual:'x'}]});
 assert.equal(missingPurpose.scenes[0].purpose,'');
 assert.deepEqual(validatePlan({...plan(),skillSources:undefined}).skillSources,[]);
 const fixed=validatePlan({...plan(),scenes:[{id:'one'},{id:'one'}]});
 assert.equal(fixed.scenes[0].id,'one');
 assert.equal(fixed.scenes[1].id,'one-2');
 assert.equal(fixed.scenes[1].originalId,'one');
});
test('未经批准的制作任务即使进入队列也必须拒绝',async t=>{
 const {w,store,p}=await setup(t);
 w.enqueue(p,'production');await w.tick();
 assert.equal(store.get(p.id).status,'FAILED');
 assert.match(store.get(p.id).error,/尚未批准/);
});
test('未经批准的导出任务即使进入队列也必须拒绝',async t=>{
 const {w,store,p}=await setup(t);
 w.enqueue(p,'export');await w.tick();
 assert.equal(store.get(p.id).status,'FAILED');
 assert.match(store.get(p.id).error,/尚未批准/);
});
test('渲染器拒绝无效代码时不能进入审片',async t=>{
 const {w,store,p}=await setup(t);
 w.renderer.render=async()=>{throw Error('Compilation failed')};
 await toStoryboardReview(w,store,p);
 assert.equal(store.get(p.id).status,'FAILED');
 assert.equal(store.get(p.id).revisions.storyboard,undefined);
});
test('实时日志在任务结束前持久化',async t=>{
 const {w,store,p,agent}=await setup(t);
 const execute=agent.execute;
 agent.execute=async(task,ctx)=>{ctx.onLog('正在生成镜头');assert.match(store.jobs(p.id).at(-1).log,/正在生成/);return execute(task,ctx)};
 await approvePlan(w,store,p);await w.tick();
 assert.equal(store.get(p.id).status,'PRODUCTION');
});
test('Skill 原生方案缺少平台模板字段时仍可进入审核并补齐展示默认值',async t=>{
 const {w,store,p}=await setup(t,{planScenes:()=>({...plan(),schemaVersion:1,assets:undefined})});
 await toPlanReview(w,p);
 const x=store.get(p.id);
 assert.equal(x.status,'PLAN_REVIEW',x.error);
 assert.deepEqual(x.revisions.plan.plan.assets.needs,[]);
 assert.deepEqual(x.revisions.plan.plan.assets.existing,[]);
});
test('方案不因独立任务中的素材路径未进入清单而失败',async t=>{
 const {w,store,p}=await setup(t,{planScenes:()=>({...plan(),scenes:[{id:'one',purpose:'开场',narration:'示例',visual:'推进',durationSeconds:2,assets:['fake/missing.png']}]})});
 await toPlanReview(w,p);
 const x=store.get(p.id);
 assert.equal(x.status,'PLAN_REVIEW',x.error);
});
test('已有素材需求不依赖其他任务的素材清单',async t=>{
 const {w,store,p}=await setup(t,{planScenes:()=>({...plan(),assets:{existing:[],needs:[{id:'n1',kind:'image',description:'缺失的图',purpose:'开场',scenes:['one'],status:'existing',assetId:'a_notreal'}]}})});
 await toPlanReview(w,p);
 const x=store.get(p.id);
 assert.equal(x.status,'PLAN_REVIEW',x.error);
});
test('创作方案只强制素材需求 ID 与准确链接，Skill 自定义字段不阻断',()=>{
 const need={id:'n1',kind:'image',description:'参考图',purpose:'开场',scenes:['one'],status:'existing',assetId:'a_real'};
 const input={...plan(),assets:{existing:['a_real'],needs:[need]}};
 assert.equal(validateCreativePlan(input),input);
 assert.equal(validateCreativePlan({...input,assets:{existing:['a_other'],needs:[{...need,assetId:'n1'}]}}).assets.existing[0],'a_other');
 assert.equal(validateCreativePlan({...input,scenes:[{...input.scenes[0],assetRefs:[null]}]}).scenes[0].assetRefs[0],null);
 const fixed=validateCreativePlan({...input,assets:{existing:[],needs:[{...need,id:''}]}});
 assert.ok(fixed.assets.needs[0].id);
});
test('validateCreativePlan 接受 supplied 状态与补充内容，拒绝非法链接',()=>{
 const base={schemaVersion:2,understanding:{summary:'x'},style:{direction:'x'},assets:{existing:[],needs:[{id:'n1',kind:'document',description:'安装命令',purpose:'s01 演示',scenes:['s01'],status:'to_retrieve'}]},scenes:[{id:'s01',purpose:'x',narration:'',visual:'x',assetRefs:['n1']}],skillSources:['SKILL.md']};
 const supplied={...base,assets:{existing:[],needs:[{...base.assets.needs[0],status:'supplied',supplied:{text:'npm i -g foo',urls:['https://github.com/a/b'],note:'README',at:'2026-12-19T00:00:00.000Z'}}]}};
 assert.equal(validateCreativePlan(supplied),supplied);
 const unsafe=validateCreativePlan({...base,assets:{existing:[],needs:[{...base.assets.needs[0],status:'supplied',supplied:{text:'x',urls:['javascript:alert(1)','https://ok.example/a'],at:'now'}}]}});
 assert.deepEqual(unsafe.assets.needs[0].supplied.urls,['https://ok.example/a']);
 const malformed=validateCreativePlan({...base,assets:{existing:[],needs:[{...base.assets.needs[0],status:'supplied',supplied:'text'}]}});
 assert.equal(malformed.assets.needs[0].supplied,undefined);
});
test('分镜引用未登记素材或编造动效卡时记录警告，不中断制作',async t=>{
 for(const [mutation,pattern,check] of [
  [(a)=>{a.scenes[0].assets=['invented.png']},/未登记的素材/,()=>{}],
  [(a)=>{a.scenes[0].motionRefs=['made-up-card']},/未在当前 Skill 动效库检测到的配方/,(a)=>{assert.deepEqual(a.scenes[0].motionRefs,['made-up-card'])}],
 ]){
  const {w,store,p,agent}=await setup(t);
  const execute=agent.execute;
  agent.execute=async(task,ctx)=>{
   if(task.stage==='plan')return execute(task,ctx);
   const value=artifact();mutation(value);
   await mkdir(path.join(ctx.cwd,'src'),{recursive:true});await writeFile(path.join(ctx.cwd,'src/index.tsx'),'animated');await writeFile(path.join(ctx.cwd,'artifact.json'),JSON.stringify(value));
   return {workDir:ctx.cwd};
  };
  await approvePlan(w,store,p);await w.tick();
  const x=store.get(p.id);
  assert.equal(x.status,'PRODUCTION',x.error);
  const revision=x.revisions.keyframes;
  assert.match(revision.artifact.reviewWarnings.join('\n'),pattern);
  check(revision.artifact);
 }
});
test('已批准方案的哈希变化后不能继续制作',async t=>{
 const {w,store,p}=await setup(t);
 await approvePlan(w,store,p);await w.tick();
 const project=store.get(p.id);
 assert.ok(project.revisions.keyframes);
 assert.equal(store.next().stage,'storyboard');
 project.revisions.plan={...project.revisions.plan,hash:'changed'};
 store.save(project);
 await w.tick();
 assert.equal(store.get(p.id).status,'FAILED');
 assert.match(store.get(p.id).error,/方案(?:版本)?已变化/);
});
test('Skill 读取记录不完整时标注未核实但不阻断审核',async t=>{
 for(const [transcriptReads,verified] of [['SKILL.md',true],['references/other.md',false]]){
  const {w,store,p,agent}=await setup(t);
  const skillRoot=path.join(w.root,'fixture-skill');
  await mkdir(path.join(skillRoot,'references'),{recursive:true});
  await writeFile(path.join(skillRoot,'references','other.md'),'# other');
  agent.execute=async(task,{cwd,onLog})=>{
   if(task.stage==='plan'){
    onLog(JSON.stringify({type:'item.completed',item:{type:'command_execution',command:`cat ${skillRoot}/${transcriptReads}`}}));
    await writeFile(path.join(cwd,'creative-plan.json'),JSON.stringify(plan()));
   }
   return {workDir:cwd};
  };
  await toPlanReview(w,p);
  const x=store.get(p.id);
  assert.equal(x.status,'PLAN_REVIEW',x.error);
  assert.match(x.revisions.plan.evidence.readEvidence,verified?/1 项全部/:/未能核实 1 项读取/);
 }
});
test('执行器不提供读取记录时只核对文件存在并明确标注',async t=>{
 const {w,store,p}=await setup(t);
 await toPlanReview(w,p);
 const x=store.get(p.id);
 assert.equal(x.status,'PLAN_REVIEW');
 assert.equal(x.revisions.plan.evidence.readEvidence,'未记录（该执行器不提供读取记录）');
});
test('素材分析记录客观信息与 AI 推断分开，并保留关键帧',async t=>{
 const {w,store,p}=await setup(t,{planScenes:()=>({...plan(),understanding:{summary:'一段口播',assetNotes:[{path:'notes.md',note:'讲解用的提纲'}]}})});
 const uploadRoot=path.join(w.root,'uploads'),file=path.join(uploadRoot,'notes.md');
 await mkdir(uploadRoot,{recursive:true});await writeFile(file,'# 提纲\n第一段');
 const project=store.get(p.id);project.assets.push({name:'notes.md',relativePath:'notes.md',path:file,origin:'user_initial'});
 store.save(project);
 w.start(p.id);await w.tick();
 const analyzed=store.get(p.id);
 assert.equal(analyzed.status,'PLAN_REVIEW',analyzed.error);
 assert.equal(analyzed.assetManifest.schemaVersion,1);
 const record=analyzed.assetManifest.assets.find(asset=>asset.relativePath==='notes.md');
 assert.equal(record.type,'document');
 assert.equal(record.analysisStatus,'probed');
 assert.match(record.metadata.textPreview,/提纲/);
 assert.equal(record.inference.text,'讲解用的提纲');
 assert.equal(record.inference.by,'agent');
});
test('创作方案里未登记的动效卡 ID 保留原文并标注待审核',async t=>{
 const {w,store,p}=await setup(t,{planScenes:()=>({...plan(),scenes:[{id:'one',purpose:'开场',narration:'示例',visual:'推进',durationSeconds:2,motion:[{kind:'motion_recipe',id:'not-a-real-card'}]}]})});
 await toPlanReview(w,p);
 const x=store.get(p.id);
 assert.equal(x.status,'PLAN_REVIEW',x.error);
 assert.match((x.revisions.plan.plan.warnings||[]).join('\n'),/动效配方尚未在注册表核实/);
 assert.deepEqual(x.revisions.plan.plan.scenes[0].motion,[{kind:'motion_recipe',id:'not-a-real-card'}]);
});
test('创作方案引用真实存在的动效卡可以通过（来自 Skill 动效库）',async t=>{
 const {w,store,p,skill}=await setup(t,{planScenes:()=>({...plan(),scenes:[{id:'one',purpose:'开场',narration:'示例',visual:'推进',durationSeconds:2,motion:[{kind:'motion_recipe',id:'card-a'}]}]})});
 skill.motionLibrary=async()=>[{id:'card-a',name:'卡片 A',category:'测试'}];
 await toPlanReview(w,p);
 const x=store.get(p.id);
 assert.equal(x.status,'PLAN_REVIEW',x.error);
});
test('文件名重名项目由调用方决定新建版本，服务端不覆盖原工程',async t=>{
 const {w,store,p}=await setup(t);
 const second=w.create({title:'test',brief:'test',config:p.config});
 assert.notEqual(second.id,p.id);
 assert.equal(store.list().filter(project=>project.title==='test').length,2);
});
test('修改创作方案后下游审批与检查点全部失效',async t=>{
 const {w,store,p}=await setup(t);
 await toDelivery(w,store,p);
 const before=store.get(p.id);
 assert.equal(before.checkpoints.delivery.status,'pending');
 w.replan(p.id,'整体改成更快的节奏');
 const after=store.get(p.id);
 assert.equal(after.checkpoints.plan.status,'pending');
 assert.equal(after.checkpoints.keyframes,undefined);
 assert.equal(after.checkpoints.storyboard.status,'pending');
 assert.equal(after.approvals.length,0);
 assert.equal(after.revisions.keyframes,undefined);
 assert.equal(after.revisions.storyboard,undefined);
 assert.equal(store.next().stage,'plan');
});
test('旧版公共状态与旧方案在建库时迁移，不丢失既有审批',async t=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'studio-legacy-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const first=new Store(root);
 const revision={hash:'h1',artifact:{scenes:[]},plan:{schemaVersion:1,understanding:{summary:'旧'},style:{direction:'旧'},scenes:[]}};
 first.save({id:'legacy',title:'旧项目',brief:'x',status:'STORYBOARD_REVIEW',revisions:{storyboard:revision},approvals:[{stage:'storyboard',hash:'h1',at:new Date().toISOString()}],checkpoints:{},config:{},assets:[]});
 first.db.close();
 // Re-opening runs the one-time migration.
 const second=new Store(root);t.after(()=>second.db.close());
 const legacy=second.get('legacy');
 assert.equal(legacy.status,'PRODUCTION');
 assert.equal(legacy.checkpoints.plan.status,'pending');
 assert.equal(legacy.checkpoints.storyboard.status,'approved');
 assert.equal(legacy.checkpoints.storyboard.approvedHash,'h1');
 assert.equal(legacy.approvals.length,1);
 assert.equal(legacy.history.at(-1).migratedFrom,'STORYBOARD_REVIEW');
});

test('成片阶段新增画面要求或素材必须回到关键帧与分镜重新审批',async t=>{
 const {w,store,p}=await setup(t);
 await toDelivery(w,store,p);
 assert.equal(store.get(p.id).status,'DELIVERY_REVIEW');
 w.revise(p.id,'production','补充画面',{sceneId:'one',visualNotes:'画面需要展示口播未提到的图表'});
 const x=store.get(p.id);
 assert.equal(x.status,'PRODUCTION',x.error);
 assert.equal(x.checkpoints.keyframes,undefined);
 assert.equal(x.checkpoints.storyboard.status,'pending');
 assert.equal(x.approvals.some(entry=>entry.stage==='keyframes'||entry.stage==='storyboard'||entry.stage==='production'),false);
 assert.equal(x.revisions.storyboard,undefined);
 assert.equal(x.revisions.production,undefined);
});
test('删除项目级联清理关联记录并拒绝仍有活动任务的项目',async t=>{
 const {w,store,p}=await setup(t);
 await toPlanReview(w,p);
 store.message({id:'m1',projectId:p.id,role:'user',text:'你好'});
 const x=store.get(p.id);
 w.approve(p.id,'plan',x.revisions.plan.hash);
 await assert.rejects(()=>w.remove(p.id),/活动任务/);
 await w.tick();await w.tick();
 await w.remove(p.id);
 assert.equal(store.list().length,0);
 assert.equal(store.jobs(p.id).length,0);
 assert.equal(store.messages(p.id).length,0);
 assert.throws(()=>store.get(p.id),/项目不存在/);
});

test('创建项目保存所选模板与参考图片，规划任务能看到模板并拿到参考图文件',async t=>{
 const {w,store,p,agent}=await setup(t);
 const uploadRoot=path.join(w.root,'uploads');await mkdir(path.join(uploadRoot,'style-references/ref1'),{recursive:true});
 const referenceFile=path.join(uploadRoot,'style-references/ref1/ref.png');await writeFile(referenceFile,'fake-png');
 const created=w.create({
  title:'template',brief:'风格参考',config:p.config,
  references:[{name:'ref.png',relativePath:'style-references/ref1/ref.png',path:referenceFile}],
  template:{skill:'alternative',card:{id:'c1',name:'卡片一',category:'标题',description:'说明'},theme:{id:'t1',name:'主题一',colors:{page:'#ffffff',accent:'#ff0000',bad:'javascript:x'}}},
 });
 const saved=store.get(created.id);
 assert.equal(saved.styleReferences.length,1);
 assert.equal(saved.template.card.id,'c1');
 assert.deepEqual(saved.template.theme.colors,{page:'#ffffff',accent:'#ff0000'});
 let received;
 const execute=agent.execute;
 agent.execute=async(task,ctx)=>{received={task,cwd:ctx.cwd};return execute(task,ctx)};
 w.start(created.id);await w.tick();await w.tick();
 assert.equal(received.task.template.skill,'alternative');
 assert.equal(received.task.styleReferences[0].path,'public/assets/style-references/ref1/ref.png');
 assert.equal(await readFile(path.join(received.cwd,'public/assets/style-references/ref1/ref.png'),'utf8'),'fake-png');
});

test('高清导出只做校验和渲染，不调用任何 AI 执行器',async t=>{
 const {w,store,p,agent}=await setup(t);
 await toDelivery(w,store,p);
 const delivered=store.get(p.id);
 let calls=0;
 agent.execute=async()=>{calls++;throw new Error('导出不应调用 AI 执行器')};
 const renders=[];
 const original=w.renderer.render;
 w.renderer.render=async(cwd,a,output,quality)=>{renders.push(quality);return original(cwd,a,output,quality)};
 w.approve(p.id,'production',delivered.revisions.production.hash);
 await w.tick();
 const x=store.get(p.id);
 assert.equal(x.status,'COMPLETED',x.error);
 assert.equal(calls,0);
 assert.deepEqual(renders,['final']);
 assert.ok(x.outputJob);
 const job=store.jobs(p.id).find(j=>j.stage==='export');
 assert.match(job.log,/只做校验与渲染，不调用 AI/);
 assert.match(job.log,/output\/final\.mp4/);
});

test('画幅与项目比例不同只提示不阻断，界面仍可审核',async t=>{
 const {w,store,p}=await setup(t);
 const project=store.get(p.id);project.aspect='16:9';store.save(project);
 await approvePlan(w,store,p);await w.tick();await w.tick();
 const x=store.get(p.id);
 assert.equal(x.status,'PRODUCTION',x.error);
 const warnings=x.revisions.keyframes?.artifact?.reviewWarnings||[];
 assert.ok(warnings.some(item=>/画幅/.test(item)),warnings.join('\n'));
 const revision=x.revisions.storyboard||x.revisions.keyframes;
 assert.ok(revision);
 assert.doesNotThrow(()=>w.approve(p.id,'storyboard',revision.hash));
});
test('占位镜头与旧预览信息不再阻止用户批准成片',async t=>{
 const {w,store,p}=await setup(t);
 await toDelivery(w,store,p);
 const project=store.get(p.id);
 project.revisions.production.artifact.placeholderScenes=['one'];
 project.revisions.production.previewStale=true;
 store.save(project);
 const hash=project.revisions.production.hash;
 assert.doesNotThrow(()=>w.approve(p.id,'production',hash));
 assert.equal(store.get(p.id).approvals.some(item=>item.stage==='production'),true);
});
test('方案缺少镜头时仍可进入方案审核，由用户决定是否返修',async t=>{
 const {w,store,p}=await setup(t,{planScenes:()=>({...plan(),scenes:[]})});
 await toPlanReview(w,p);
 const x=store.get(p.id);
 assert.equal(x.status,'PLAN_REVIEW',x.error);
 assert.equal(x.revisions.plan.plan.scenes.length,0);
});
test('同一阶段失败后可以连续重试，不再被平台重试上限卡住',async t=>{
 const {w,store,p,agent}=await setup(t);
 const original=agent.execute;
 agent.execute=async()=>{throw new Error('temporary failure')};
 await toPlanReview(w,p);
 const failed=store.get(p.id);assert.equal(failed.status,'FAILED');
 for(let i=0;i<3;i++){w.retry(p.id);await w.tick();assert.equal(store.get(p.id).status,'FAILED')}
 agent.execute=original;
 w.retry(p.id);await w.tick();await w.tick();
 assert.equal(store.get(p.id).status,'PLAN_REVIEW',store.get(p.id).error);
});

test('实时 HTML 候选不能掩盖 collector 正式收集失败，也不能晋升为可审批成片',async t=>{
 const {w,store,p,agent}=await setup(t);
 await approveStoryboard(w,store,p);
 const execute=agent.execute;
 agent.execute=async(task,ctx)=>{
  if(task.stage!=='production')return execute(task,ctx);
  await writeFile(path.join(ctx.cwd,'candidate.html'),'<html><body>真实但未登记完整工程的预览</body></html>');
  await writeFile(path.join(ctx.cwd,'studio-artifacts.json'),JSON.stringify({html:'candidate.html',storyboard:'../not-allowed.json'}));
  return {workDir:ctx.cwd};
 };
 await w.tick();
 const latest=store.get(p.id),productionJob=store.jobs(p.id).find(job=>job.stage==='production');
 assert.equal(latest.status,'FAILED',latest.error);
 assert.ok(productionJob.livePreview,'应保留可查看的实时候选，而不是伪造正式版本');
 assert.equal(latest.revisions.production,undefined);
 assert.equal(latest.approvals.some(entry=>entry.stage==='production'),false);
 assert.equal(store.next(),undefined);
});

test('V2 审批输入绑定实际工程摘要，hashInput 与清单/sourceDigest 不一致时禁止高清导出',async t=>{
 const {w,store,p}=await setup(t);
 await toDelivery(w,store,p);
 const project=store.get(p.id),revision=project.revisions.production;
 const {revisionHashV2}=await import('../apps/server/src/workflow/revision-hash.ts');
 assert.equal(revision.hashVersion,2);
 revision.hashInput.sourceDigest='bad-digest';
 revision.hash=revisionHashV2(revision.hashInput);
 store.save(project);
 let renderedFinal=false;
 const render=w.renderer.render;
 w.renderer.render=async(...args)=>{if(args[3]==='final')renderedFinal=true;return render(...args)};
 try{w.approve(p.id,'production',revision.hash)}catch(error){assert.match(String(error),/摘要|哈希|版本|发生变化|审核/)}
 await w.tick();
 assert.equal(renderedFinal,false);
 const latest=store.get(p.id);
 assert.notEqual(latest.status,'COMPLETED');
 assert.equal(latest.outputJob,undefined);
});

test('只有已验证且绑定当前 job 的网页预览才能明确确认仅预览交付，并且不排高清导出',async t=>{
 const {w,store,p}=await setup(t);
 await toDelivery(w,store,p);
 const project=store.get(p.id),revision=project.revisions.production;
 const projectDir=w.projectDirFor(project),cwd=path.join(projectDir,'html-delivery');await mkdir(cwd,{recursive:true});
 await writeFile(path.join(cwd,'index.html'),'<html><body><h1>真实网页演示</h1><div style="width:160px;height:90px;background:green"></div></body></html>');
 await writeFile(path.join(cwd,'studio-artifacts.json'),JSON.stringify({engine:'html',html:'index.html',width:320,height:180,fps:12,durationSeconds:2}));
 const {startPreviewServer}=await import('../apps/server/src/artifacts/preview-server.ts');
 const previewServer=await startPreviewServer({resolveSnapshot:()=>path.join(projectDir,'.studio','live-previews',revision.jobId)});t.after(()=>previewServer.close());
 const {publishFinalPreview,previewMatchesManifest}=await import('../apps/server/src/artifacts/live-preview.ts');
 const {sourceDigestOf,previewDigestOf,revisionHashV2}=await import('../apps/server/src/workflow/revision-hash.ts');
 const currentJob=store.jobs(p.id).find(job=>job.id===revision.jobId);
 const live=await publishFinalPreview({ctx:{previewServer},project,job:currentJob,cwd,projectDir});
 assert.equal(live.verified,true,'合法网页演示必须真实浏览器核验');
 const manifest=await new IndexedArtifactAdapter().collect(cwd,'production',{preview:live});
 assert.equal(manifest.engine,'html');assert.equal(previewMatchesManifest(live,manifest),true);
 Object.assign(revision,{cwd,artifact:{...manifest.storyboard,renderEngine:'html'},artifactManifest:manifest,exportable:false,previewOnly:true,reviewVerified:true,quality:null});
 revision.hashInput={...revision.hashInput,sourceDigest:sourceDigestOf(manifest),previewDigest:previewDigestOf(live),mediaConfig:{fps:manifest.storyboard.fps,width:manifest.storyboard.width,height:manifest.storyboard.height}};
 revision.sourceDigest=revision.hashInput.sourceDigest;revision.previewDigest=revision.hashInput.previewDigest;revision.hash=revisionHashV2(revision.hashInput);
 revision.livePreview={...live,verified:false};
 store.save(project);
 assert.throws(()=>w.approve(p.id,'production',revision.hash,{confirmPreviewOnly:true}));
 revision.livePreview={...live,snapshotJobId:'wrong-job'};
 store.save(project);
 assert.throws(()=>w.approve(p.id,'production',revision.hash,{confirmPreviewOnly:true}));
 revision.livePreview={...live,stale:true};store.save(project);
 assert.throws(()=>w.approve(p.id,'production',revision.hash,{confirmPreviewOnly:true}),/核验/);
 revision.livePreview=live;store.save(project);
 currentJob.livePreview={...live,stale:true};store.job(currentJob);
 assert.throws(()=>w.approve(p.id,'production',revision.hash,{confirmPreviewOnly:true}),/核验/);
 currentJob.livePreview=live;store.job(currentJob);
 assert.throws(()=>w.approve(p.id,'production',revision.hash),/仅交付|导出|预览/);
 w.approve(p.id,'production',revision.hash,{confirmPreviewOnly:true});
 const delivered=store.get(p.id);
 assert.equal(delivered.status,'COMPLETED');
 assert.equal(delivered.checkpoints.delivery.status,'approved');
 assert.equal(delivered.approvals.some(entry=>entry.stage==='production'&&entry.hash===revision.hash),true);
 assert.equal(delivered.outputJob,undefined);
 assert.equal(store.jobs(p.id).some(job=>job.stage==='export'),false);
});

test('正式成片不能使用上一有效快照审批新版本，除非有当前已核验审核媒体',async t=>{
 const {w,store,p}=await setup(t);
 await toDelivery(w,store,p);
 const project=store.get(p.id),revision=project.revisions.production;
 revision.livePreview={kind:'nmt',verified:true,stale:true,snapshotJobId:revision.jobId,contentHash:'old-content'};
 const currentReviewVideo=revision.quality.currentReviewVideo;delete revision.quality.currentReviewVideo;
 store.save(project);
 assert.throws(()=>w.approve(p.id,'production',revision.hash),/上一有效预览|核验/);
 const latest=store.get(p.id);
 assert.equal(latest.checkpoints.delivery.status,'pending');
 assert.equal(latest.approvals.some(entry=>entry.stage==='production'),false);
 assert.equal(store.jobs(p.id).some(job=>job.stage==='export'),false);
 latest.revisions.production.quality.currentReviewVideo=currentReviewVideo;
 store.save(latest);
 w.approve(p.id,'production',revision.hash);
 assert.equal(store.get(p.id).checkpoints.delivery.status,'approved','当前独立核验视频允许审批，即使旧播放器快照过期');
 assert.equal(store.next()?.stage,'export');
});
