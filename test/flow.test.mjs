import {writePreviewVideo} from './fixtures/real-preview.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {defaultFlow,legacyFlow,flowFor,flowForNewProject,nextStage,prevStage} from '../apps/server/src/workflow/flow.ts';
import {presets,assertPreset} from '../apps/server/src/skills/presets.ts';

test('flow 工具按预设返回审批链，缺省与未知回退默认流',()=>{
 assert.deepEqual(defaultFlow,['plan','production']);
 assert.deepEqual(flowFor({preset:'talkcraft-complete'}),legacyFlow,'历史项目保留原审批链');
 assert.deepEqual(flowForNewProject({presetId:'talkcraft-complete',config:{creation:{skillIds:['video-talkcraft']}}}),['plan','storyboard','production']);
 assert.deepEqual(flowFor({preset:'talkcraft-complete',flow:defaultFlow}),defaultFlow,'已固化流程优先');
 assert.deepEqual(flowFor({preset:'custom'}),defaultFlow);
 assert.deepEqual(flowFor({}),defaultFlow);
 assert.deepEqual(flowFor({preset:'onetake-complete'}),['plan','production']);
 const copy=flowFor({preset:'onetake-complete'});copy.push('keyframes');
 assert.deepEqual(flowFor({preset:'onetake-complete'}),['plan','production'],'返回副本，不污染预设');
 assert.equal(nextStage(['plan','production'],'plan'),'production');
 assert.equal(nextStage(['plan','production'],'production'),null);
 assert.equal(prevStage(['plan','production'],'production'),'plan');
 assert.equal(prevStage(['plan','keyframes','storyboard','production'],'production'),'storyboard');
 assert.equal(nextStage(['plan','keyframes','storyboard','production'],'plan'),'keyframes');
});
test('onetake 预设注册并声明 flow',()=>{
 const preset=assertPreset('onetake-complete');
 assert.equal(preset.skillId,'onetake');
 assert.deepEqual(preset.flow,['plan','production']);
 assert.equal(preset.nativeEditor,'generic');
 assert.deepEqual(presets['talkcraft-complete'].flow,['plan','storyboard','production']);
 assert.deepEqual(assertPreset('chaipian-remake').flow,['plan','production']);
 assert.equal(assertPreset('chaipian-remake').builtin,true);
});

