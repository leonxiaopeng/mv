// Explicit synthetic integration test. It never approves or edits a user's project.
import {mkdir,writeFile,readFile,symlink} from 'node:fs/promises';import path from 'node:path';import assert from 'node:assert/strict';
import {Store} from '../apps/server/src/database/store.ts';import {Workflow} from '../apps/server/src/workflow/machine.ts';import {IndexedArtifactAdapter} from '../apps/server/src/artifacts/collector.ts';import {RemotionRenderer} from '../packages/remotion/src/renderer.ts';import {runtimeModules} from '../packages/remotion/src/runtime.ts';import {validateArtifact,validatePlan} from '../packages/shared/src/contracts.ts';
const root=path.resolve('.studio/native-integration');const store=new Store(path.join(root,'data'));
const artifact={schemaVersion:1,fps:30,width:1080,height:1920,entry:'src/index.tsx',compositionId:'Video',scenes:[{id:'one',startFrame:0,durationFrames:30,narration:'合成测试场景',design:'持续推进文字',assets:[],implementation:{engine:'remotion',componentId:'Video'}}]};
const plan={schemaVersion:1,understanding:{summary:'合成测试素材'},style:{direction:'持续推进文字'},scenes:[{id:'one',purpose:'唯一的测试镜头',narration:'合成测试场景',visual:'文字推进',durationSeconds:1}],skillSources:['SKILL.md']};
const agent={id:'synthetic-test-agent',check:async()=>{},execute:async(task,{cwd})=>{
 if(task.stage==='plan'){await writeFile(path.join(cwd,'plan.json'),JSON.stringify(plan));return {workDir:cwd}}
 const native=path.join(cwd,'talkcraft-native/remotion');await mkdir(path.join(native,'src'),{recursive:true});await mkdir(path.join(native,'public'),{recursive:true});await writeFile(path.join(native,'src/video.tsx'),await readFile('.studio/smoke/src/video.tsx'));await writeFile(path.join(native,'src/index.tsx'),`import React from 'react';import {registerRoot,Composition} from 'remotion';import {Video} from './video';registerRoot(()=> <Composition id="Video" component={Video} durationInFrames={30} fps={30} width={1080} height={1920}/>);`);await writeFile(path.join(cwd,'storyboard.json'),JSON.stringify(artifact));await writeFile(path.join(cwd,'studio-artifacts.json'),JSON.stringify({storyboard:'storyboard.json',remotion:{root:'talkcraft-native/remotion',entry:'src/index.tsx',componentModule:'src/video.tsx',componentExport:'Video',compositionId:'Video'}}));return {workDir:cwd}}};
const skillRoot=path.join(root,'synthetic-skill');await mkdir(skillRoot,{recursive:true});await writeFile(path.join(skillRoot,'SKILL.md'),'# synthetic test skill');
const skill={id:'synthetic-test-skill',check:async()=>{},prepareTask:async()=>'',validateOutput:validateArtifact,validatePlan,readDirs:async()=>[skillRoot]};const config=Object.fromEntries(['plan','storyboard','production'].map(stage=>[stage,{agent:agent.id,skill:skill.id,artifact:'indexed'}]));
const workflow=new Workflow({root:path.join(root,'projects'),store,agents:{[agent.id]:agent},skills:{[skill.id]:skill},artifacts:{indexed:new IndexedArtifactAdapter()},renderer:new RemotionRenderer(),prepareWorkspace:async cwd=>symlink(runtimeModules,path.join(cwd,'node_modules'))});
try{
 const project=workflow.create({title:'合成测试：原生目录与真实渲染',brief:'仅用于集成测试',config});
 workflow.start(project.id);await workflow.tick();await workflow.tick();let p=store.get(project.id);
 assert.equal(p.status,'PLAN_REVIEW',p.error);
 workflow.approve(p.id,'plan',p.revisions.plan.hash);await workflow.tick();p=store.get(p.id);
 assert.equal(p.status,'STORYBOARD_REVIEW',p.error);
 workflow.approve(p.id,'storyboard',p.revisions.storyboard.hash);await workflow.tick();p=store.get(p.id);
 assert.equal(p.status,'FINAL_REVIEW',p.error);
 workflow.approve(p.id,'production',p.revisions.production.hash);await workflow.tick();p=store.get(p.id);
 assert.equal(p.status,'COMPLETED',p.error);
 console.log('PASS: 合成 Agent + 大纲审核 + 原生目录 Collector + 真实 Remotion 渲染 + 三次测试审批 + 高清导出');
 console.log(path.join(root,'projects',p.id,'output/final.mp4'));
}finally{store.db.close()}
