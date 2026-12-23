import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeAgentEffort,agentEfforts} from '../packages/shared/src/contracts.ts';

test('思考程度只接受 low/medium/high/xhigh/max 或留空',()=>{
 assert.deepEqual([...agentEfforts],['low','medium','high','xhigh','max']);
 for(const value of [undefined,null,'','  '])assert.equal(normalizeAgentEffort(value),null);
 assert.equal(normalizeAgentEffort(' LOW '),'low');
 assert.equal(normalizeAgentEffort('xhigh'),'xhigh');
 assert.throws(()=>normalizeAgentEffort('ultra'),/无效的思考程度/);
 assert.throws(()=>normalizeAgentEffort('persistent'),/无效的思考程度/);
});

import {mkdtemp,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {Store} from '../apps/server/src/database/store.ts';
import {Workflow} from '../apps/server/src/workflow/machine.ts';
import {effectiveCreationConfig} from '../apps/server/src/workflow/creative-context.ts';
import {updateCreationSettings} from '../apps/server/src/workflow/project-ops.ts';

async function workflowFixture(t){
 const root=await mkdtemp(path.join(os.tmpdir(),'studio-effort-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const store=new Store(root);t.after(()=>store.db.close());
 const agent={id:'fake',check:async()=>{},execute:async()=>({})};
 const artifact={collect:async()=>{}};
 const w=new Workflow({store,root,uploadsRoot:path.join(root,'uploads'),agents:{fake:agent},skills:{},artifacts:{indexed:artifact},renderer:{}});
 return {root,store,w};
}

test('创建项目允许选择思考程度，非法值明确报错',async t=>{
 const {w}=await workflowFixture(t);
 const base={title:'effort',brief:'测试',assets:[],preset:'custom'};
 const created=w.create({...base,config:{creation:{agent:'fake',artifact:'indexed',skillIds:[],effort:'low'}}});
 assert.equal(created.config.creation.effort,'low');
 const blank=w.create({title:'effort2',brief:'测试',assets:[],preset:'custom',config:{creation:{agent:'fake',artifact:'indexed',skillIds:[]}}});
 assert.equal(blank.config.creation.effort,null);
 assert.throws(()=>w.create({title:'effort3',brief:'测试',assets:[],preset:'custom',config:{creation:{agent:'fake',artifact:'indexed',skillIds:[],effort:'ultra'}}}),/无效的思考程度/);
});

test('已有项目可修改思考程度，运行中任务阻止修改，legacy 配置兼容读取',async t=>{
 const {w,store}=await workflowFixture(t);
 const p=w.create({title:'change',brief:'测试',assets:[],preset:'custom',config:{creation:{agent:'fake',artifact:'indexed',skillIds:[]}}});
 const updated=w.updateCreationSettings(p.id,{effort:'medium'});
 assert.equal(updated.creation.effort,'medium');
 assert.equal(effectiveCreationConfig(store.get(p.id)).effort,'medium');
 const cleared=w.updateCreationSettings(p.id,{effort:''});
 assert.equal(cleared.creation.effort,null);
 assert.throws(()=>w.updateCreationSettings(p.id,{effort:'bogus'}),/无效的思考程度/);
 store.job({id:'j1',project:p.id,stage:'plan',status:'running',createdAt:new Date().toISOString()});
 assert.throws(()=>w.updateCreationSettings(p.id,{effort:'low'}),/已有任务正在执行/);
 const legacy={id:'legacy',status:'X',config:{legacyStageOverrides:true,creation:{agent:'fake',artifact:'indexed',skillIds:[]},plan:{agent:'fake',artifact:'indexed',effort:'low'}}};
 assert.equal(effectiveCreationConfig(legacy).effort,'low');
 assert.equal(effectiveCreationConfig({id:'old',config:{creation:{agent:'fake'}}}).effort,null);
});

import {claudeEffortArgs} from '../apps/server/src/agents/claude-runner.ts';

test('Claude 参数仅在设置档位时追加 --effort',()=>{
 assert.deepEqual(claudeEffortArgs('low'),['--effort','low']);
 assert.deepEqual(claudeEffortArgs('xhigh'),['--effort','xhigh']);
 assert.deepEqual(claudeEffortArgs(null),[]);
 assert.deepEqual(claudeEffortArgs(''),[]);
 assert.deepEqual(claudeEffortArgs(undefined),[]);
});

test('Codex turn/start 带思考程度，未设置时不带该字段',async()=>{
 const {CodexAppServerClient}=await import('../apps/server/src/agents/codex-app-server.ts');
 const writes=[];
 const c=new CodexAppServerClient({});
 c.bind(chunk=>writes.push(JSON.parse(chunk)));
 c.start({prompt:'hi',cwd:'/w',effort:'medium'});
 c.line(JSON.stringify({id:writes[0].id,result:{}}));
 c.line(JSON.stringify({id:writes[2].id,result:{thread:{id:'th1'}}}));
 const turn=writes.find(w=>w.method==='turn/start');
 assert.equal(turn.params.effort,'medium');
 const writes2=[];
 const c2=new CodexAppServerClient({});
 c2.bind(chunk=>writes2.push(JSON.parse(chunk)));
 c2.start({prompt:'hi',cwd:'/w'});
 c2.line(JSON.stringify({id:writes2[0].id,result:{}}));
 c2.line(JSON.stringify({id:writes2[2].id,result:{thread:{id:'th2'}}}));
 const turn2=writes2.find(w=>w.method==='turn/start');
 assert.equal('effort' in turn2.params,false);
});

test('任务携带思考程度，切换后不恢复旧会话，未切换时沿用',async t=>{
 const {w,store}=await workflowFixture(t);
 const fs=await import('node:fs/promises');
 const calls=[];
 w.agents.fake.execute=async(task,ctx)=>{
  calls.push({stage:task.stage,effort:task.effort,sessionId:task.sessionId});
  if(calls.length===1){
   const error=Object.assign(new Error('api 502'),{sessionId:'sess-old'});
   throw error;
  }
  await fs.writeFile(path.join(ctx.cwd,'creative-plan.json'),JSON.stringify({schemaVersion:2,understanding:{summary:'s'},style:{direction:'d'},assets:{existing:[],needs:[]},scenes:[{id:'one',purpose:'p',narration:'',visual:'v',durationSeconds:2}],skillSources:[]}));
  return {workDir:ctx.cwd,sessionId:'sess-new'};
 };
 const p=w.create({title:'effort-run',brief:'测试',assets:[],preset:'custom',config:{creation:{agent:'fake',artifact:'indexed',skillIds:[],effort:'high'}}});
 w.start(p.id);
 await w.tick();await w.tick();
 assert.equal(store.get(p.id).status,'FAILED');
 assert.equal(calls[0].effort,'high');
 assert.equal(calls[0].sessionId,undefined);
 // 未改变 effort：重试恢复旧会话
 w.retry(p.id);
 await w.tick();await w.tick();
 assert.equal(calls[1].effort,'high');
 assert.equal(calls[1].sessionId,'sess-old');
});

test('切换思考程度后重试不沿用旧会话',async t=>{
 const {w,store}=await workflowFixture(t);
 const fs=await import('node:fs/promises');
 const calls=[];
 w.agents.fake.execute=async(task,ctx)=>{
  calls.push({effort:task.effort,sessionId:task.sessionId});
  if(calls.length===1)throw Object.assign(new Error('api 502'),{sessionId:'sess-old'});
  await fs.writeFile(path.join(ctx.cwd,'creative-plan.json'),JSON.stringify({schemaVersion:2,understanding:{summary:'s'},style:{direction:'d'},assets:{existing:[],needs:[]},scenes:[{id:'one',purpose:'p',narration:'',visual:'v',durationSeconds:2}],skillSources:[]}));
  return {workDir:ctx.cwd,sessionId:'sess-new'};
 };
 const p=w.create({title:'effort-switch',brief:'测试',assets:[],preset:'custom',config:{creation:{agent:'fake',artifact:'indexed',skillIds:[],effort:'high'}}});
 w.start(p.id);
 await w.tick();await w.tick();
 assert.equal(store.get(p.id).status,'FAILED');
 w.updateCreationSettings(p.id,{effort:'low'});
 w.retry(p.id);
 await w.tick();await w.tick();
 assert.equal(calls[1].effort,'low');
 assert.equal(calls[1].sessionId,undefined);
});

test('执行器与思考程度可在项目内修改，切换执行器时清除旧模型且拒绝未知执行器',async t=>{
 const {w,store}=await workflowFixture(t);
 const p=w.create({title:'switch-agent',brief:'测试',assets:[],preset:'custom',config:{creation:{agent:'fake',artifact:'indexed',skillIds:[],model:'old-model'}}});
 w.agents.other={id:'other',check:async()=>{},execute:async()=>({})};
 const switched=w.updateCreationSettings(p.id,{agent:'other'});
 assert.equal(switched.creation.agent,'other');
 assert.equal(switched.creation.model,null);
 assert.equal(effectiveCreationConfig(store.get(p.id)).agent,'other');
 assert.throws(()=>w.updateCreationSettings(p.id,{agent:'missing'}),/未知执行器/);
 const same=w.updateCreationSettings(p.id,{model:'m2'});
 assert.equal(same.creation.model,'m2');
 assert.equal(w.updateCreationSettings(p.id,{agent:'other'}).creation.model,'m2');
});

test('创建页提供执行器与思考程度，项目页在对话输入框里修改并通过 creation/settings 保存',async()=>{
 const {readFile}=await import('node:fs/promises');
 const create=await readFile(new URL('../apps/web/src/pages/CreateProject.tsx',import.meta.url),'utf8');
 assert.match(create,/name="effort"/);
 assert.match(create,/effort:effortValue\|\|null/);
 const review=await readFile(new URL('../apps/web/src/pages/ProjectReview.tsx',import.meta.url),'utf8');
 assert.match(review,/creation\/settings/);
 assert.match(review,/agents=\{/);
 const composer=await readFile(new URL('../apps/web/src/components/conversation/Composer.tsx',import.meta.url),'utf8');
 assert.match(composer,/执行器/);
 assert.match(composer,/思考强度/);
 assert.match(composer,/模型/);
});
