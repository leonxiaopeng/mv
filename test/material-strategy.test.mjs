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

const scenes=(count=4)=>Array.from({length:count},(_,i)=>({id:`s${String(i+1).padStart(2,'0')}`,purpose:'演示',narration:'示例',visual:'纸片推进',durationSeconds:2,assets:['assets/bg.png']}));
const plan=()=>({schemaVersion:2,understanding:{summary:'多镜演示'},style:{direction:'纯 MG 纸片拼贴',notes:'纯 MG 路线不采用 welcome.mp4/A01.mp4 动态录屏'},assets:{existing:['a_bg'],needs:[]},scenes:scenes(),skillSources:['SKILL.md']});
const manifest=()=>({schemaVersion:1,assets:[
 {id:'a_bg',type:'image',relativePath:'assets/bg.png'},
 ...Array.from({length:6},(_,i)=>({id:`a_img${i}`,type:'image',relativePath:`assets/unused-${i}.png`})),
 {id:'a_video1',type:'video',relativePath:'assets/clips/A01.mp4'},
 {id:'a_video2',type:'video',relativePath:'assets/clips/welcome.mp4'},
]});

async function pendingPlan(t,value,assets=manifest()){
 const root=await mkdtemp(path.join(os.tmpdir(),'material-approval-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const store=new Store(root);t.after(()=>store.db.close());
 const w=new Workflow({store,root,agents:{replacement:{id:'replacement'}},skills:{},artifacts:{indexed:new IndexedArtifactAdapter()}});
 const created=w.create({title:'material',brief:'material',config:{creation:{agent:'replacement',artifact:'indexed',skillIds:[]}}});
 const project=store.get(created.id);project.assetManifest=assets;project.status='PLAN_REVIEW';
 project.checkpoints={plan:{id:'plan',stage:'plan',title:'创作方案审核',status:'pending'}};
 project.revisions.plan={plan:value,hash:'plan-hash'};
 project.assetNeeds=value.assets.needs;store.save(project);
 return {w,store,id:project.id};
}
test('闲置视频和重复画面不产生强制物料策略，用户批准真实方案后直接排制作',async t=>{
 const {w,store,id}=await pendingPlan(t,plan());
 w.approve(id,'plan','plan-hash');
 assert.equal(store.next().stage,'production');
 assert.equal(store.interactions(id).length,0);
 assert.equal(store.get(id).revisions.plan.plan.style.notes,plan().style.notes);
});
test('素材使用多样化时也只通过同一个方案审批',async t=>{
 const diverse=plan();diverse.style.notes='使用全部真实素材';diverse.scenes=diverse.scenes.map((scene,index)=>({...scene,assets:[`assets/unused-${index}.png`]}));
 const {w,store,id}=await pendingPlan(t,diverse);
 w.approve(id,'plan','plan-hash');
 assert.equal(store.next().stage,'production');assert.equal(store.interactions(id).length,0);
});
test('真正待补充的素材缺口仍必须明确知悉，而不增加独立素材策略审批',async t=>{
 const value=plan();value.assets={existing:[],needs:[{id:'n1',kind:'image',description:'真实网页截图',purpose:'演示',scenes:['s01'],status:'to_retrieve'}]};
 const {w,store,id}=await pendingPlan(t,value,{assets:[]});
 assert.throws(()=>w.approve(id,'plan','plan-hash'),/素材需求|缺口/);
 assert.equal(store.next(),undefined);
 w.approve(id,'plan','plan-hash',{confirmOpenNeeds:true});
 assert.equal(store.next().stage,'production');assert.equal(store.interactions(id).length,0);
});

test('素材策略提示不再阻断方案批准后的流程（平台只提示不替 Skill 决定）',async t=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'material-strategy-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const store=new Store(root);t.after(()=>store.db.close());
 const seen=[];
 const agent={id:'replacement',check:async()=>{},execute:async(task,{cwd})=>{
  seen.push(task);
  if(task.stage==='keyframes'){
   for(const scene of plan().scenes){await mkdir(path.join(cwd,'design-keyframes',scene.id),{recursive:true});await writeFile(path.join(cwd,'design-keyframes',scene.id,'01-入场.svg'),'<svg/>')}
   const storyboard={schemaVersion:1,fps:30,width:1080,height:1920,scenes:plan().scenes.map((scene,index)=>({id:scene.id,startFrame:index*60,durationFrames:60,narration:'示例',design:'演示',assets:['bg.png'],keyframes:[`design-keyframes/${scene.id}/01-入场.svg`],implementation:{engine:'remotion',componentId:`C${index}`}}))};
   await writeFile(path.join(cwd,'storyboard.json'),JSON.stringify(storyboard));
   return {workDir:cwd};
  }
  await mkdir(path.join(cwd,'src'),{recursive:true});await writeFile(path.join(cwd,'src/index.tsx'),'animated');
  await writeFile(path.join(cwd,'artifact.json'),JSON.stringify({schemaVersion:1,fps:30,width:1080,height:1920,entry:'src/index.tsx',compositionId:'Video',scenes:plan().scenes.map((scene,index)=>({id:scene.id,startFrame:index*60,durationFrames:60,narration:'示例',design:'演示',assets:[],implementation:{engine:'remotion',componentId:`C${index}`}}))}));
  return {workDir:cwd};
 }};
 const skillRoot=path.join(root,'fixture-skill');await mkdir(skillRoot,{recursive:true});await writeFile(path.join(skillRoot,'SKILL.md'),'# fixture skill');
 const skill={id:'alternative',check:async()=>{},prepareTask:async()=>'',validateOutput:validateArtifact,validatePlan,readDirs:async()=>[skillRoot]};
 const renderer={check:async()=>{},render:async(cwd,a,output,quality)=>writePreviewVideo(cwd,a,output,quality)};
 const w=new Workflow({store,root,uploadsRoot:path.join(root,'uploads'),agents:{replacement:agent},skills:{alternative:skill},artifacts:{indexed:new IndexedArtifactAdapter()},renderer});
 const config=Object.fromEntries(['plan','keyframes','storyboard','production'].map(stage=>[stage,{agent:'replacement',skill:'alternative',artifact:'indexed'}]));
 const created=w.create({aspect:'9:16',title:'material',brief:'material',config});
 const project=store.get(created.id);
 project.sourceFolder='video-001';project.assetManifest=manifest();project.status='PLAN_REVIEW';
 project.checkpoints={plan:{id:'plan',stage:'plan',title:'创作方案审核',status:'pending'}};
 project.revisions.plan={plan:plan(),hash:'plan-hash',cwd:path.join(root,created.id,'scenes','plan-fixture'),jobId:'plan-fixture'};
 store.save(project);
 w.approve(created.id,'plan','plan-hash');
 assert.equal(store.next().stage,'keyframes');
 await w.tick();
 const x=store.get(created.id);
 assert.equal(x.status,'PRODUCTION',x.error);
 assert.equal(store.interactions(created.id).some(item=>item.platform==='material-strategy'),false);
});
test('已补充内容的 need 不再算作待检索缺口',async t=>{
 const value=plan();
 value.assets={existing:[],needs:[{id:'n1',kind:'document',description:'安装命令',purpose:'演示',scenes:['s01'],status:'supplied',supplied:{text:'npm i',at:'2026-12-19T00:00:00.000Z'}}]};
 const {w,store,id}=await pendingPlan(t,value,{assets:[]});
 w.approve(id,'plan','plan-hash');
 assert.equal(store.next().stage,'production');assert.equal(store.interactions(id).length,0);
});
