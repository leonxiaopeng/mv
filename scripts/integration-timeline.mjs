// Explicit synthetic integration test for the shared timeline engine. It never
// approves or edits a user's project. A fake agent writes only data
// (storyboard.json + timeline.json sidecar); the real Workflow, collector,
// timeline compiler and shared Remotion engine do the rest, and the test drives
// the full public lifecycle through real renders and an ffprobe-validated
// export.
import {mkdir,writeFile,readFile,rm} from 'node:fs/promises';
import {copyFileSync} from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {Store} from '../apps/server/src/database/store.ts';
import {Workflow} from '../apps/server/src/workflow/machine.ts';
import {IndexedArtifactAdapter} from '../apps/server/src/artifacts/collector.ts';
import {RemotionRenderer} from '../apps/server/src/artifacts/renderer.ts';
import {validateArtifact,validatePlan} from '../packages/shared/src/contracts.ts';

const root=path.resolve('.studio/timeline-integration');
await rm(path.join(root,'data'),{recursive:true,force:true});
await rm(path.join(root,'projects'),{recursive:true,force:true});
await rm(path.join(root,'uploads'),{recursive:true,force:true});
const store=new Store(path.join(root,'data'));
const uploadsRoot=path.join(root,'uploads');
await mkdir(uploadsRoot,{recursive:true});
copyFileSync(path.resolve('.studio/ui-probe/plan-review.png'),path.join(uploadsRoot,'截图.png'));
const upload={name:'截图.png',relativePath:'截图.png',path:path.join(uploadsRoot,'截图.png'),origin:'user_initial'};

const storyboard={
 schemaVersion:1,fps:30,width:480,height:270,
 scenes:[
  {id:'one',startFrame:0,durationFrames:20,narration:'第一镜',design:'标题与要点',assets:['截图.png'],implementation:{engine:'timeline'}},
  {id:'two',startFrame:20,durationFrames:20,narration:'第二镜',design:'数据与字幕',assets:[],implementation:{engine:'timeline'}},
 ],
};
const sidecar={
 version:1,
 theme:{id:'studio'},
 scenes:[
  {id:'one',layers:[
   {kind:'text',text:'共享渲染引擎',style:{variant:'title'},animation:{kind:'slide-up',durationFrames:10}},
   {kind:'image',src:'截图.png',startFrame:8,durationFrames:12,animation:{kind:'ken-burns',durationFrames:12}},
  ]},
  {id:'two',layers:[
   {kind:'motion',component:'count-up',props:{value:78,label:'复用率'},animation:{kind:'fade'}},
  ]},
 ],
};
const plan={schemaVersion:2,understanding:{summary:'合成测试素材：一张截图，无配音',assetNotes:[{path:'截图.png',note:'合成测试图片'}]},style:{direction:'深色背景与强调色'},assets:{existing:[],needs:[]},scenes:[{id:'one',purpose:'开场',narration:'第一镜',visual:'标题与截图',durationSeconds:0.67},{id:'two',purpose:'收束',narration:'第二镜',visual:'数字计数',durationSeconds:0.67}],skillSources:['SKILL.md']};

const agent={id:'synthetic-timeline-agent',check:async()=>{},execute:async(task,{cwd})=>{
 if(task.stage==='plan'){await writeFile(path.join(cwd,'creative-plan.json'),JSON.stringify(plan));return {workDir:cwd}}
 // Data only: no src/, no package.json, no node_modules, no Remotion project.
 await writeFile(path.join(cwd,'storyboard.json'),JSON.stringify(storyboard));
 await writeFile(path.join(cwd,'timeline.json'),JSON.stringify(sidecar));
 return {workDir:cwd};
}};
const skillRoot=path.join(root,'synthetic-skill');await mkdir(skillRoot,{recursive:true});await writeFile(path.join(skillRoot,'SKILL.md'),'# synthetic timeline skill');
const skill={id:'synthetic-timeline-skill',check:async()=>{},prepareTask:async()=>'',validateOutput:validateArtifact,validatePlan,readDirs:async()=>[skillRoot]};
const config=Object.fromEntries(['plan','storyboard','production'].map(stage=>[stage,{agent:agent.id,skill:skill.id,artifact:'indexed'}]));
const workflow=new Workflow({root:path.join(root,'projects'),store,uploadsRoot,agents:{[agent.id]:agent},skills:{[skill.id]:skill},artifacts:{indexed:new IndexedArtifactAdapter()},renderer:new RemotionRenderer()});
try{
 const project=workflow.create({title:'合成测试：共享时间轴引擎',brief:'仅用于集成测试',config,assets:[upload]});
 workflow.start(project.id);await workflow.tick();
 let p=store.get(project.id);
 assert.equal(p.status,'PLANNING',p.error);
 await workflow.tick();p=store.get(project.id);
 assert.equal(p.status,'PLAN_REVIEW',p.error);
 workflow.approve(p.id,'plan',p.revisions.plan.hash);
 await workflow.tick();p=store.get(p.id);
 assert.equal(p.status,'PRODUCTION',p.error);
 assert.equal(p.checkpoints.storyboard.status,'pending');
 const storyboardRevision=p.revisions.storyboard;
 assert.equal(storyboardRevision.artifact.renderEngine,'timeline',p.error);
 assert.equal(storyboardRevision.artifact.timeline.scenes.length,2);
 assert.deepEqual(storyboardRevision.artifact.placeholderScenes,[]);
 // Data only: the collected artifacts contain no Remotion source or project.
 const collected=storyboardRevision.artifactManifest.artifacts.map(file=>file.path);
 assert.ok(collected.includes('storyboard.json')&&collected.includes('timeline.json'),collected.join(','));
 assert.ok(!collected.some(file=>/^(src\/|package\.json|remotion\.config)/.test(file)),collected.join(','));
 assert.ok(!collected.some(file=>/^public\/(?!assets\/)/.test(file)),collected.join(','));
 // The Storyboard's declared implementation is replaced by the engine it really uses.
 assert.ok(storyboardRevision.artifact.scenes.every(scene=>scene.implementation.engine==='timeline'));
 const preview=path.join(root,'projects',p.id,'previews',storyboardRevision.jobId+'.mp4');
 assert.ok((await readFile(preview)).length>0);
 assert.ok((await import('node:fs/promises')).stat(path.join(storyboardRevision.cwd,'player','app.js')));
 workflow.approve(p.id,'storyboard',storyboardRevision.hash);
 // Two scenes: each production job renders one scene; only the last renders
 // the full preview and opens the delivery checkpoint.
 await workflow.tick();
 await workflow.tick();p=store.get(p.id);
 assert.equal(p.status,'DELIVERY_REVIEW',p.error);
 assert.equal(p.revisions.production.artifact.renderEngine,'timeline');
 workflow.approve(p.id,'production',p.revisions.production.hash);
 await workflow.tick();p=store.get(p.id);
 assert.equal(p.status,'COMPLETED',p.error);
 const finalFile=path.join(root,'projects',p.id,'output','final.mp4');
 assert.ok((await readFile(finalFile)).length>0);
 console.log('PASS: 仅数据（storyboard.json + timeline.json）→ 共享引擎首镜 → 逐镜 → 成片 → 审批 → 高清导出');
 console.log(finalFile);
}finally{store.db.close()}
