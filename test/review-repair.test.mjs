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

async function setup(t,{codexBehavior,withCodex=true,motionCards=null,assets=[]}={}){
 const dir=await mkdtemp(path.join(os.tmpdir(),'studio-review-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const store=new Store(dir);t.after(()=>store.db.close());
 const renderCalls=[],sceneRenderCalls=[],codexCalls=[];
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
   await writeFile(path.join(ctx.cwd,'src/index.tsx'),'animated updated');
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
 const renderer={check:async()=>{},
  render:async(cwd,a,output,quality)=>{renderCalls.push({quality,scenes:a.scenes.map(s=>s.id)});await mkdir(path.dirname(output),{recursive:true});await writeFile(output,'full-preview')},
  renderScene:async(cwd,a,output,{sceneId})=>{sceneRenderCalls.push({sceneId,scenes:a.scenes.map(s=>s.id)});await mkdir(path.dirname(output),{recursive:true});await writeFile(output,'scene-clip:'+sceneId)},
 };
 const agents={replacement:agent,...(withCodex?{codex}:{})};
 const w=new Workflow({store,root:path.join(dir,'projects'),uploadsRoot:path.join(dir,'uploads'),agents,skills:{alternative:skill},artifacts:{indexed:new IndexedArtifactAdapter()},renderer});
 const config=Object.fromEntries(['plan','keyframes','storyboard','production'].map(stage=>[stage,{agent:'replacement',skill:'alternative',artifact:'indexed'}]));
 const projectAssets=[];
 for(const item of assets){
  const file=path.join(dir,'uploads',...String(item.relativePath).split('/'));
  await mkdir(path.dirname(file),{recursive:true});await writeFile(file,item.content||'asset-bytes');
  const {content:_content,...meta}=item;
  projectAssets.push({...meta,name:path.basename(item.relativePath),relativePath:item.relativePath,path:file});
 }
 const p=w.create({title:'审片项目',brief:'测试审片返修',config,assets:projectAssets});
 return {w,store,p,renderer,renderCalls,sceneRenderCalls,codexCalls,dir};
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
 assert.match(codexCalls[0].ctx.prompt,/禁止修改平台控制代码、数据库、审批记录/);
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
 assert.equal(await readFile(path.join(dir,'projects',p.id,versions[0].file),'utf8'),'scene-clip:s2');
 const revision=project.revisions.production;
 assert.notEqual(revision.hash,oldHash);
 assert.equal(revision.previewStale,true);
 assert.equal(revision.artifact.scenes.find(scene=>scene.id==='s2').design,'新版第二镜');
 assert.equal(revision.artifact.scenes.find(scene=>scene.id==='s1').design,'原设计一');
 assert.equal(project.checkpoints.delivery.status,'pending');
 assert.equal(project.approvals.some(entry=>entry.stage==='production'),false);
 // Previous full revision is kept in history; old full preview is copied under the new revision id.
 assert.ok(project.revisionHistory.some(entry=>entry.stage==='production'&&entry.revision.jobId===productionJobId&&entry.revision.hash===oldHash));
 assert.notEqual(revision.jobId,productionJobId);
 assert.equal(await readFile(path.join(dir,'projects',p.id,'previews',revision.jobId+'.mp4'),'utf8'),'full-preview');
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

test('审片台：Codex 意外改动其他镜头时拒绝写入版本并标记失败',async t=>{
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
 assert.equal(saved.status,'失败');
 assert.match(saved.log.at(-1).stage,/其他镜头|其他已批准镜头/);
 assert.equal(project.review.versions.s2,undefined);
 assert.equal(sceneRenderCalls.length,0);
 assert.equal(project.status,'DELIVERY_REVIEW');
 assert.equal(project.error?true:false,true);
 assert.equal(project.revisions.production.reviewRepair,undefined);
});

test('审片台：不修改镜头起止时间；未配置 Codex 时明确报错',async t=>{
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
 assert.equal(project.review.notes.find(item=>item.id==='N001').status,'失败');
 assert.match(project.review.notes.find(item=>item.id==='N001').log.at(-1).stage,/不得修改该镜的起止时间与时长/);

 const missing=await setup(t,{withCodex:false});
 await complete(missing.w,missing.store,missing.p);
 const second=await missing.w.createReviewNote(missing.p.id,{stage:'production',sceneId:'s2',text:'需要 codex'});
 missing.w.dispatchReviewNote(missing.p.id,second.id);
 await missing.w.tick();
 project=missing.store.get(missing.p.id);
 assert.equal(project.review.notes[0].status,'失败');
 assert.match(project.review.notes[0].log.at(-1).stage,/未配置 Codex 执行器/);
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
 assert.match(codexCalls[0].ctx.prompt,/必须在本镜实际画面中引用\/展示这些素材/);
 assert.match(codexCalls[0].ctx.prompt,/cover\.png/);
 assert.match(codexCalls[0].ctx.prompt,/assets\/images\/cover\.png/);
});


test('审片台：返修产物未真正使用所选动效卡或素材时标记失败',async t=>{
 const cards=[{id:'alt-block-lines',name:'双色块对句',category:'字幕花字',description:'两行对句错峰出现',source:'template/cards/alt-block-lines.tsx'}];
 const {w,store,p}=await setup(t,{motionCards:cards});
 await complete(w,store,p);
 const note=await w.createReviewNote(p.id,{stage:'production',sceneId:'s2',motionCard:{skill:'alternative',id:'alt-block-lines'}});
 w.dispatchReviewNote(p.id,note.id);
 await w.tick();
 let project=store.get(p.id);
 let saved=project.review.notes.find(item=>item.id===note.id);
 assert.equal(saved.status,'失败');
 assert.match(saved.log.at(-1).stage,/没有套用所选动效卡/);
 assert.equal(project.review.versions.s2,undefined);

 const assetPath='assets/images/cover.png';
 const assetProject=await setup(t,{assets:[{relativePath:assetPath,type:'image',content:'fake-png'}]});
 await complete(assetProject.w,assetProject.store,assetProject.p);
 const assetNote=await assetProject.w.createReviewNote(assetProject.p.id,{stage:'production',sceneId:'s2',assets:[{relativePath:assetPath}]});
 assetProject.w.dispatchReviewNote(assetProject.p.id,assetNote.id);
 await assetProject.w.tick();
 project=assetProject.store.get(assetProject.p.id);
 saved=project.review.notes.find(item=>item.id===assetNote.id);
 assert.equal(saved.status,'失败');
 assert.match(saved.log.at(-1).stage,/没有使用所选素材/);
});

test('审片台：单镜返修后必须先重新合成整片预览才能批准成片',async t=>{
 const {w,store,p,renderCalls}=await setup(t);
 await complete(w,store,p);
 const note=await w.createReviewNote(p.id,{stage:'production',sceneId:'s2',text:'调整第二镜'});
 w.dispatchReviewNote(p.id,note.id);
 await w.tick();
 let project=store.get(p.id);
 let revision=project.revisions.production;
 assert.equal(revision.previewStale,true);
 const rendersBefore=renderCalls.length;
 assert.throws(()=>w.approve(p.id,'production',revision.hash),/重新合成整片预览/);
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
 assert.equal(await readFile(path.join(dir,'projects',p.id,project.review.versions.s2[0].file),'utf8'),'scene-clip:s2');
});
