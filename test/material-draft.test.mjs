import {writePreviewVideo} from './fixtures/real-preview.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm,access} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {Store} from '../apps/server/src/database/store.ts';
import {Workflow} from '../apps/server/src/workflow/machine.ts';
import {IndexedArtifactAdapter} from '../apps/server/src/artifacts/collector.ts';
import {validatePlan} from '../packages/shared/src/contracts.ts';

const plan=()=>({schemaVersion:2,understanding:{summary:'我的素材开场'},style:{direction:'亮色现代'},assets:{existing:[],needs:[{id:'n_img',kind:'image',description:'缺少的产品图',purpose:'第二镜',scenes:['s2'],status:'to_retrieve'}]},scenes:[
 {id:'s1',purpose:'开场',narration:'第一句文案',visual:'大标题推入',durationSeconds:1},
 {id:'s2',purpose:'展开',narration:'第二句文案',visual:'图片放大',durationSeconds:1},
],skillSources:[]});
const script=()=>({source:'用户文字需求',format:'script',paragraphs:[
 {id:'p1',narration:'第一句文案',startSeconds:0,endSeconds:1,sceneId:'s1',visualIntent:'大标题推入'},
 {id:'p2',narration:'第二句文案',startSeconds:1,endSeconds:2,sceneId:'s2',visualIntent:'图片放大'},
]});
const storyboard=()=>({schemaVersion:1,fps:12,width:320,height:180,scenes:[
 {id:'s1',startFrame:0,durationFrames:12,narration:'第一句文案',design:'大标题推入',assets:[]},
 {id:'s2',startFrame:12,durationFrames:12,narration:'第二句文案',design:'图片放大',assets:[]},
]});
const html=(color='#3388ff')=>`<!doctype html><meta charset="utf-8"><style>html,body{margin:0;width:320px;height:180px;background:#111}#box{position:absolute;width:40px;height:40px;background:${color}}</style><div id="box"></div><script>window.ready=Promise.resolve(true);window.CUES=[];window.renderAt=t=>{document.querySelector('#box').style.left=(20+Math.round(t*12)*8)+'px'};window.renderAt(0)</script>`;
const nmt=()=>({entry:'s1.html',scenes:{s1:{entry:'s1.html'},s2:{entry:'s2.html'}},audioTracks:[]});