import {mkdtemp,mkdir,readFile,writeFile,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {Store} from '../apps/server/src/database/store.ts';
import {Workflow} from '../apps/server/src/workflow/machine.ts';
import {IndexedArtifactAdapter} from '../apps/server/src/artifacts/collector.ts';
import {validateArtifact,validatePlan} from '../packages/shared/src/contracts.ts';

const onetakeArtifact=()=>({schemaVersion:1,fps:30,width:1920,height:1080,scenes:[{id:'b1',startFrame:0,durationFrames:90,narration:'',design:'点变成标题',assets:[]}]});
const onetakePlan=()=>({schemaVersion:2,understanding:{summary:'一段口播与素材'},style:{direction:'一镜到底的动效'},assets:{existing:[],needs:[]},scenes:[{id:'b1',purpose:'开场',narration:'',visual:'点变成标题',durationSeconds:3}],skillSources:['SKILL.md']});
async function setupOnetake(t){
 const root=await mkdtemp(path.join(os.tmpdir(),'onetake-flow-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const store=new Store(root);t.after(()=>store.db.close());
 const agent={id:'replacement',check:async()=>{},execute:async(task,{cwd})=>{
  if(task.stage==='plan'){await writeFile(path.join(cwd,'creative-plan.json'),JSON.stringify(onetakePlan()))}
  else{await mkdir(path.join(cwd,'skills_producer/comp'),{recursive:true});await writeFile(path.join(cwd,'storyboard.json'),JSON.stringify(onetakeArtifact()));await writeFile(path.join(cwd,'skills_producer/comp/comp.html'),'<html></html>');await writeFile(path.join(cwd,'studio-artifacts.json'),JSON.stringify({engine:'comp',storyboard:'storyboard.json',comp:'skills_producer/comp/comp.html'}))}
  return {workDir:cwd};
 }};
 const skillRoot=path.join(root,'fixture-skill');await mkdir(skillRoot,{recursive:true});await writeFile(path.join(skillRoot,'SKILL.md'),'# fixture skill');
 const prompts=[];
 const manifest={id:'onetake',name:'onetake',version:'test',fingerprint:'test',root:skillRoot,capabilities:Object.fromEntries(['workflow','visual_design','storyboard','motion_recipes','sound_design','asset_guidance','sound_sourcing','native_editor'].map(key=>[key,{available:['workflow','visual_design','storyboard','motion_recipes'].includes(key),sources:['SKILL.md'],detail:'fixture'}])),resources:[],phases:[],checkpoints:[]};
 const skill={id:'onetake',check:async()=>{},describe:async()=>manifest,prepareTask:async(task)=>{prompts.push(task.stage);return ''},validateOutput:validateArtifact,validatePlan,readDirs:async()=>[skillRoot],compRenderer:async()=>({python:'python3',script:path.join(skillRoot,'scripts/render.py')})};
 const renders=[];
 const renderer={check:async()=>{},render:async(cwd,a,output,quality)=>{renders.push({quality,engine:a.renderEngine,compPath:a.compPath});await writePreviewVideo(cwd,a,output,quality)}};
 const w=new Workflow({store,root,uploadsRoot:path.join(root,'uploads'),agents:{replacement:agent},skills:{onetake:skill},artifacts:{indexed:new IndexedArtifactAdapter()},renderer});
 const p=w.create({aspect:'16:9',title:'onetake',brief:'做一个发布短片',preset:'onetake-complete',config:{plan:{agent:'replacement',skill:'onetake',artifact:'indexed'},storyboard:{agent:'replacement',skill:'onetake',artifact:'indexed'},production:{agent:'replacement',skill:'onetake',artifact:'indexed'}}});
 return {w,store,p,renders,prompts,skillRoot};
}
test('onetake 预设：方案批准后直接进入整片制作，跳过关键帧与首镜',async t=>{
 const {w,store,p,renders,skillRoot}=await setupOnetake(t);
 w.start(p.id);await w.tick();await w.tick();
 let x=store.get(p.id);
 assert.equal(x.status,'PLAN_REVIEW',x.error);
 assert.equal(x.revisions.plan.hash.length>0,true);
 assert.throws(()=>w.approve(p.id,'keyframes','x'),/不在当前制作流程/);
 assert.throws(()=>w.approve(p.id,'storyboard','x'),/不在当前制作流程/);
 w.approve(p.id,'plan',x.revisions.plan.hash);
 assert.equal(store.next()?.stage,'production');
 await w.tick();
 x=store.get(p.id);
 assert.equal(x.status,'DELIVERY_REVIEW',x.error);
 assert.equal(x.checkpoints.delivery.status,'pending');
 assert.equal(x.revisions.production.artifact.renderEngine,'comp');
 assert.equal(x.revisions.production.artifact.compPath,'skills_producer/comp/comp.html');
 assert.equal(x.revisions.production.artifact.compRenderer.script,path.join(skillRoot,'scripts/render.py'));
 assert.equal(x.revisions.keyframes,undefined);
 assert.equal(x.revisions.storyboard,undefined);
 w.approve(p.id,'production',x.revisions.production.hash);
 const exportJob=store.next();
 assert.equal(exportJob?.stage,'export');
 await w.tick();
 x=store.get(p.id);
 assert.equal(x.status,'COMPLETED',x.error);
 assert.deepEqual(renders.map(item=>[item.quality,item.engine]),[['preview','comp'],['final','comp']]);
});
test('onetake 预设：方案未批准不能进入 production',async t=>{
 const {w,store,p}=await setupOnetake(t);
 w.start(p.id);await w.tick();await w.tick();
 const project=store.get(p.id);
 w.enqueue(project,'production',{});
 await w.tick();
 const failed=store.get(p.id);
 assert.equal(failed.status,'FAILED');
 assert.match(failed.error,/创作方案尚未批准/);
});
test('onetake 预设：返修不触发单镜 repairOnly，重新规划清理 production',async t=>{
 const {w,store,p}=await setupOnetake(t);
 w.start(p.id);await w.tick();await w.tick();
 let x=store.get(p.id);w.approve(p.id,'plan',x.revisions.plan.hash);await w.tick();
 x=store.get(p.id);
 w.revise(p.id,'production','标题再亮一点');
 const job=store.next();
 assert.equal(job.stage,'production');
 assert.equal(job.repairOnly,undefined);
 assert.equal(store.get(p.id).checkpoints.delivery.status,'pending');
 await w.tick();
 x=store.get(p.id);
 assert.equal(x.status,'DELIVERY_REVIEW',x.error);
 assert.ok(x.revisions.production);
 w.revise(p.id,'plan','改概念');
 x=store.get(p.id);
 assert.equal(x.revisions.production,undefined);
 assert.equal(x.checkpoints.delivery.status,'pending');
 assert.equal(store.next()?.stage,'plan');
});

test('comp 产物审片意见转为整片 production 返修并更新意见状态',async t=>{
 const {w,store,p}=await setupOnetake(t);
 w.start(p.id);await w.tick();await w.tick();
 let x=store.get(p.id);w.approve(p.id,'plan',x.revisions.plan.hash);await w.tick();
 x=store.get(p.id);
 assert.equal(x.status,'DELIVERY_REVIEW',x.error);
 const note=await w.createReviewNote(p.id,{stage:'production',sceneId:'b1',text:'标题再亮一点',timeSeconds:1.2,assignee:'codex'});
 assert.equal(note.status,'待处理');
 // dispatch without a configured codex agent still converts to whole-film production repair
 const beforeJobs=store.jobs(p.id).length;
 const returned=w.dispatchReviewNote(p.id,note.id,'codex');
 assert.equal(returned.id,note.id);
 const job=store.next();
 assert.equal(job.stage,'production');
 assert.equal(job.sceneId,undefined);
 assert.equal(job.noteId,note.id);
 x=store.get(p.id);
 assert.equal(x.status,'PRODUCTION');
 assert.equal(x.checkpoints.delivery.status,'pending');
 const feedback=x.feedback.at(-1);
 assert.equal(feedback.stage,'production');
 assert.match(feedback.text,/标题再亮一点/);
 assert.match(feedback.text,/1\.20/);
 let mid=store.get(p.id);
 const midNote=mid.review.notes.find(item=>item.id===note.id);
 assert.equal(midNote.status,'改中');
 w.abort=new AbortController();
 await w.tick();
 x=store.get(p.id);
 assert.equal(x.status,'DELIVERY_REVIEW',x.error);
 assert.equal(x.checkpoints.delivery.status,'pending');
 const doneNote=x.review.notes.find(item=>item.id===note.id);
 assert.equal(doneNote.status,'待看');
 assert.ok(x.revisions.production);
});

test('画面比例在创建时校验且产物必须匹配',async t=>{
 const {w,store,p}=await setupOnetake(t);
 assert.throws(()=>w.create({title:'bad',brief:'b',preset:'onetake-complete',aspect:'16:9:1',config:p.config}),/无效画面比例/);
 const created=w.create({title:'wide',brief:'b',preset:'onetake-complete',aspect:'16:9',config:p.config});
 assert.equal(store.get(created.id).aspect,'16:9');
});

test('方案批准后不因素材策略弹窗阻断，直接进入制作并可正常出片',async t=>{
 const {w,store,p}=await setupOnetake(t);
 w.start(p.id);await w.tick();await w.tick();
 const project=store.get(p.id);
 project.assetManifest={schemaVersion:1,assets:[{id:'a_v',type:'video',relativePath:'clip.mp4'}]};
 store.save(project);
 w.approve(p.id,'plan',project.revisions.plan.hash);
 assert.equal(store.next().stage,'production');
 await w.tick();
 const done=store.get(p.id);
 assert.equal(done.status,'DELIVERY_REVIEW',done.error);
});
