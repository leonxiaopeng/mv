import {writePreviewVideo} from './fixtures/real-preview.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,writeFile,rm,access} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {Store} from '../apps/server/src/database/store.ts';
import {Workflow} from '../apps/server/src/workflow/machine.ts';
import {IndexedArtifactAdapter} from '../apps/server/src/artifacts/collector.ts';
import {validateArtifact,validatePlan} from '../packages/shared/src/contracts.ts';

const artifact=()=>({schemaVersion:1,fps:30,width:1920,height:1080,entry:'src/index.tsx',compositionId:'Video',scenes:[
 {id:'s1',startFrame:0,durationFrames:30,narration:'第一句',design:'原设计一',assets:[],implementation:{engine:'remotion',componentId:'One'}},
 {id:'s2',startFrame:30,durationFrames:30,narration:'第二句',design:'原设计二',assets:[],implementation:{engine:'remotion',componentId:'Two'}},
]});
const plan=()=>({schemaVersion:2,understanding:{summary:'两镜口播'},style:{direction:'简洁'},assets:{existing:[],needs:[]},scenes:[
 {id:'s1',purpose:'开场',narration:'第一句',visual:'画面一',durationSeconds:1},
 {id:'s2',purpose:'收束',narration:'第二句',visual:'画面二',durationSeconds:1},
],skillSources:['SKILL.md']});
const markedImage=()=>'data:image/png;base64,'+Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a,0,0,0,0]).toString('base64');

