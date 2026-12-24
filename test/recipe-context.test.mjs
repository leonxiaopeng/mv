import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm,access} from 'node:fs/promises';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
const execFileAsync=promisify(execFile);
import os from 'node:os';import path from 'node:path';
import {Store} from '../apps/server/src/database/store.ts';
import {Workflow} from '../apps/server/src/workflow/machine.ts';
import {IndexedArtifactAdapter} from '../apps/server/src/artifacts/collector.ts';
import {buildCreativePrompt} from '../apps/server/src/workflow/creative-context.ts';
const script=()=>({source:'用户要求',format:'script',paragraphs:[{id:'p1',narration:'开场',startSeconds:0,endSeconds:1,sceneId:'s1',visualIntent:'标题'}]});
async function setup(t,createInput){
 const root=await mkdtemp(path.join(os.tmpdir(),'recipe-ctx-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const store=new Store(root);t.after(()=>store.db.close());
 const seen=[];
 const agent={id:'replacement',check:async()=>{},execute:async(task,{cwd,prompt})=>{
  seen.push({task:JSON.parse(JSON.stringify(task)),prompt,cwd});
  if(task.stage==='plan')await writeFile(path.join(cwd,'creative-script.json'),JSON.stringify(script()));
  return {workDir:cwd,summary:'完毕'};
 }};
 const renderer={check:async()=>{},render:async()=>{}};
 const w=new Workflow({store,root,uploadsRoot:path.join(root,'uploads'),agents:{replacement:agent},artifacts:{indexed:new IndexedArtifactAdapter()},renderer});
 const p=w.create(createInput);
 return {w,store,p,seen};
}
test('recipe 项目冻结标记、写 BRIEF/check-input/studio.mjs、提示词先读 BRIEF',async t=>{
 const {w,store,p,seen}=await setup(t,{title:'演示',brief:'做一个开场',aspect:'9:16',preset:'custom',config:{creation:{agent:'replacement',artifact:'indexed'}}});
 assert.equal(store.get(p.id).recipe,'builtin-nodes');
 w.start(p.id);await w.tick();await w.tick();
 const x=store.get(p.id);assert.equal(x.status,'PLAN_REVIEW',x.error);
 const cwd=w.projectDirFor(x);
 const ctxDir=path.join(cwd,'skills_producer','context');
 const brief=await readFile(path.join(ctxDir,'BRIEF.md'),'utf8');
 assert.match(brief,/演示/);assert.match(brief,/做一个开场/);assert.match(brief,/9:16/);
 const input=JSON.parse(await readFile(path.join(ctxDir,'check-input.json'),'utf8'));
 assert.equal(input.stage,'plan');assert.equal(input.aspect,'9:16');assert.ok(Array.isArray(input.motionCardIds));
 const cli=await readFile(path.join(ctxDir,'studio.mjs'),'utf8');
 assert.match(cli,/studio-check\.ts/);
 assert.equal(seen[0].task.briefFile,'skills_producer/context/BRIEF.md');
 assert.equal(seen[0].task.tools.studio,'skills_producer/context/studio.mjs');
 assert.match(seen[0].prompt,/BRIEF\.md/);assert.match(seen[0].prompt,/studio\.mjs/);assert.match(seen[0].prompt,/导演脚本|Markdown 表格/);
 await access(path.join(ctxDir,'studio.mjs'));
 await writeFile(path.join(ctxDir,'task.json'),JSON.stringify({id:'job-x'}));
 await execFileAsync(process.execPath,[path.join(ctxDir,'studio.mjs'),'check'],{cwd});
 const report=JSON.parse(await readFile(path.join(ctxDir,'check-report.json'),'utf8'));
 assert.equal(report.ok,true);assert.match(report.sourceDigest,/^[0-9a-f]{64}$/);
 await execFileAsync(process.execPath,[path.join(ctxDir,'studio.mjs'),'progress','plan','写方案'],{cwd});
 const progress=JSON.parse(await readFile(path.join(ctxDir,'progress.json'),'utf8'));
 assert.equal(progress.jobId,'job-x');
});

test('非 recipe 项目不写 BRIEF，提示词不含 BRIEF',async t=>{
 const {w,store,p,seen}=await setup(t,{title:'旧项目',brief:'做一个开场',config:{plan:{agent:'replacement',artifact:'indexed'},production:{agent:'replacement',artifact:'indexed'}}});
 assert.equal(store.get(p.id).recipe,undefined);
 w.start(p.id);await w.tick();await w.tick();
 const ctxDir=path.join(w.projectDirFor(store.get(p.id)),'skills_producer','context');
 await assert.rejects(access(path.join(ctxDir,'BRIEF.md')));
 assert.doesNotMatch(seen[0].prompt,/BRIEF\.md/);
 assert.equal(seen[0].task.briefFile,undefined);
});

test('用户已上传脚本：方案提示先沿用原文并问是否需要修改，不重写',async t=>{
 const {w,store,p,seen}=await setup(t,{title:'有脚本',brief:'按我的脚本做',aspect:'16:9',preset:'chaipian-remake',config:{creation:{agent:'replacement',artifact:'indexed'}}});
 const project=store.get(p.id);project.script={title:'已有脚本',paragraphs:[{id:'p1',title:'开头',narration:'这是用户上传的口播原文',visualAction:'标题',rhythm:'慢'}]};store.save(project);
 w.start(p.id);await w.tick();await w.tick();
 assert.equal(store.get(p.id).status,'PLAN_REVIEW',store.get(p.id).error);
 assert.match(seen[0].prompt,/已经上传脚本/);assert.match(seen[0].prompt,/不要重写/);assert.match(seen[0].prompt,/是否需要修改/);
 const brief=await readFile(path.join(w.projectDirFor(store.get(p.id)),'skills_producer','context','BRIEF.md'),'utf8');
 assert.match(brief,/已有口播/);assert.match(brief,/这是用户上传的口播原文/);
});

test('制作提示词要求一轮做完、及时结束并保持 check-report 新鲜',async()=>{
 const prompt=await buildCreativePrompt({project:{preset:'chaipian-remake',recipe:'builtin-nodes',flow:['plan','production'],brief:'做片'},job:{},prepared:{},task:{stage:'production'},contextFile:'skills_producer/context/task.json'});
 assert.match(prompt,/不要写临时 Puppeteer/);assert.match(prompt,/源文件比 check-report/);assert.match(prompt,/立即结束本轮/);assert.match(prompt,/审片台/);assert.match(prompt,/由用户审阅/);assert.match(prompt,/不要自行逐帧巡检/);
});
