import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,writeFile,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {Store} from '../apps/server/src/database/store.ts';
import {Workflow} from '../apps/server/src/workflow/machine.ts';
import {IndexedArtifactAdapter} from '../apps/server/src/artifacts/collector.ts';
import {materialStrategyConfirmation} from '../apps/server/src/workflow/material-strategy.ts';
import {validateArtifact,validatePlan} from '../packages/shared/src/contracts.ts';

const scenes=(count=4)=>Array.from({length:count},(_,i)=>({id:`s${String(i+1).padStart(2,'0')}`,purpose:'演示',narration:'示例',visual:'纸片推进',durationSeconds:2,assets:['assets/bg.png']}));
const plan=()=>({schemaVersion:2,understanding:{summary:'多镜演示'},style:{direction:'纯 MG 纸片拼贴',notes:'纯 MG 路线不采用 welcome.mp4/A01.mp4 动态录屏'},assets:{existing:['a_bg'],needs:[]},scenes:scenes(),skillSources:['SKILL.md']});
const manifest=()=>({schemaVersion:1,assets:[
 {id:'a_bg',type:'image',relativePath:'assets/bg.png'},
 ...Array.from({length:6},(_,i)=>({id:`a_img${i}`,type:'image',relativePath:`assets/unused-${i}.png`})),
 {id:'a_video1',type:'video',relativePath:'assets/clips/A01.mp4'},
 {id:'a_video2',type:'video',relativePath:'assets/clips/welcome.mp4'},
]});

test('方案批准后检测到未用视频、闲置素材和重复装饰时生成平台素材策略确认',()=>{
 const result=materialStrategyConfirmation({assetManifest:manifest(),revisions:{plan:{plan:plan()}}});
 assert.ok(result);
 assert.equal(result.type,'choice');
 assert.equal(result.platform,'material-strategy');
 assert.equal(result.multiple,false);
 assert.match(result.question,/2 个未进入方案/);
 assert.match(result.question,/A01\.mp4/);
 assert.match(result.question,/bg\.png 在 4\/4 镜重复出现/);
 assert.deepEqual(result.options.map(option=>option.value),['search','explore','video','keep']);
 assert.match(result.options[0].label,/自动检索真实素材/);
 assert.match(result.options.find(option=>option.value==='explore').label,/纯 MG/);
 assert.match(result.options.find(option=>option.value==='video').label,/覆盖纯 MG/);
});

test('素材使用充分且每镜有差异时不需要打断用户',()=>{
 const diverse=plan();
 diverse.style.notes='使用全部真实素材';
 diverse.scenes=diverse.scenes.map((scene,index)=>({...scene,assets:[`assets/unused-${index}.png`]}));
 const data=manifest();
 data.assets=data.assets.filter(asset=>asset.type==='image');
 const result=materialStrategyConfirmation({assetManifest:data,revisions:{plan:{plan:diverse}}});
 assert.equal(result,null);
});

test('只有待检索素材缺口时也会弹窗确认自动检索策略',()=>{
 const value=plan();
 value.assets={existing:[],needs:[{id:'n1',kind:'image',description:'真实网页截图',purpose:'演示',scenes:['s01'],status:'to_retrieve'}]};
 const result=materialStrategyConfirmation({assetManifest:{assets:[]},revisions:{plan:{plan:value}}});
 assert.ok(result);
 assert.match(result.question,/1 项待检索/);
 assert.ok(result.options.some(option=>option.value==='search'));
 assert.ok(result.options.some(option=>option.value==='keep'));
});