async function setup(t,{codexBehavior,claudeBehavior,withCodex=true,withClaude=false,motionCards=null,assets=[]}={}){
 const dir=await mkdtemp(path.join(os.tmpdir(),'studio-review-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const store=new Store(dir);t.after(()=>store.db.close());
 const renderCalls=[],sceneRenderCalls=[],codexCalls=[],claudeCalls=[];
 const agent={id:'replacement',check:async()=>{},execute:async(task,{cwd})=>{
  if(task.stage==='plan')await writeFile(path.join(cwd,'creative-plan.json'),JSON.stringify(plan()));
  else{await mkdir(path.join(cwd,'src'),{recursive:true});await writeFile(path.join(cwd,'src/index.tsx'),'animated');await writeFile(path.join(cwd,'artifact.json'),JSON.stringify(artifact()))}
  return {workDir:cwd}
 }};
 const codex={id:'codex',check:async()=>{},execute:async(task,ctx)=>{
  codexCalls.push({task,ctx});
  if(codexBehavior)await codexBehavior(task,ctx);
  else{
   const file=path.join(ctx.cwd,'artifact.json');
   const next=JSON.parse(await readFile(file,'utf8'));
   next.scenes.find(scene=>scene.id==='s2').design='新版第二镜';
   await writeFile(file+'.bak-'+task.note.id,await readFile(file));
   await writeFile(file,JSON.stringify(next));
  }
  return {summary:'已修改第二镜的实现'};
 }};
 const skillRoot=path.join(dir,'fixture-skill');await mkdir(skillRoot,{recursive:true});await writeFile(path.join(skillRoot,'SKILL.md'),'# skill');
 const skill={id:'alternative',check:async()=>{},prepareTask:async()=>'',validateOutput:validateArtifact,validatePlan,readDirs:async()=>[skillRoot]};
 if(motionCards){
  await mkdir(path.join(skillRoot,'template/cards'),{recursive:true});
  await writeFile(path.join(skillRoot,'template/cards/alt-block-lines.tsx'),'export const AltBlockLines=()=>null;');
  skill.motionLibrary=async()=>motionCards;
  skill.templateLabels=async()=>({cardTitle:'官方动效卡 / 风格示例'});
  skill.locate=async()=>skillRoot;
 }
 const claude={id:'claude',check:async()=>{},execute:async(task,ctx)=>{
  claudeCalls.push({task,ctx});
  if(claudeBehavior)await claudeBehavior(task,ctx);
  else{
   const file=path.join(ctx.cwd,'artifact.json');
   const next=JSON.parse(await readFile(file,'utf8'));
   next.scenes.find(scene=>scene.id==='s2').design='Claude 新版第二镜';
   await writeFile(file+'.bak-'+task.note.id,await readFile(file));
   await writeFile(file,JSON.stringify(next));
  }
  return {summary:'Claude 已修改第二镜'};
 }};
 const renderer={check:async()=>{},
  render:async(cwd,a,output,quality)=>{renderCalls.push({quality,scenes:a.scenes.map(s=>s.id)});await writePreviewVideo(cwd,a,output,quality)},
  renderScene:async(cwd,a,output,{sceneId})=>{sceneRenderCalls.push({sceneId,scenes:a.scenes.map(s=>s.id)});await writePreviewVideo(cwd,a,output,{frames:a.scenes.find(scene=>scene.id===sceneId)?.durationFrames||a.scenes[0]?.durationFrames})},
 };
 const agents={replacement:agent,...(withCodex?{codex}:{}),...(withClaude?{claude}:{})};
 const w=new Workflow({store,root:path.join(dir,'projects'),uploadsRoot:path.join(dir,'uploads'),agents,skills:{alternative:skill},artifacts:{indexed:new IndexedArtifactAdapter()},renderer});
 const config=Object.fromEntries(['plan','keyframes','storyboard','production'].map(stage=>[stage,{agent:'replacement',skill:'alternative',artifact:'indexed'}]));
 const projectAssets=[];
 for(const item of assets){
  const file=path.join(dir,'uploads',...String(item.relativePath).split('/'));
  await mkdir(path.dirname(file),{recursive:true});await writeFile(file,item.content||'asset-bytes');
  const {content:_content,...meta}=item;
  projectAssets.push({...meta,name:path.basename(item.relativePath),relativePath:item.relativePath,path:file});
 }
 const p=w.create({aspect:'16:9',title:'审片项目',brief:'测试审片返修',config,assets:projectAssets});
 return {w,store,p,renderer,renderCalls,sceneRenderCalls,codexCalls,claudeCalls,dir};
}

async function toDelivery(w,store,p){
 w.start(p.id);await w.tick();await w.tick();
 w.approve(p.id,'plan',store.get(p.id).revisions.plan.hash);
 await w.tick();await w.tick();
 const board=store.get(p.id);
 assert.equal(board.status,'PRODUCTION',board.error);
 w.approve(p.id,'storyboard',board.revisions.storyboard.hash);
 await w.tick();
 const delivered=store.get(p.id);
 assert.equal(delivered.status,'DELIVERY_REVIEW',delivered.error);
 return delivered;
}
async function complete(w,store,p){
 const delivered=await toDelivery(w,store,p);
 w.approve(p.id,'production',delivered.revisions.production.hash);
 await w.tick();
 assert.equal(store.get(p.id).status,'COMPLETED');
 return store.get(p.id);
}

test('审片台：新建带圈注的意见并交给本机 Codex，只重渲该镜并保留新版本待人工复核',async t=>{
 const {w,store,p,renderCalls,sceneRenderCalls,codexCalls,dir}=await setup(t,{codexBehavior:async(task,ctx)=>{
  const file=path.join(ctx.cwd,'artifact.json');
  const next=JSON.parse(await readFile(file,'utf8'));
  next.scenes.find(scene=>scene.id==='s2').design='新版第二镜';
  await writeFile(file,JSON.stringify(next));
 }});
 const completed=await complete(w,store,p);
 const productionJobId=completed.revisions.production.jobId;
 const oldHash=completed.revisions.production.hash;
 const fullRendersBefore=renderCalls.length;
 const note=await w.createReviewNote(p.id,{stage:'production',sceneId:'s2',text:'把第二镜改成 SHIFT',timeSeconds:1.2,frame:36,markedImage:markedImage()});
 assert.equal(note.id,'N001');
 assert.equal(note.status,'待处理');
 const savedImage=path.join(dir,'projects',p.id,'review','notes','N001','marked.png');
 await access(savedImage);
 const dispatched=w.dispatchReviewNote(p.id,note.id);
 assert.equal(dispatched.status,'改中');
 let project=store.get(p.id);
 assert.equal(project.status,'REVISION_REQUIRED');
 assert.equal(project.outputJob,undefined);
 assert.equal(project.approvals.some(entry=>entry.stage==='production'),false);
 assert.equal(project.checkpoints.delivery.status,'pending');
 const job=store.next();
 assert.equal(job.stage,'review-repair');
 assert.equal(job.noteId,'N001');
 await w.tick();
 project=store.get(p.id);
 assert.equal(project.status,'DELIVERY_REVIEW',project.error);
 assert.equal(project.error,null);
 assert.equal(renderCalls.length,fullRendersBefore,'单镜返修不得重渲整片');
 assert.deepEqual(sceneRenderCalls.map(call=>call.sceneId),['s2']);
 assert.equal(codexCalls.length,1);
 assert.equal(codexCalls[0].task.images[0],savedImage);
 assert.equal(codexCalls[0].task.note.text,'把第二镜改成 SHIFT');
 assert.match(codexCalls[0].ctx.prompt,/只修改镜头 s2/);
 assert.match(codexCalls[0].ctx.prompt,/平台控制代码、数据库、审批记录[^。]*只读/);
 const review=project.review;
 const savedNote=review.notes.find(item=>item.id==='N001');
 assert.equal(savedNote.status,'待看');
 assert.deepEqual(savedNote.versions,['V001']);
 assert.equal(savedNote.replies.at(-1).from,'codex');
 assert.match(savedNote.replies.at(-1).text,/已修改第二镜/);
 const versions=review.versions.s2;
 assert.equal(versions.length,1);
 assert.equal(versions[0].id,'V001');
 assert.equal(versions[0].status,'待看');
 assert.equal((await readFile(path.join(dir,'projects',p.id,versions[0].file))).subarray(4,8).toString(),'ftyp');
 const revision=project.revisions.production;
 assert.notEqual(revision.hash,oldHash);
 assert.equal(revision.previewStale,true);
 assert.equal(revision.artifact.scenes.find(scene=>scene.id==='s2').design,'新版第二镜');
 assert.equal(revision.artifact.scenes.find(scene=>scene.id==='s1').design,'原设计一');
 assert.ok(revision.artifact.source,'返修后的产物必须保留可重渲的工程源码入口');
 assert.equal(project.checkpoints.delivery.status,'pending');
 assert.equal(project.approvals.some(entry=>entry.stage==='production'),false);
 // Previous full revision and preview stay in history, not presented as a new full review.
 assert.ok(project.revisionHistory.some(entry=>entry.stage==='production'&&entry.revision.jobId===productionJobId&&entry.revision.hash===oldHash));
 assert.notEqual(revision.jobId,productionJobId);
 await assert.rejects(access(path.join(dir,'projects',p.id,'previews',revision.jobId+'.mp4')),{code:'ENOENT'});
 assert.equal((await readFile(path.join(dir,'projects',p.id,'previews',productionJobId+'.mp4'))).subarray(4,8).toString(),'ftyp');
});

test('审片台：人工通过只确认意见与版本，不代替用户批准成片；再改后保留旧版本',async t=>{
 const {w,store,p,sceneRenderCalls}=await setup(t);
 await complete(w,store,p);
 const note=await w.createReviewNote(p.id,{stage:'production',sceneId:'s2',text:'第一轮修改'});
 w.dispatchReviewNote(p.id,note.id);
 await w.tick();
 let project=store.get(p.id);
 let saved=project.review.notes.find(item=>item.id==='N001');
 assert.equal(saved.status,'待看');
 const approved=w.respondReviewNote(p.id,'N001','approve');
 assert.equal(approved.status,'通过');
 project=store.get(p.id);
 assert.equal(project.review.versions.s2[0].status,'通过');
 assert.equal(project.checkpoints.delivery.status,'pending');
 assert.equal(project.approvals.some(entry=>entry.stage==='production'),false,'通过审片意见不等于批准成片');
 const reopened=w.respondReviewNote(p.id,'N001','reopen');
 assert.equal(reopened.status,'再改');
 w.dispatchReviewNote(p.id,'N001');
 await w.tick();
 project=store.get(p.id);
 assert.deepEqual(project.review.versions.s2.map(version=>version.id),['V001','V002']);
 assert.equal(project.review.versions.s2[0].status,'通过');
 assert.equal(project.review.versions.s2[1].status,'待看');
 assert.deepEqual(project.review.notes.find(item=>item.id==='N001').versions,['V001','V002']);
 assert.deepEqual(sceneRenderCalls.map(call=>call.sceneId),['s2','s2']);
});

test('审片台：返修改动其他镜头时仍写入版本，并在意见上提示需审核确认',async t=>{
 const {w,store,p,sceneRenderCalls}=await setup(t,{codexBehavior:async(task,ctx)=>{
  const file=path.join(ctx.cwd,'artifact.json');
  const next=JSON.parse(await readFile(file,'utf8'));
  next.scenes.find(scene=>scene.id==='s2').design='新版第二镜';
  next.scenes.find(scene=>scene.id==='s1').design='被擅自改动';
  await writeFile(file,JSON.stringify(next));
 }});
 await complete(w,store,p);
 const note=await w.createReviewNote(p.id,{stage:'production',sceneId:'s2',text:'只改第二镜'});
 w.dispatchReviewNote(p.id,note.id);
 await w.tick();
 const project=store.get(p.id);
 const saved=project.review.notes.find(item=>item.id==='N001');
 assert.equal(saved.status,'待看');
 assert.match(saved.hints.join('\n'),/其他镜头/);
 assert.ok(project.review.versions.s2);
 assert.equal(project.revisions.production.reviewRepair?.versionId,'V001');
 assert.equal(project.status,'DELIVERY_REVIEW');
});

test('审片台：镜头时长变化作为审核提示保留；未配置 Codex 时明确报错',async t=>{
 const changed=await setup(t,{codexBehavior:async(task,ctx)=>{
  const file=path.join(ctx.cwd,'artifact.json');
  const next=JSON.parse(await readFile(file,'utf8'));
  const scene=next.scenes.find(item=>item.id==='s2');
  scene.durationFrames=45;
  await writeFile(file,JSON.stringify(next));
 }});
 await complete(changed.w,changed.store,changed.p);
 const note=await changed.w.createReviewNote(changed.p.id,{stage:'production',sceneId:'s2',text:'改时长'});
 changed.w.dispatchReviewNote(changed.p.id,note.id);
 await changed.w.tick();
 let project=changed.store.get(changed.p.id);
 const saved=project.review.notes.find(item=>item.id==='N001');
 assert.equal(saved.status,'待看');
 assert.match(saved.hints.join('\n'),/起止时间或时长/);

 const missing=await setup(t,{withCodex:false});
 await complete(missing.w,missing.store,missing.p);
 missing.w.agents={};
 const second=await missing.w.createReviewNote(missing.p.id,{stage:'production',sceneId:'s2',text:'需要执行器'});
 missing.w.dispatchReviewNote(missing.p.id,second.id);
 await missing.w.tick();
 project=missing.store.get(missing.p.id);
 assert.equal(project.review.notes[0].status,'失败');
 assert.match(project.review.notes[0].log.at(-1).stage,/未配置审片返修执行器/);
});

test('审片台：保存归一化圈注形状，镜头通过/再改更新意见与版本状态',async t=>{
 const {w,store,p}=await setup(t);
 await complete(w,store,p);
 const note=await w.createReviewNote(p.id,{stage:'production',sceneId:'s2',text:'圈注位置要改',timeSeconds:0.8,shapes:[
  {type:'ellipse',points:[{x:-1,y:0.2},{x:0.5,y:1.8}]},
  {type:'arrow',points:[{x:0.1,y:0.1},{x:0.9,y:0.9}]},
  {type:'free',points:[{x:0.1,y:0.1},{x:0.2,y:0.2}]},
  {type:'bad',points:[{x:0.1,y:0.1}]},
 ],scope:'global'});
 assert.equal(note.scope,'global');
 assert.equal(note.shapes.length,3);
 assert.equal(note.shapes[0].type,'ellipse');
 assert.deepEqual(note.shapes[0].points,[{x:0,y:0.2},{x:0.5,y:1}]);
 assert.equal(note.shapes[2].type,'pen');
 w.dispatchReviewNote(p.id,note.id);
 await w.tick();
 let project=store.get(p.id);
 assert.equal(project.review.notes.find(item=>item.id==='N001').status,'待看');
 const approved=w.setReviewShotStatus(p.id,'s2',{stage:'production',status:'通过'});
 assert.equal(approved.shotStatus.s2.status,'通过');
 project=store.get(p.id);
 assert.equal(project.review.notes.find(item=>item.id==='N001').status,'通过');
 assert.equal(project.review.versions.s2[0].status,'通过');
 // Reopen with a supplement creates a new 再改 note and marks the shot 待改.
 w.setReviewShotStatus(p.id,'s2',{stage:'production',status:'再改',text:'第二镜标题再大一点',timeSeconds:1.1,frame:33});
 project=store.get(p.id);
 assert.equal(project.review.shotStatus.s2.status,'待改');
 const reopened=project.review.notes.find(item=>item.id==='N002');
 assert.ok(reopened);
 assert.equal(reopened.status,'再改');
 assert.equal(reopened.text,'第二镜标题再大一点');
 assert.equal(reopened.frame,33);
 // Reopening a note keeps the user's supplement as a reply.
 w.respondReviewNote(p.id,'N002','reopen','只改字大小');
 project=store.get(p.id);
 assert.equal(project.review.notes.find(item=>item.id==='N002').replies.at(-1).text,'只改字大小');
 assert.equal(project.review.notes.find(item=>item.id==='N002').replies.at(-1).from,'user');
});


test('审片台：可选择 Skill 动效卡并校验真实卡片，交给 Codex 时带入卡片源码与套用要求',async t=>{
 const cards=[{id:'alt-block-lines',name:'双色块对句',category:'字幕花字',description:'两行对句错峰出现',source:'template/cards/alt-block-lines.tsx',preview:true,previewKind:'html',thumb:true}];
 const {w,store,p,codexCalls,dir}=await setup(t,{motionCards:cards,codexBehavior:async(task,ctx)=>{
  const file=path.join(ctx.cwd,'artifact.json');
  const next=JSON.parse(await readFile(file,'utf8'));
  const scene=next.scenes.find(item=>item.id==='s2');
  scene.design='新版第二镜';scene.motionRefs=['alt-block-lines'];
  await writeFile(file,JSON.stringify(next));
 }});
 await complete(w,store,p);
 await assert.rejects(()=>w.createReviewNote(p.id,{stage:'production',sceneId:'s2',motionCard:{skill:'alternative',id:'not-a-card'}}),/动效卡不存在/);
 await assert.rejects(()=>w.createReviewNote(p.id,{stage:'production',sceneId:'s2',motionCard:{skill:'other-skill',id:'alt-block-lines'}}),/只能套用当前 Skill 的动效卡/);
 const note=await w.createReviewNote(p.id,{stage:'production',sceneId:'s2',motionCard:{skill:'alternative',id:'alt-block-lines'}});
 assert.equal(note.text,'套用动效卡「双色块对句」');
 assert.deepEqual({skill:note.motionCard.skill,id:note.motionCard.id,name:note.motionCard.name},{skill:'alternative',id:'alt-block-lines',name:'双色块对句'});
 assert.equal(note.motionCard.source,'template/cards/alt-block-lines.tsx');
 w.dispatchReviewNote(p.id,note.id);
 await w.tick();
 const project=store.get(p.id);
 assert.equal(project.review.notes[0].status,'待看');
 assert.equal(project.review.versions.s2[0].motionCard.id,'alt-block-lines');
 assert.equal(codexCalls.length,1);
 assert.equal(codexCalls[0].task.motionCard.id,'alt-block-lines');
 assert.match(codexCalls[0].ctx.prompt,/指定套用动效卡/);
 assert.match(codexCalls[0].ctx.prompt,/双色块对句/);
 assert.match(codexCalls[0].ctx.prompt,/必须真实套用这张卡/);
 assert.match(codexCalls[0].ctx.prompt,/template\/cards\/alt-block-lines\.tsx/);
 assert.ok(codexCalls[0].ctx.readDirs.some(item=>item.endsWith('fixture-skill')));
});


test('审片台：所选素材必须真实存在，交给 Codex 时要求在当前镜实际使用',async t=>{
 const assetPath='assets/images/cover.png';
 const {w,store,p,codexCalls}=await setup(t,{assets:[{relativePath:assetPath,type:'image',content:'fake-png'}],codexBehavior:async(task,ctx)=>{
  const file=path.join(ctx.cwd,'artifact.json');
  const next=JSON.parse(await readFile(file,'utf8'));
  const scene=next.scenes.find(item=>item.id==='s2');
  scene.design='新版第二镜';scene.assets=[assetPath];
  await writeFile(file,JSON.stringify(next));
 }});
 await complete(w,store,p);
 await assert.rejects(()=>w.createReviewNote(p.id,{stage:'production',sceneId:'s2',assets:[{relativePath:'assets/images/missing.png'}]}),/不存在于当前项目/);
 const note=await w.createReviewNote(p.id,{stage:'production',sceneId:'s2',assets:[{relativePath:assetPath}]});
 assert.equal(note.text,'使用素材：cover.png');
 assert.deepEqual(note.assets.map(asset=>asset.relativePath),[assetPath]);
 assert.equal(note.assets[0].type,'image');
 w.dispatchReviewNote(p.id,note.id);
 await w.tick();
 const project=store.get(p.id);
 assert.equal(project.review.notes[0].status,'待看');
 assert.equal(project.review.versions.s2[0].assets[0].relativePath,assetPath);
 assert.equal(codexCalls.length,1);
 assert.equal(codexCalls[0].task.note.assets[0].relativePath,assetPath);
 assert.match(codexCalls[0].ctx.prompt,/指定使用素材/);
 assert.match(codexCalls[0].ctx.prompt,/本镜实际画面须引用\/展示这些素材/);
 assert.match(codexCalls[0].ctx.prompt,/cover\.png/);
 assert.match(codexCalls[0].ctx.prompt,/assets\/images\/cover\.png/);
});


test('审片台：返修产物未使用所选动效卡或素材时保留版本并在意见上提示',async t=>{
 const cards=[{id:'alt-block-lines',name:'双色块对句',category:'字幕花字',description:'两行对句错峰出现',source:'template/cards/alt-block-lines.tsx'}];
 const {w,store,p}=await setup(t,{motionCards:cards});
 await complete(w,store,p);
 const note=await w.createReviewNote(p.id,{stage:'production',sceneId:'s2',motionCard:{skill:'alternative',id:'alt-block-lines'}});
 w.dispatchReviewNote(p.id,note.id);
 await w.tick();
 let project=store.get(p.id);
 let saved=project.review.notes.find(item=>item.id===note.id);
 assert.equal(saved.status,'待看');
 assert.match(saved.hints.join('\n'),/未登记所选动效卡/);
 assert.ok(project.review.versions.s2);

 const assetPath='assets/images/cover.png';
 const assetProject=await setup(t,{assets:[{relativePath:assetPath,type:'image',content:'fake-png'}]});
 await complete(assetProject.w,assetProject.store,assetProject.p);
 const assetNote=await assetProject.w.createReviewNote(assetProject.p.id,{stage:'production',sceneId:'s2',assets:[{relativePath:assetPath}]});
 assetProject.w.dispatchReviewNote(assetProject.p.id,assetNote.id);
 await assetProject.w.tick();
 project=assetProject.store.get(assetProject.p.id);
 saved=project.review.notes.find(item=>item.id===assetNote.id);
 assert.equal(saved.status,'待看');
 assert.match(saved.hints.join('\n'),/未引用所选素材/);
 assert.ok(project.review.versions.s2);
});

test('审片台：单镜返修后需要核验整片预览才可批准成片',async t=>{
 const {w,store,p,renderCalls}=await setup(t);
 await complete(w,store,p);
 const note=await w.createReviewNote(p.id,{stage:'production',sceneId:'s2',text:'调整第二镜'});
 w.dispatchReviewNote(p.id,note.id);
 await w.tick();
 let project=store.get(p.id);
 let revision=project.revisions.production;
 assert.equal(revision.previewStale,true);
 assert.throws(()=>w.approve(p.id,'production',revision.hash),/核验|预览/);
 const rendersBefore=renderCalls.length;
 w.refreshPreview(p.id,{stage:'production'});
 await w.tick();
 project=store.get(p.id);
 revision=project.revisions.production;
 assert.equal(project.status,'DELIVERY_REVIEW',project.error);
 assert.equal(revision.previewStale,false);
 assert.ok(revision.previewRefreshedAt);
 assert.equal(renderCalls.length,rendersBefore+1);
 w.approve(p.id,'production',revision.hash);
 await w.tick();
 assert.equal(store.get(p.id).status,'COMPLETED',store.get(p.id).error);
});


test('审片台：素材附件保存结构化用途与片段范围，非法片段被拒绝',async t=>{
 const assetPath='assets/images/cover.png';
 const {w,store,p,codexCalls}=await setup(t,{assets:[{relativePath:assetPath,type:'image',duration:10,content:'fake-png'}],codexBehavior:async(task,ctx)=>{
  const file=path.join(ctx.cwd,'artifact.json');
  const next=JSON.parse(await readFile(file,'utf8'));
  const scene=next.scenes.find(item=>item.id==='s2');
  scene.design='新版第二镜';scene.assets=[assetPath];
  await writeFile(file,JSON.stringify(next));
 }});
 await complete(w,store,p);
 await assert.rejects(()=>w.createReviewNote(p.id,{stage:'production',sceneId:'s2',assets:[{relativePath:assetPath,startSeconds:5,endSeconds:2}]}),/结束时间必须晚于起始时间/);
 await assert.rejects(()=>w.createReviewNote(p.id,{stage:'production',sceneId:'s2',assets:[{relativePath:assetPath,startSeconds:0,endSeconds:20}]}),/超出素材时长/);
 const note=await w.createReviewNote(p.id,{stage:'production',sceneId:'s2',assets:[{relativePath:assetPath,role:'background',startSeconds:1,endSeconds:3}]});
 assert.equal(note.assets[0].role,'background');
 assert.equal(note.assets[0].startSeconds,1);
 assert.equal(note.assets[0].endSeconds,3);
 w.dispatchReviewNote(p.id,note.id);
 await w.tick();
 assert.equal(store.get(p.id).review.notes[0].status,'待看');
 assert.match(codexCalls[0].ctx.prompt,/用途：背景/);
 assert.match(codexCalls[0].ctx.prompt,/片段：1s–3s/);
});

test('审片台：可回退最新镜头版本，恢复源码备份与返修前整片版本',async t=>{
 const {w,store,p,dir}=await setup(t);
 await complete(w,store,p);
 const before=store.get(p.id).revisions.production;
 const note=await w.createReviewNote(p.id,{stage:'production',sceneId:'s2',text:'改动第二镜'});
 w.dispatchReviewNote(p.id,note.id);
 await w.tick();
 let project=store.get(p.id);
 assert.equal(project.revisions.production.artifact.scenes.find(scene=>scene.id==='s2').design,'新版第二镜');
 assert.equal(project.review.versions.s2[0].backups.some(item=>item.backup==='artifact.json.bak-N001'),true);
 const restored=w.rollbackReviewVersion(p.id,'s2','V001');
 assert.equal(restored.revision.hash,before.hash);
 assert.equal(restored.revision.jobId,before.jobId);
 project=store.get(p.id);
 assert.equal(project.review.versions.s2[0].status,'已回退');
 assert.equal(project.review.notes.find(item=>item.id==='N001').status,'再改');
 assert.equal(project.revisions.production.artifact.scenes.find(scene=>scene.id==='s2').design,'原设计二');
 const artifactFile=JSON.parse(await readFile(path.join(dir,'projects',p.id,'artifact.json'),'utf8'));
 assert.equal(artifactFile.scenes.find(scene=>scene.id==='s2').design,'原设计二');
});

test('审片台：任意镜头版本可设为当前版本并来回切换（NMT 式历史版本）',async t=>{
 let round=0;
 const {w,store,p,dir}=await setup(t,{codexBehavior:async(task,ctx)=>{
  round+=1;
  const file=path.join(ctx.cwd,'artifact.json');
  const next=JSON.parse(await readFile(file,'utf8'));
  next.scenes.find(scene=>scene.id==='s2').design=`第${round}版第二镜`;
  await writeFile(file+'.bak-'+task.note.id,await readFile(file));
  await writeFile(file,JSON.stringify(next));
  await writeFile(path.join(ctx.cwd,'src/index.tsx'),`animated round ${round}`);
 }});
 await complete(w,store,p);
 const first=await w.createReviewNote(p.id,{stage:'production',sceneId:'s2',text:'第一轮'});
 w.dispatchReviewNote(p.id,first.id);await w.tick();
 const second=await w.createReviewNote(p.id,{stage:'production',sceneId:'s2',text:'第二轮'});
 w.dispatchReviewNote(p.id,second.id);await w.tick();
 let project=store.get(p.id);
 assert.deepEqual(project.review.versions.s2.map(version=>version.id),['V001','V002']);
 assert.equal(project.review.currentVersions.s2,'V002');
 const sceneDesign=()=>store.get(p.id).revisions.production.artifact.scenes.find(scene=>scene.id==='s2').design;
 assert.equal(sceneDesign(),'第2版第二镜');

 const switched=await w.setReviewVersion(p.id,'s2','V001');
 assert.equal(switched.currentVersions.s2,'V001');
 project=store.get(p.id);
 assert.equal(sceneDesign(),'第1版第二镜');
 assert.equal(project.revisions.production.artifact.scenes.find(scene=>scene.id==='s1').design,'原设计一');
 assert.equal(project.revisions.production.previewStale,true);
 assert.equal(project.approvals.some(entry=>entry.stage==='production'),false);
 assert.equal(project.checkpoints.delivery.status,'pending');
 assert.ok(project.review.versions.s2.every(version=>version.status!=='已回退'));
 const artifactFile=JSON.parse(await readFile(path.join(dir,'projects',p.id,'artifact.json'),'utf8'));
 assert.equal(artifactFile.scenes.find(scene=>scene.id==='s2').design,'第1版第二镜');
 assert.equal(await readFile(path.join(dir,'projects',p.id,'src/index.tsx'),'utf8'),'animated round 1');

 await w.setReviewVersion(p.id,'s2','V002');
 assert.equal(sceneDesign(),'第2版第二镜');
 assert.equal(await readFile(path.join(dir,'projects',p.id,'src/index.tsx'),'utf8'),'animated round 2');

 await w.setReviewVersion(p.id,'s2','base');
 assert.equal(sceneDesign(),'原设计二');
 assert.equal(await readFile(path.join(dir,'projects',p.id,'src/index.tsx'),'utf8'),'animated');

 // 可以随时再切回任一版本，版本列表与片段都还在
 await w.setReviewVersion(p.id,'s2','V001');
 assert.equal(sceneDesign(),'第1版第二镜');
 project=store.get(p.id);
 assert.deepEqual(project.review.versions.s2.map(version=>version.id),['V001','V002']);
 assert.equal(project.review.currentVersions.s2,'V001');
 assert.equal((await readFile(path.join(dir,'projects',p.id,project.review.versions.s2[0].file))).subarray(4,8).toString(),'ftyp');
});


test('审片台：保存未圈注原图，可交给 Claude 改代码并生成新版本和进度信息',async t=>{
 const {w,store,p,claudeCalls,codexCalls,dir}=await setup(t,{withClaude:true});
 await complete(w,store,p);
 const frameImage='data:image/png;base64,'+Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a,1,2,3,4]).toString('base64');
 const marked=markedImage();
 const note=await w.createReviewNote(p.id,{stage:'production',sceneId:'s2',text:'交给 Claude 调整',timeSeconds:0.5,frameImage,markedImage:marked,assignee:'claude'});
 assert.equal(note.assignee,'claude');
 assert.equal(note.originalImage,'review/notes/N001/frame.png');
 assert.equal(note.markedImage,'review/notes/N001/marked.png');
 await access(path.join(dir,'projects',p.id,'review','notes','N001','frame.png'));
 await access(path.join(dir,'projects',p.id,'review','notes','N001','marked.png'));
 const dispatched=w.dispatchReviewNote(p.id,note.id);
 assert.equal(dispatched.owner,'Claude');
 assert.equal(dispatched.progressStage,'排队等待');
 assert.equal(dispatched.assignee,'claude');
 assert.equal(store.next().reviewAgent,'claude');
 await w.tick();
 const project=store.get(p.id);
 assert.equal(project.error,null,project.error);
 assert.equal(project.status,'DELIVERY_REVIEW');
 assert.equal(codexCalls.length,0);
 assert.equal(claudeCalls.length,1);
 assert.equal(claudeCalls[0].task.note.agent,'claude');
 assert.equal(claudeCalls[0].task.note.markedImage,note.markedImage);
 assert.equal(claudeCalls[0].task.note.originalImage,note.originalImage);
 assert.equal(claudeCalls[0].task.images.length,2);
 assert.equal(claudeCalls[0].task.images[0],path.join(dir,'projects',p.id,note.markedImage));
 assert.equal(claudeCalls[0].task.images[1],path.join(dir,'projects',p.id,note.originalImage));
 const saved=project.review.notes.find(item=>item.id==='N001');
 assert.equal(saved.status,'待看');
 assert.equal(saved.owner,'Claude');
 assert.equal(saved.assignee,'claude');
 assert.equal(saved.replies.at(-1).from,'claude');
 assert.ok(saved.claimedAt&&saved.doneAt);
 assert.equal(saved.eta,null);
 assert.match(saved.progressStage,/已更新 1 个受影响镜头 V001/);
 const version=project.review.versions.s2[0];
 assert.equal(version.agent,'claude');
 assert.equal(version.assignee,'claude');
 assert.equal(version.originalImage,note.originalImage);
});

