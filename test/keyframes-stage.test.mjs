import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,writeFile,rm,access} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {Store} from '../apps/server/src/database/store.ts';
import {Workflow} from '../apps/server/src/workflow/machine.ts';
import {IndexedArtifactAdapter} from '../apps/server/src/artifacts/collector.ts';
import {validateArtifact,validatePlan} from '../packages/shared/src/contracts.ts';

const plan=()=>({schemaVersion:2,understanding:{summary:'演示口播'},style:{direction:'深色科技'},assets:{existing:[],needs:[]},scenes:[{id:'one',purpose:'开场',narration:'示例',visual:'标题进入',durationSeconds:2},{id:'two',purpose:'收束',narration:'示例',visual:'落版',durationSeconds:2}],skillSources:['SKILL.md']});
const storyboard=()=>({schemaVersion:1,fps:30,width:1080,height:1920,scenes:[
 {id:'one',startFrame:0,durationFrames:60,narration:'示例',design:'标题进入',assets:[],keyframes:['design-keyframes/one/01-入场.svg','design-keyframes/one/02-落定.svg'],implementation:{engine:'remotion',componentId:'One'}},
 {id:'two',startFrame:60,durationFrames:60,narration:'示例',design:'落版',assets:[],keyframes:['design-keyframes/two/01-落版.svg'],implementation:{engine:'remotion',componentId:'Two'}},
]});

async function setup(t){
 const root=await mkdtemp(path.join(os.tmpdir(),'keyframes-stage-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const store=new Store(root);t.after(()=>store.db.close());
 const calls=[];let renders=0,checks=0;
 const agent={id:'replacement',check:async()=>{},execute:async(task,{cwd})=>{
  calls.push({stage:task.stage,sceneId:task.sceneId,planPhase:task.planPhase,approved:Boolean(task.approvedStoryboard)});
  if(task.stage==='plan'){await writeFile(path.join(cwd,'creative-plan.json'),JSON.stringify(plan()))}
  else if(task.stage==='keyframes'){
   await mkdir(path.join(cwd,'design-keyframes/one'),{recursive:true});await mkdir(path.join(cwd,'design-keyframes/two'),{recursive:true});
   await writeFile(path.join(cwd,'design-keyframes/one/01-入场.svg'),'<svg>one-1</svg>');
   await writeFile(path.join(cwd,'design-keyframes/one/02-落定.svg'),'<svg>one-2</svg>');
   await writeFile(path.join(cwd,'design-keyframes/two/01-落版.svg'),'<svg>two-1</svg>');
   await writeFile(path.join(cwd,'storyboard.json'),JSON.stringify(storyboard()));
  }else{
   await mkdir(path.join(cwd,'src'),{recursive:true});await writeFile(path.join(cwd,'src/index.tsx'),'animated');
   await writeFile(path.join(cwd,'artifact.json'),JSON.stringify({...storyboard(),entry:'src/index.tsx',compositionId:'Video'}));
  }
  return {workDir:cwd};
 }};
 const skillRoot=path.join(root,'fixture-skill');await mkdir(skillRoot,{recursive:true});await writeFile(path.join(skillRoot,'SKILL.md'),'# skill');
 const skill={id:'alternative',check:async()=>{},prepareTask:async()=>'',validateOutput:validateArtifact,validatePlan,readDirs:async()=>[skillRoot]};
 const renderer={check:async()=>{checks++},render:async(cwd,a,output,quality)=>{renders++;await mkdir(path.dirname(output),{recursive:true});await writeFile(output,`video-${quality}`)}};
 const w=new Workflow({store,root,uploadsRoot:path.join(root,'uploads'),agents:{replacement:agent},skills:{alternative:skill},artifacts:{indexed:new IndexedArtifactAdapter()},renderer});
 const config=Object.fromEntries(['plan','keyframes','storyboard','production'].map(s=>[s,{agent:'replacement',skill:'alternative',artifact:'indexed'}]));
 const p=w.create({title:'test',brief:'test',config});
 return {w,store,p,calls,rendererStats:()=>({checks,renders})};
}

test('关键帧阶段完全不触碰 Remotion/渲染器，确认后才进入首镜实现',async t=>{
 const {w,store,p,calls,rendererStats}=await setup(t);
 w.start(p.id);await w.tick();await w.tick();
 let x=store.get(p.id);assert.equal(x.status,'PLAN_REVIEW',x.error);
 w.approve(p.id,'plan',x.revisions.plan.hash);await w.tick();
 x=store.get(p.id);
 assert.equal(x.status,'PRODUCTION',x.error);
 assert.equal(x.checkpoints.keyframes.status,'pending');
 assert.equal(x.revisions.storyboard,undefined);
 assert.equal(x.revisions.production,undefined);
 assert.deepEqual(rendererStats(),{checks:0,renders:0});
 assert.equal(x.revisions.keyframes.artifact.scenes[0].keyframes.length,2);
 for(const rel of ['design-keyframes/one/01-入场.svg','design-keyframes/two/01-落版.svg'])await access(path.join(x.revisions.keyframes.cwd,rel));
 assert.equal(store.next(),undefined);
 w.approve(p.id,'keyframes',x.revisions.keyframes.hash);
 const next=store.next();assert.equal(next.stage,'storyboard');
 await w.tick();x=store.get(p.id);
 assert.equal(x.status,'PRODUCTION',x.error);
 assert.equal(x.checkpoints.storyboard.status,'pending');
 assert.equal(x.revisions.storyboard.pilot,true);
 assert.deepEqual(rendererStats(),{checks:1,renders:1});
 const pilotCall=calls.find(call=>call.stage==='storyboard');
 assert.equal(pilotCall.approved,true);
 assert.equal(calls.some(call=>call.stage==='production'),false);
});

test('关键帧阶段缺失关键帧时平台生成标注兜底帧，仍可确认',async t=>{
 const {w,store,p,rendererStats}=await setup(t);
 // Override the keyframes output to omit keyframe files/fields.
 const project=store.get(p.id);
 w.start(p.id);await w.tick();await w.tick();
 const x0=store.get(p.id);w.approve(p.id,'plan',x0.revisions.plan.hash);
 // Replace agent output after execute? Simpler: write storyboard without keyframes before tick by monkey-patching agent through closure not exposed;
 // use a direct workflow setup variant via agent execute replaced before keyframes tick.
 const workflow=w;const original=workflow.agents.replacement.execute;
 workflow.agents.replacement.execute=async(task,ctx)=>{
  if(task.stage==='keyframes'){
   await mkdir(ctx.cwd,{recursive:true});
   const bare=storyboard();for(const scene of bare.scenes)delete scene.keyframes;
   await writeFile(path.join(ctx.cwd,'storyboard.json'),JSON.stringify(bare));
   return {workDir:ctx.cwd};
  }
  return original(task,ctx);
 };
 await w.tick();
 const x=store.get(p.id);
 assert.equal(x.status,'PRODUCTION',x.error);
 assert.match(x.revisions.keyframes.artifact.reviewWarnings.join('\n'),/平台已生成静态示意关键帧兜底/);
 assert.ok(x.revisions.keyframes.artifact.scenes.every(scene=>scene.keyframes?.length));
 for(const scene of x.revisions.keyframes.artifact.scenes)await access(path.join(x.revisions.keyframes.cwd,scene.keyframes[0]));
 assert.deepEqual(rendererStats(),{checks:0,renders:0});
});