test('批准方案后流程停在平台弹窗，回答策略才继续关键帧并注入任务',async t=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'material-strategy-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const store=new Store(root);t.after(()=>store.db.close());
 const seen=[];
 const agent={id:'replacement',check:async()=>{},execute:async(task,{cwd,prompt})=>{
  seen.push({task,prompt});
  if(task.stage==='keyframes'){
   for(const scene of plan().scenes){
    await mkdir(path.join(cwd,'design-keyframes',scene.id),{recursive:true});
    await writeFile(path.join(cwd,'design-keyframes',scene.id,'01-入场.svg'),'<svg/>');
   }
   const foundRel='video-001/found/openverse/cover.png';
   const foundFile=path.join(cwd,'public/assets',...foundRel.split('/'));
   await mkdir(path.dirname(foundFile),{recursive:true});
   await writeFile(foundFile,Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Z1f8AAAAASUVORK5CYII=','base64'));
   await writeFile(path.join(cwd,'found-assets.json'),JSON.stringify([{relativePath:foundRel,title:'检索封面',provider:'openverse',url:'https://img.example.com/cover.png',query:'team',needId:'n1',license:{status:'pending_review',note:'CC0'}}]));
   const storyboard={schemaVersion:1,fps:30,width:1080,height:1920,scenes:plan().scenes.map((scene,index)=>({id:scene.id,startFrame:index*60,durationFrames:60,narration:'示例',design:'演示',assets:index===0?['bg.png','video-001/found/openverse/cover.png']:['bg.png'],keyframes:[`design-keyframes/${scene.id}/01-入场.svg`],implementation:{engine:'remotion',componentId:`C${index}`}}))};
   await writeFile(path.join(cwd,'storyboard.json'),JSON.stringify(storyboard));
   return {workDir:cwd};
  }
  await mkdir(path.join(cwd,'src'),{recursive:true});await writeFile(path.join(cwd,'src/index.tsx'),'animated');
  await writeFile(path.join(cwd,'artifact.json'),JSON.stringify({schemaVersion:1,fps:30,width:1080,height:1920,entry:'src/index.tsx',compositionId:'Video',scenes:plan().scenes.map((scene,index)=>({id:scene.id,startFrame:index*60,durationFrames:60,narration:'示例',design:'演示',assets:[],implementation:{engine:'remotion',componentId:`C${index}`}}))}));
  return {workDir:cwd};
 }};
 const skillRoot=path.join(root,'fixture-skill');await mkdir(skillRoot,{recursive:true});await writeFile(path.join(skillRoot,'SKILL.md'),'# fixture skill');
 const skill={id:'alternative',check:async()=>{},prepareTask:async()=>'',validateOutput:validateArtifact,validatePlan,readDirs:async()=>[skillRoot]};
 const renderer={check:async()=>{},render:async(cwd,a,output)=>{await mkdir(path.dirname(output),{recursive:true});await writeFile(output,'test-only')}};
 const w=new Workflow({store,root,uploadsRoot:path.join(root,'uploads'),agents:{replacement:agent},skills:{alternative:skill},artifacts:{indexed:new IndexedArtifactAdapter()},renderer});
 const config=Object.fromEntries(['plan','keyframes','storyboard','production'].map(stage=>[stage,{agent:'replacement',skill:'alternative',artifact:'indexed'}]));
 const created=w.create({title:'material',brief:'material',config});
 const project=store.get(created.id);
 const value=plan();
 project.sourceFolder='video-001';
 project.assetManifest=manifest();
 project.status='PLAN_REVIEW';
 project.checkpoints={plan:{id:'plan',stage:'plan',title:'创作方案审核',status:'pending'}};
 project.revisions.plan={plan:value,hash:'plan-hash',cwd:path.join(root,created.id,'scenes','plan-fixture'),jobId:'plan-fixture'};
 store.save(project);
 w.approve(created.id,'plan','plan-hash');
 let x=store.get(created.id);
 assert.equal(x.status,'WAITING_INPUT',x.error);
 assert.equal(x.revisions.keyframes,undefined);
 const pending=store.interactions(created.id).filter(item=>item.status==='pending');
 assert.equal(pending.length,1);
 assert.equal(pending[0].source,'platform');
 assert.equal(pending[0].platform,'material-strategy');
 assert.equal(pending[0].stage,'keyframes');
 const waiting=store.jobs(created.id).find(job=>job.id===pending[0].taskId);
 assert.equal(waiting.status,'waiting');
 assert.equal(seen.length,0);
 w.answerInteraction(created.id,pending[0].interactionId,pending[0].version,'explore');
 x=store.get(created.id);
 assert.equal(x.materialStrategy.mode,'explore');
 assert.match(x.materialStrategy.label,/全库探索素材/);
 assert.equal(store.interactions(created.id)[0].status,'answered');
 assert.equal(store.messages(created.id).at(-1).text,x.materialStrategy.label);
 const queued=store.next();
 assert.equal(queued.stage,'keyframes');
 assert.equal(queued.interactionAnswer.answer,'explore');
 await w.tick();
 x=store.get(created.id);
 assert.equal(x.status,'PRODUCTION',x.error);
 assert.ok(x.revisions.keyframes);
 assert.equal(seen.length,1);
 assert.equal(seen[0].task.materialStrategy.mode,'explore');
 assert.match(seen[0].prompt,/平台弹窗确认的素材策略/);
 assert.match(seen[0].prompt,/充分探索素材库/);
 assert.match(seen[0].prompt,/asset-finder\.mjs/);
 const found=x.assetManifest.assets.find(asset=>asset.relativePath==='video-001/found/openverse/cover.png');
 assert.ok(found);
 assert.equal(found.source.provider,'openverse');
 assert.ok(x.assets.some(asset=>asset.relativePath==='video-001/found/openverse/cover.png'&&asset.origin==='agent_found'));
 await readFile(path.join(w.root,'uploads','video-001/found/openverse/cover.png'));
});
test('已补充内容的 need 不再算作待检索缺口',()=>{
 const value=plan();
 value.assets={existing:[],needs:[{id:'n1',kind:'document',description:'安装命令',purpose:'演示',scenes:['s01'],status:'supplied',supplied:{text:'npm i',at:'2026-12-19T00:00:00.000Z'}}]};
 assert.equal(materialStrategyConfirmation({assetManifest:{assets:[]},revisions:{plan:{plan:value}}}),null);
});