test('审片台：勾选全片同类后允许修改其他镜头，但时间结构不变，并可通过版本快照切回',async t=>{
 const {w,store,p,codexCalls}=await setup(t,{codexBehavior:async(task,ctx)=>{
  const file=path.join(ctx.cwd,'artifact.json');
  const next=JSON.parse(await readFile(file,'utf8'));
  next.scenes.find(scene=>scene.id==='s2').design='新版第二镜';
  next.scenes.find(scene=>scene.id==='s1').design='全片同类修正后的第一镜';
  await writeFile(file+'.bak-'+task.note.id,await readFile(file));
  await writeFile(file,JSON.stringify(next));
  await writeFile(path.join(ctx.cwd,'src/index.tsx'),'animated global round');
 }});
 await complete(w,store,p);
 const note=await w.createReviewNote(p.id,{stage:'production',sceneId:'s2',text:'全片同类都改',scope:'global'});
 assert.equal(note.scope,'global');
 w.dispatchReviewNote(p.id,note.id);
 await w.tick();
 let project=store.get(p.id);
 assert.equal(project.error,null,project.error);
 assert.equal(project.review.notes.find(item=>item.id==='N001').status,'待看');
 assert.equal(project.revisions.production.artifact.scenes.find(scene=>scene.id==='s1').design,'全片同类修正后的第一镜');
 assert.equal(project.revisions.production.artifact.scenes.find(scene=>scene.id==='s2').design,'新版第二镜');
 assert.match(codexCalls[0].ctx.prompt,/全片同类都改/);
 const version=project.review.versions.s2[0];
 assert.equal(version.scope,'global');
 assert.equal(version.globalScenes.s1.design,'全片同类修正后的第一镜');
 assert.equal(version.globalScenes.s2.design,'新版第二镜');
 await w.setReviewVersion(p.id,'s2','base');
 let artifactFile=JSON.parse(await readFile(path.join(project.revisions.production.cwd,'artifact.json'),'utf8'));
 assert.equal(artifactFile.scenes.find(scene=>scene.id==='s1').design,'原设计一');
 assert.equal(artifactFile.scenes.find(scene=>scene.id==='s2').design,'原设计二');
 await w.setReviewVersion(p.id,'s2','V001');
 artifactFile=JSON.parse(await readFile(path.join(project.revisions.production.cwd,'artifact.json'),'utf8'));
 assert.equal(artifactFile.scenes.find(scene=>scene.id==='s1').design,'全片同类修正后的第一镜');
 assert.equal(artifactFile.scenes.find(scene=>scene.id==='s2').design,'新版第二镜');
});

