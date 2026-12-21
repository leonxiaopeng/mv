import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {Store} from '../apps/server/src/database/store.ts';
import {Workflow} from '../apps/server/src/workflow/machine.ts';
import {IndexedArtifactAdapter} from '../apps/server/src/artifacts/collector.ts';
import {validateArtifact,validatePlan} from '../packages/shared/src/contracts.ts';

const plan=()=>({schemaVersion:2,understanding:{summary:'口播与素材'},style:{direction:'推进'},assets:{existing:[],needs:[]},scenes:[{id:'one',purpose:'开场',narration:'示例',visual:'推进',durationSeconds:2}],skillSources:['SKILL.md']});
const artifact=()=>({schemaVersion:1,fps:30,width:1080,height:1920,entry:'src/index.tsx',compositionId:'Video',scenes:[{id:'one',startFrame:0,durationFrames:60,narration:'示例',design:'推进',assets:[],implementation:{engine:'remotion',componentId:'One'}}]});

async function setup(t,{execute,prepareTask}={}){
 const root=await mkdtemp(path.join(os.tmpdir(),'studio-session-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const store=new Store(root);t.after(()=>store.db.close());
 const calls=[];
 const agent={id:'replacement',check:async()=>{},execute:async(task,ctx)=>{
  calls.push({stage:task.stage,sessionId:task.sessionId,prompt:ctx.prompt});
  if(execute)return execute(task,ctx);
  if(task.stage==='plan')await writeFile(path.join(ctx.cwd,'creative-plan.json'),JSON.stringify(plan()));
  else{await mkdir(path.join(ctx.cwd,'src'),{recursive:true});await writeFile(path.join(ctx.cwd,'src/index.tsx'),'animated');await writeFile(path.join(ctx.cwd,'artifact.json'),JSON.stringify(artifact()))}
  return {workDir:ctx.cwd,sessionId:`session-${task.stage}`};
 }};
 const skillRoot=path.join(root,'fixture-skill');await mkdir(skillRoot,{recursive:true});await writeFile(path.join(skillRoot,'SKILL.md'),'# fixture skill');
 const skill={id:'alternative',check:async()=>{},prepareTask:prepareTask||(async(task)=>`FULL_RULES for ${task.stage}`),validateOutput:validateArtifact,validatePlan,readDirs:async()=>[skillRoot]};
 const renderer={check:async()=>{},render:async(cwd,a,output)=>{await mkdir(path.dirname(output),{recursive:true});await writeFile(output,'test-only')}};
 const w=new Workflow({store,root,uploadsRoot:path.join(root,'uploads'),agents:{replacement:agent},skills:{alternative:skill},artifacts:{indexed:new IndexedArtifactAdapter()},renderer});
 const config=Object.fromEntries(['plan','keyframes','storyboard','production'].map(stage=>[stage,{agent:'replacement',skill:'alternative',artifact:'indexed'}]));
 const p=w.create({aspect:'9:16',title:'session',brief:'session',config});
 return {w,store,p,calls,root};
}

test('同一 Agent/Skill 的连续阶段恢复同一会话，后续阶段发送阶段切换短消息而不是重灌规则',async t=>{
 const {w,store,p,calls}=await setup(t);
 w.start(p.id);await w.tick();await w.tick();
 let x=store.get(p.id);
 assert.equal(x.status,'PLAN_REVIEW',x.error);
 assert.equal(x.agentSession.sessionId,'session-plan');
 assert.equal(calls[0].sessionId,undefined);
 assert.match(calls[0].prompt,/FULL_RULES/);
 w.approve(p.id,'plan',x.revisions.plan.hash);
 await w.tick();await w.tick();
 x=store.get(p.id);
 assert.equal(x.status,'PRODUCTION',x.error);
 const keyframes=calls.find(call=>call.stage==='keyframes');
 assert.equal(keyframes.sessionId,'session-plan');
 assert.match(keyframes.prompt,/继续当前项目会话/);
 assert.doesNotMatch(keyframes.prompt,/FULL_RULES/);
 const storyboard=calls.find(call=>call.stage==='storyboard');
 assert.equal(storyboard.sessionId,'session-keyframes');
 assert.match(storyboard.prompt,/继续当前项目会话/);
 assert.doesNotMatch(storyboard.prompt,/FULL_RULES/);
 assert.equal(x.agentSession.sessionId,'session-storyboard');
 w.approve(p.id,'storyboard',x.revisions.storyboard.hash);
 await w.tick();
 x=store.get(p.id);
 assert.equal(x.status,'DELIVERY_REVIEW',x.error);
 const production=calls.find(call=>call.stage==='production');
 assert.equal(production.sessionId,'session-storyboard');
 assert.match(production.prompt,/继续当前项目会话/);
 assert.doesNotMatch(production.prompt,/FULL_RULES/);
});

test('非超时错误也保存 session，重试续用同一会话而不是从头开始',async t=>{
 let attempts=0;
 const {w,store,p,calls}=await setup(t,{execute:async(task,{cwd,onSession})=>{
  if(task.stage==='plan'){
   onSession?.('live-session');
   attempts++;
   if(attempts===1){const error=Object.assign(new Error('api_error_status 502'),{sessionId:'live-session'});throw error}
   await writeFile(path.join(cwd,'creative-plan.json'),JSON.stringify(plan()));
   return {workDir:cwd};
  }
  return {workDir:cwd};
 }});
 w.start(p.id);await w.tick();await w.tick();
 let x=store.get(p.id);
 assert.equal(x.status,'FAILED');
 const failed=store.jobs(p.id).find(job=>job.status==='failed');
 assert.equal(failed.resumeSessionId,'live-session');
 assert.equal(failed.sessionId,'live-session');
 w.retry(p.id);
 await w.tick();
 x=store.get(p.id);
 assert.equal(x.status,'PLAN_REVIEW',x.error);
 const retried=calls.at(-1);
 assert.equal(retried.sessionId,'live-session');
 assert.match(retried.prompt,/继续当前项目会话/);
 assert.doesNotMatch(retried.prompt,/FULL_RULES/);
});

test('comp 渲染失败保留检查点，重试不调用 AI 并续渲完整帧',async t=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'studio-render-retry-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const store=new Store(root);t.after(()=>store.db.close());
 const calls=[];const renderCalls=[];
 const onetakePlan={schemaVersion:2,understanding:{summary:'短片'},style:{direction:'一镜到底'},assets:{existing:[],needs:[]},scenes:[{id:'b1',purpose:'开场',narration:'',visual:'点变成字',durationSeconds:3}],skillSources:['SKILL.md']};
 const compArtifact={schemaVersion:1,fps:30,width:1920,height:1080,scenes:[{id:'b1',startFrame:0,durationFrames:90,narration:'',design:'点变成标题',assets:[]}]};
 const agent={id:'replacement',check:async()=>{},execute:async(task,{cwd})=>{
  calls.push(task.stage);
  if(task.stage==='plan'){await writeFile(path.join(cwd,'creative-plan.json'),JSON.stringify(onetakePlan))}
  else{await mkdir(path.join(cwd,'skills_producer/comp'),{recursive:true});await writeFile(path.join(cwd,'storyboard.json'),JSON.stringify(compArtifact));await writeFile(path.join(cwd,'skills_producer/comp/comp.html'),'<html></html>');await writeFile(path.join(cwd,'studio-artifacts.json'),JSON.stringify({engine:'comp',storyboard:'storyboard.json',comp:'skills_producer/comp/comp.html'}))}
  return {workDir:cwd,sessionId:`session-${task.stage}`};
 }};
 const skillRoot=path.join(root,'fixture-skill');await mkdir(skillRoot,{recursive:true});await writeFile(path.join(skillRoot,'SKILL.md'),'# fixture skill');
 const prompts=[];
 const manifest={id:'onetake',name:'onetake',version:'test',fingerprint:'test',root:skillRoot,capabilities:Object.fromEntries(['workflow','visual_design','storyboard','motion_recipes','sound_design','asset_guidance','sound_sourcing','native_editor'].map(key=>[key,{available:['workflow','visual_design','storyboard','motion_recipes'].includes(key),sources:['SKILL.md'],detail:'fixture'}])),resources:[],phases:[],checkpoints:[]};
 const skill={id:'onetake',check:async()=>{},describe:async()=>manifest,prepareTask:async(task)=>{prompts.push(task.stage);return `FULL_RULES for ${task.stage}`},validateOutput:validateArtifact,validatePlan,readDirs:async()=>[skillRoot],compRenderer:async()=>({python:'python3',script:path.join(skillRoot,'scripts/render.py')})};
 const renderer={check:async()=>{},render:async(cwd,a,output,quality,options)=>{
  renderCalls.push({quality,resumeFrames:options?.resumeFrames,hasCheckpoint:Boolean(options?.manifest)});
  if(renderCalls.length===1){const error=new Error('comp 渲染失败：无新进展超过 15 分钟已中止（渲染进度 30/90 帧（完整帧已保留））');error.renderRetryable=true;error.renderRenderDir='x';throw error}
  await mkdir(path.dirname(output),{recursive:true});await writeFile(output,'test-only');
 }};
 const w=new Workflow({store,root,uploadsRoot:path.join(root,'uploads'),agents:{replacement:agent},skills:{onetake:skill},artifacts:{indexed:new IndexedArtifactAdapter()},renderer});
 const p=w.create({aspect:'16:9',title:'onetake',brief:'做一个发布短片',preset:'onetake-complete',config:{plan:{agent:'replacement',skill:'onetake',artifact:'indexed'},storyboard:{agent:'replacement',skill:'onetake',artifact:'indexed'},production:{agent:'replacement',skill:'onetake',artifact:'indexed'}}});
 w.start(p.id);await w.tick();await w.tick();
 let x=store.get(p.id);
 w.approve(p.id,'plan',x.revisions.plan.hash);await w.tick();
 x=store.get(p.id);
 assert.equal(x.status,'FAILED');
 assert.match(x.error,/无新进展/);
 const failed=store.jobs(p.id).find(job=>job.status==='failed');
 assert.equal(failed.renderRetryable,true);
 assert.equal(failed.renderCheckpoint.engine,'comp');
 const callsBefore=calls.length;
 w.retry(p.id);await w.tick();
 x=store.get(p.id);
 assert.equal(x.status,'DELIVERY_REVIEW',x.error);
 assert.equal(calls.length,callsBefore,'续渲不得重新调用 AI');
 assert.equal(renderCalls.length,2);
 assert.equal(renderCalls[1].quality,'preview');
 assert.ok(renderCalls[1].hasCheckpoint);
 assert.deepEqual(prompts,['plan'],'连续会话与续渲无需生成整套任务书');
});