async function setup(t,{rendererBehavior,agentIssues,completeDraft=false,completeOnContinuation=false,completeOnFeedback=false}={}){
 const dir=await mkdtemp(path.join(os.tmpdir(),'studio-material-draft-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const store=new Store(dir);t.after(()=>store.db.close());
 const calls=[];const renderCalls=[];
 const agent={id:'replacement',check:async()=>{},execute:async(task,{cwd,prompt,onLog,...options})=>{
  calls.push({task,cwd,prompt,options});
  if(task.stage==='plan'){
   await writeFile(path.join(cwd,'creative-plan.json'),JSON.stringify(plan()));
   await writeFile(path.join(cwd,'creative-script.json'),JSON.stringify(script()));
   if(completeDraft){
    await writeFile(path.join(cwd,'storyboard.json'),JSON.stringify(storyboard()));
    await writeFile(path.join(cwd,'s1.html'),html());await writeFile(path.join(cwd,'s2.html'),html('#ff8833'));
    await writeFile(path.join(cwd,'studio-artifacts.json'),JSON.stringify({engine:'nmt',storyboard:'storyboard.json',nmt:nmt()}));
   }
   await writeFile(path.join(cwd,'draft-issues.json'),JSON.stringify({issues:[{kind:'asset',sceneId:'s2',message:'缺一张产品图',source:'agent'},...(agentIssues||[])]}));
  }else if((task.intent==='revision'||task.stage==='plan-update')&&(completeOnContinuation||(completeOnFeedback&&task.feedback?.length))){
   await writeFile(path.join(cwd,'storyboard.json'),JSON.stringify(storyboard()));
   await writeFile(path.join(cwd,'s1.html'),html());await writeFile(path.join(cwd,'s2.html'),html('#ff8833'));
   await writeFile(path.join(cwd,'studio-artifacts.json'),JSON.stringify({engine:'nmt',storyboard:'storyboard.json',nmt:nmt()}));
  }
  return {workDir:cwd,summary:'初稿完成'};
 }};
 const renderer={check:async()=>{},
  render:async(cwd,a,output,quality,options={})=>{
   renderCalls.push({quality,partial:options.partial,forceSingleSample:options.forceSingleSample,scenes:a.scenes.map(s=>s.id)});
   if(rendererBehavior)return rendererBehavior({cwd,a,output,quality,options});
   await writePreviewVideo(cwd,a,output,quality);
   return {captures:0,reusedScenes:a.scenes.map(s=>s.id),renderedScenes:[]};
  }};
 const w=new Workflow({store,root:path.join(dir,'projects'),uploadsRoot:path.join(dir,'uploads'),agents:{replacement:agent},artifacts:{indexed:new IndexedArtifactAdapter()},renderer,defaults:{storyboard:{agent:'replacement',artifact:'indexed'}}});
 const p=w.create({aspect:'16:9',title:'素材创作',brief:'用我的图片做一支视频',preset:'chaipian-remake'});
 return {w,store,p,calls,renderCalls,dir};
}

test('素材创作方案已有探索性 HTML 工程时发布实时预览，不强制渲染 MP4',async t=>{
 const {w,store,p,renderCalls}=await setup(t,{completeDraft:true});
 w.start(p.id);await w.tick();await w.tick();
 const current=store.get(p.id);
 assert.equal(current.status,'PLAN_REVIEW',current.error);
 assert.equal(current.revisions.plan.artifact?.renderEngine,'nmt');
 assert.equal(current.revisions.plan.draft.preview,null);
 assert.equal(current.revisions.plan.draft.livePreview.kind,'nmt');
 assert.equal(current.revisions.plan.draft.livePreview.verified,false,'无浏览器验证环境时不能冒充已验证');
 assert.equal(renderCalls.length,0);
 assert.equal(current.checkpoints.plan.status,'pending');
});

test('素材创作只交可审核方案即等待审批，不因缺少初稿自动续作',async t=>{
 const {w,store,p,calls}=await setup(t,{completeOnContinuation:true});
 w.start(p.id);await w.tick();await w.tick();
 const current=store.get(p.id);
 assert.equal(current.status,'PLAN_REVIEW',current.error);
 assert.equal(current.revisions.plan.draft.preview,null);
 assert.equal(current.revisions.plan.draft.livePreview,null);
 assert.deepEqual(calls.map(call=>call.task.stage),['plan']);
 assert.equal(store.next(),undefined);
});

test('已有三份 JSON 的项目可继续制作初稿，无需重新规划',async t=>{
 const {w,store,p,calls}=await setup(t,{completeOnFeedback:true});
 w.start(p.id);await w.tick();await w.tick();
 const before=store.get(p.id);
 assert.equal(before.revisions.plan.draft.preview,null);
 w.submitDraftFeedback(p.id,{text:'沿用现有方案继续制作可审初稿'});
 await w.tick();
 const current=store.get(p.id);
 assert.equal(current.status,'PLAN_REVIEW',current.error);
 assert.equal(current.revisions.plan.draft.preview,null);
 assert.equal(current.revisions.plan.draft.livePreview.kind,'nmt');
 assert.ok(calls.some(call=>call.task.intent==='revision'&&call.task.feedback?.some(item=>item.text.includes('沿用现有方案'))));
 assert.deepEqual(current.revisions.plan.plan.scenes.map(scene=>scene.narration),before.revisions.plan.plan.scenes.map(scene=>scene.narration));
});

test('素材创作方案：Agent 只交结构化文件时仍保留问题清单供继续制作',async t=>{
 const {w,store,p,calls,renderCalls}=await setup(t);
 w.start(p.id);await w.tick();await w.tick();
 const x=store.get(p.id);
 assert.equal(x.status,'PLAN_REVIEW',x.error);
 const planCall=calls.find(call=>call.task.stage==='plan');
 assert.ok(planCall,'plan Agent 未执行');
 assert.doesNotMatch(planCall.prompt,/SKILL\.md/);
 assert.match(planCall.prompt,/可审核的创作方案/);
 assert.match(planCall.prompt,/完整视频制作在方案获批后进行/);
 assert.match(planCall.prompt,/window\.renderAt/);
 assert.equal(renderCalls.length,0,'方案阶段不应等待视频渲染');
 const draft=x.revisions.plan.draft;
 assert.equal(draft.preview,null);
 assert.equal(draft.playerUrl,null);
 assert.ok(draft.issues.some(issue=>issue.message==='缺一张产品图'&&issue.sceneId==='s2'));
 assert.ok(x.assetNeeds.some(need=>need.id==='n_img'&&need.status==='to_retrieve'));
 assert.equal(draft.issues.some(issue=>issue.kind==='voiceover'),false,'未要求配音不自动添加缺口');
 assert.equal(x.revisions.plan.artifact,null,'计划不是可播放产物');
 assert.deepEqual(draft.failedScenes,[]);
 assert.equal(x.revisions.plan.artifactManifest,null);
 assert.equal(draft.livePreview,null);
 assert.equal(x.revisions.plan.hash.length>0,true);
 assert.equal(x.checkpoints.plan.status,'pending');
 assert.equal(store.interactions(p.id).length,0);
 assert.equal(x.script.paragraphs.length,2);
 assert.equal(x.assets.filter(a=>a.relativePath==="s1.html").length,0);
});

test('素材创作方案：渲染失败延后到方案批准后的完整初稿阶段',async t=>{
 const {w,store,p}=await setup(t,{rendererBehavior:async()=>{throw Object.assign(new Error('镜头 s2 渲染失败：boom'),{failedScenes:['s2'],renderErrors:[{sceneId:'s2',error:'boom'}]})}});
 w.start(p.id);await w.tick();await w.tick();
 let x=store.get(p.id);
 assert.equal(x.status,'PLAN_REVIEW',x.error);
 assert.deepEqual(x.revisions.plan.draft.failedScenes,[]);
 assert.equal(x.revisions.plan.draft.preview,null);
 assert.equal(x.revisions.plan.draft.issues.some(issue=>issue.kind==='render'),false);
 assert.doesNotThrow(()=>w.approve(p.id,'plan',x.revisions.plan.hash,{confirmOpenNeeds:true}));
 assert.equal(store.get(p.id).checkpoints.plan.status,'approved');
 x=store.get(p.id);
 assert.equal(x.checkpoints.plan.status,'approved');
});

test('素材创作方案：不为每镜生成工程快照',async t=>{
 const {w,store,p}=await setup(t);
 w.start(p.id);await w.tick();await w.tick();
 const x=store.get(p.id);
 const snapshots=x.revisions.plan.draft.sceneSnapshots;
 assert.deepEqual(Object.keys(snapshots),[]);
 // 方案阶段只保存可审核的脚本与问题清单。
 const projectDir=w.projectDirFor(x);
 await access(path.join(projectDir,'creative-script.json'));
 await access(path.join(projectDir,'draft-issues.json'));
});

test('素材创作可选整片风格库：风格快照写入项目，STYLE.md 与海报注入上下文并进入任务提示',async t=>{
 const styleRoot=await mkdtemp(path.join(os.tmpdir(),'material-style-'));t.after(()=>rm(styleRoot,{recursive:true,force:true}));
 const styleDir=path.join(styleRoot,'styles','paper-popup');await mkdir(styleDir,{recursive:true});
 await writeFile(path.join(styleRoot,'styles','README.md'),'# styles');
 await writeFile(path.join(styleDir,'style.json'),JSON.stringify({slug:'paper-popup',en:'Paper Pop-up Book',cn:'纸片立体书',category_en:'3D & Miniature',category_cn:'立体微缩',film:'Pip',film_cn:'小精灵',line:'A pop-up book.',line_cn:'立体书打开。',uses:["Children's books","Game trailers"]}));
 await writeFile(path.join(styleDir,'STYLE.md'),'# Paper Pop-up Book\n风格规则正文');
 await writeFile(path.join(styleDir,'poster.jpg'),'jpg');
 const previous=process.env.STYLE_LIBRARY_ROOT;process.env.STYLE_LIBRARY_ROOT=styleRoot;
 t.after(()=>{if(previous===undefined)delete process.env.STYLE_LIBRARY_ROOT;else process.env.STYLE_LIBRARY_ROOT=previous});
 const {w,store,p,calls}=await setup(t);
 const project=store.get(p.id);
 const style={styleId:'paper-popup',library:'lemo-opuscar',libraryTitle:'Lemo-Opuscar 风格库',name:'Paper Pop-up Book',nameCn:'纸片立体书',category:'立体微缩',film:'Pip',filmCn:'小精灵',line:'A pop-up book.',lineCn:'立体书打开。',uses:["Children's books","Game trailers"],attribution:'Lemo-Opuscar by Lemomo (LemoLab)'};
 project.template={...project.template,styleLibrary:'lemo-opuscar',style};
 store.save(project);
 w.start(p.id);await w.tick();await w.tick();
 const x=store.get(p.id);
 assert.equal(x.status,'PLAN_REVIEW',x.error);
 const planCall=calls.find(call=>call.task.stage==='plan');
 const context=JSON.parse(await readFile(path.join(planCall.cwd,'skills_producer/context/task.json'),'utf8'));
 assert.match(context.styleGuidance,/整片风格参考 · 风格库/);
 assert.match(context.styleGuidance,/纸片立体书 · Paper Pop-up Book/);
 assert.match(context.styleGuidance,/skills_producer\/context\/style\/STYLE\.md/);
 assert.match(context.styleGuidance,/skills_producer\/context\/style\/poster\.jpg/);
 assert.doesNotMatch(planCall.prompt,/纸片立体书/);
 assert.equal(await readFile(path.join(planCall.cwd,'skills_producer','context','style','STYLE.md'),'utf8'),'# Paper Pop-up Book\n风格规则正文');
 assert.equal(await readFile(path.join(planCall.cwd,'skills_producer','context','style','poster.jpg'),'utf8'),'jpg');
 assert.equal(x.template.styleLibrary,'lemo-opuscar');
 assert.ok(!JSON.stringify(x.template).includes('风格规则正文'));
});

test('素材创作方案：首次 plan 必须先生成素材清单',async t=>{
 const {w,store,p,calls}=await setup(t);
 w.start(p.id);await w.tick();await w.tick();
 const x=store.get(p.id);
 assert.equal(x.status,'PLAN_REVIEW',x.error);
 assert.ok(x.assetManifest&&Array.isArray(x.assetManifest.assets),'新项目跳过 analysis 后仍应生成 asset-manifest');
 const cwd=calls[0].cwd;
 await access(path.join(cwd,'skills_producer','context','asset-manifest.json'));
});

test('素材创作：方案转发只带契约字段，完整原文留档；只改画面描述不改变审批哈希',async t=>{
 const {planDecision} = await import('../packages/shared/src/contracts.ts');
 const {w,store,p}=await setup(t);
 w.start(p.id);await w.tick();await w.tick();
 const x=store.get(p.id);
 assert.equal(x.status,'PLAN_REVIEW',x.error);
 const projectDir=w.projectDirFor(x);
 const full=JSON.parse(await readFile(path.join(projectDir,'creative-plan.json'),'utf8'));
 assert.equal(full.scenes[0].visual,'大标题推入');
 await assert.rejects(access(path.join(projectDir,'.studio','creative-plan.full.json')),{code:'ENOENT'});
 // 只改镜头实现描述（visual/motion）不改变审批哈希。
 const edited=JSON.parse(JSON.stringify(x.revisions.plan.plan));
 edited.scenes[0].visual='完全不同的动效描述';
 edited.scenes[0].motion=[{kind:'motion_recipe',id:'x'}];
 assert.equal(planDecision(edited).scenes[0].visual,undefined);
 assert.equal(planDecision(edited).scenes[0].motion,undefined);
 assert.equal(JSON.stringify(planDecision(edited)),JSON.stringify(planDecision(x.revisions.plan.plan)));
 // 改口播/时长/素材则进入决策并改变哈希。
 const changed=JSON.parse(JSON.stringify(edited));
 changed.scenes[0].durationSeconds=5;
 assert.notEqual(JSON.stringify(planDecision(changed)),JSON.stringify(planDecision(edited)));
});