test('审片台：按盘上产物推导每镜状态、片段缺失和源码变更过期',async t=>{
 const {w,store,p,dir}=await setup(t);
 await complete(w,store,p);
 const note=await w.createReviewNote(p.id,{stage:'production',sceneId:'s2',text:'生成可检查片段'});
 w.dispatchReviewNote(p.id,note.id);
 await w.tick();
 let project=store.get(p.id);
 const pipeline=w.reviewPipeline(project);
 assert.equal(pipeline.counts.total,2);
 assert.equal(pipeline.counts.通过,0);
 assert.equal(pipeline.shots.find(shot=>shot.id==='s2').current,'V001');
 assert.equal(pipeline.shots.find(shot=>shot.id==='s2').missing,false);
 assert.equal(pipeline.shots.find(shot=>shot.id==='s2').stale,false);
 const sourceFile=path.join(project.revisions.production.cwd,'artifact.json');
 const future=new Date(Date.now()+5000);
 await (await import('node:fs/promises')).utimes(sourceFile,future,future);
 let next=w.reviewPipeline(store.get(p.id));
 const shot2=next.shots.find(shot=>shot.id==='s2');
 assert.equal(shot2.stale,true);
 assert.ok(shot2.changedSources.some(item=>item.file==='artifact.json'));
 assert.equal(next.counts.stale>=1,true);
 const clipFile=path.join(dir,'projects',p.id,project.review.versions.s2[0].file);
 await rm(clipFile,{force:true});
 next=w.reviewPipeline(store.get(p.id));
 assert.equal(next.shots.find(shot=>shot.id==='s2').missing,true);
 assert.equal(next.counts.missing,pipeline.counts.missing+1,'缺失真实的当前镜头片段后必须新增一个缺失');
});

