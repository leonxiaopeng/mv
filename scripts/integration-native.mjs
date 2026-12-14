// Explicit synthetic integration test. It never approves or edits a user's
// project. It exercises the full public lifecycle (analysis → plan review →
// storyboard/first-shot → delivery review → export) with a fake agent and a
// real Remotion render, including the real asset analyzer on written files.
import {mkdir,writeFile,readFile,symlink,rm} from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {Store} from '../apps/server/src/database/store.ts';
import {Workflow} from '../apps/server/src/workflow/machine.ts';
import {IndexedArtifactAdapter} from '../apps/server/src/artifacts/collector.ts';
import {RemotionRenderer} from '../packages/remotion/src/renderer.ts';
import {runtimeModules} from '../packages/remotion/src/runtime.ts';
import {validateArtifact,validatePlan} from '../packages/shared/src/contracts.ts';

const root=path.resolve('.studio/native-integration');
await rm(path.join(root,'data'),{recursive:true,force:true});
await rm(path.join(root,'projects'),{recursive:true,force:true});
await rm(path.join(root,'uploads'),{recursive:true,force:true});
const store=new Store(path.join(root,'data'));
const uploadsRoot=path.join(root,'uploads');
await mkdir(path.join(uploadsRoot,'script'),{recursive:true});
await writeFile(path.join(uploadsRoot,'script','口播稿.md'),'# 合成测试口播稿\n这是合成测试，不代表真实创作。\n');
const upload={name:'口播稿.md',relativePath:'script/口播稿.md',path:path.join(uploadsRoot,'script','口播稿.md'),origin:'user_initial'};

const artifact={schemaVersion:1,fps:30,width:1080,height:1920,entry:'src/index.tsx',compositionId:'Video',scenes:[{id:'one',startFrame:0,durationFrames:30,narration:'合成测试场景',design:'持续推进文字',assets:[],implementation:{engine:'remotion',componentId:'Video'}}]};
const plan={schemaVersion:2,understanding:{summary:'合成测试素材：一份文稿，无配音',assetNotes:[{path:'script/口播稿.md',note:'合成测试文稿'}]},style:{direction:'持续推进文字'},assets:{existing:[],needs:[]},scenes:[{id:'one',purpose:'唯一的测试镜头',narration:'合成测试场景',visual:'文字推进',durationSeconds:1}],skillSources:['SKILL.md']};
const agent={id:'synthetic-test-agent',check:async()=>{},execute:async(task,{cwd})=>{
 if(task.stage==='plan'){await writeFile(path.join(cwd,'creative-plan.json'),JSON.stringify(plan));return {workDir:cwd}}
 const native=path.join(cwd,'talkcraft-native/remotion');await mkdir(path.join(native,'src'),{recursive:true});await mkdir(path.join(native,'public'),{recursive:true});await writeFile(path.join(native,'src/video.tsx'),await readFile('.studio/smoke/src/video.tsx'));
 await writeFile(path.join(native,'src/index.tsx'),`import React from 'react';import {registerRoot,Composition} from 'remotion';import {Video} from './video';registerRoot(()=> <Composition id="Video" component={Video} durationInFrames={30} fps={30} width={1080} height={1920}/>);`);
 await writeFile(path.join(cwd,'storyboard.json'),JSON.stringify(artifact));
 await writeFile(path.join(cwd,'studio-artifacts.json'),JSON.stringify({storyboard:'storyboard.json',remotion:{root:'talkcraft-native/remotion',entry:'src/index.tsx',componentModule:'src/video.tsx',componentExport:'Video',compositionId:'Video'}}));
 return {workDir:cwd};
}};
const skillRoot=path.join(root,'synthetic-skill');await mkdir(skillRoot,{recursive:true});await writeFile(path.join(skillRoot,'SKILL.md'),'# synthetic test skill');
const skill={id:'synthetic-test-skill',check:async()=>{},prepareTask:async()=>'',validateOutput:validateArtifact,validatePlan,readDirs:async()=>[skillRoot]};
const config=Object.fromEntries(['plan','storyboard','production'].map(stage=>[stage,{agent:agent.id,skill:skill.id,artifact:'indexed'}]));
const workflow=new Workflow({root:path.join(root,'projects'),store,uploadsRoot,agents:{[agent.id]:agent},skills:{[skill.id]:skill},artifacts:{indexed:new IndexedArtifactAdapter()},renderer:new RemotionRenderer(),prepareWorkspace:async cwd=>symlink(runtimeModules,path.join(cwd,'node_modules'))});
try{
 const project=workflow.create({title:'合成测试：原生目录与真实渲染',brief:'仅用于集成测试',config,assets:[upload]});
 workflow.start(project.id);await workflow.tick();
 let p=store.get(project.id);
 assert.equal(p.status,'PLANNING',p.error);
 assert.equal(p.assetManifest.assets.length,1);
 assert.equal(p.assetManifest.assets[0].analysisStatus,'probed');
 assert.equal(p.assetManifest.assets[0].type,'document');
 await workflow.tick();p=store.get(project.id);
 assert.equal(p.status,'PLAN_REVIEW',p.error);
 assert.equal(p.checkpoints.plan.status,'pending');
 workflow.approve(p.id,'plan',p.revisions.plan.hash);await workflow.tick();p=store.get(p.id);
 assert.equal(p.status,'PRODUCTION',p.error);
 assert.equal(p.checkpoints.storyboard.status,'pending');
 workflow.approve(p.id,'storyboard',p.revisions.storyboard.hash);await workflow.tick();p=store.get(p.id);
 assert.equal(p.status,'DELIVERY_REVIEW',p.error);
 assert.equal(p.checkpoints.delivery.status,'pending');
 workflow.approve(p.id,'production',p.revisions.production.hash);await workflow.tick();p=store.get(p.id);
 assert.equal(p.status,'COMPLETED',p.error);
 console.log('PASS: 素材分析(asset-manifest) + 创作方案审核 + 分镜/首镜 + 真实 Remotion 渲染 + 成片审核 + 高清导出');
 console.log(path.join(root,'projects',p.id,'output/final.mp4'));
}finally{store.db.close()}