test('审片返修中 Codex 请求用户确认时暂停等待，不抛错拦截',async t=>{
 const {w,store,p,codexCalls}=await setup(t,{codexBehavior:async()=>{}});
 // 覆盖 codex 行为：第一轮只提问，不修改产物
 const original=w.agents.codex.execute;
 w.agents.codex.execute=async(task,ctx)=>{
  codexCalls.push({task,ctx});
  return {summary:'需要确认修改方式',interaction:{type:'question',question:'第二镜是保留原声还是重新配乐？'}};
 };
 const delivered=await toDelivery(w,store,p);
 const note=await w.createReviewNote(p.id,{stage:'production',sceneId:'s2',text:'第二镜节奏太快',timeSeconds:1.2,frame:36});
 w.dispatchReviewNote(p.id,note.id,'codex');
 await w.tick();
 const project=store.get(p.id);
 assert.equal(project.status,'WAITING_INPUT',project.error);
 assert.equal(store.next(),undefined);
 const pending=store.interactions(p.id).find(item=>item.status==='pending');
 assert.ok(pending);
 assert.match(pending.question,/保留原声/);
 assert.equal(pending.stage,'review-repair');
 assert.equal(pending.sceneId,undefined);
 const savedNote=project.review.notes.find(item=>item.id===note.id);
 assert.match(savedNote.progressStage,/需要你确认/);
 const running=store.jobs(p.id).find(job=>job.stage==='review-repair'&&job.status==='waiting');
 assert.ok(running);
 w.answerInteraction(p.id,pending.interactionId,pending.version,'保留原声');
 // 回答后回到排队阶段，不是被拦截失败
 assert.equal(store.get(p.id).status,'REVISION_REQUIRED');
 assert.ok(store.next());
 assert.ok(store.jobs(p.id).some(job=>job.resumeFromJobId===running.id));
 w.agents.codex.execute=original;
});
