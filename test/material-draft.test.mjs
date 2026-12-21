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

async function setup(t,{rendererBehavior,agentIssues}={}){
 const dir=await mkdtemp(path.join(os.tmpdir(),'studio-material-draft-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const store=new Store(dir);t.after(()=>store.db.close());
 const calls=[];const renderCalls=[];
 const agent={id:'replacement',check:async()=>{},execute:async(task,{cwd,prompt,onLog,...options})=>{
  calls.push({task,cwd,prompt,options});
  if(task.stage==='plan'){
   await writeFile(path.join(cwd,'creative-plan.json'),JSON.stringify(plan()));
   await writeFile(path.join(cwd,'creative-script.json'),JSON.stringify(script()));
   await writeFile(path.join(cwd,'storyboard.json'),JSON.stringify(storyboard()));
   await writeFile(path.join(cwd,'s1.html'),html());await writeFile(path.join(cwd,'s2.html'),html('#ff8833'));
   await writeFile(path.join(cwd,'studio-artifacts.json'),JSON.stringify({engine:'nmt',storyboard:'storyboard.json',nmt:nmt()}));
   await writeFile(path.join(cwd,'draft-issues.json'),JSON.stringify({issues:[{kind:'asset',sceneId:'s2',message:'缺一张产品图',source:'agent'},...(agentIssues||[])]}));
  }
  return {workDir:cwd,summary:'初稿完成'};
 }};
 const renderer={check:async()=>{},
  render:async(cwd,a,output,quality,options={})=>{
   renderCalls.push({quality,partial:options.partial,forceSingleSample:options.forceSingleSample,scenes:a.scenes.map(s=>s.id)});
   if(rendererBehavior)return rendererBehavior({cwd,a,output,quality,options});
   await mkdir(path.dirname(output),{recursive:true});await writeFile(output,'preview-bytes');
   return {captures:0,reusedScenes:a.scenes.map(s=>s.id),renderedScenes:[]};
  }};
 const w=new Workflow({store,root:path.join(dir,'projects'),uploadsRoot:path.join(dir,'uploads'),agents:{replacement:agent},artifacts:{indexed:new IndexedArtifactAdapter()},renderer,defaults:{storyboard:{agent:'replacement',artifact:'indexed'}}});
 const p=w.create({aspect:'16:9',title:'素材创作',brief:'用我的图片做一支视频',preset:'chaipian-remake'});
 return {w,store,p,calls,renderCalls,dir};
}

test('素材创作方案：一次执行到达方案审稿，先产出结构化初稿，不等待视频渲染',async t=>{
 const {w,store,p,calls,renderCalls}=await setup(t);
 w.start(p.id);await w.tick();await w.tick();
 const x=store.get(p.id);
 assert.equal(x.status,'PLAN_REVIEW',x.error);
 const planCall=calls.find(call=>call.task.stage==='plan');
 assert.ok(planCall,'plan Agent 未执行');
 assert.doesNotMatch(planCall.prompt,/SKILL\.md/);
 assert.equal(planCall.options.minimalResources,true,'内建素材创作应精简挂载外部 Skill/插件');
 assert.match(planCall.prompt,/不要中途停下来等待确认|不要使用交互协议/);
 assert.match(planCall.prompt,/renderAt/);
 assert.equal(renderCalls.length,0,'方案阶段不应等待视频渲染');
 const draft=x.revisions.plan.draft;
 assert.equal(draft.preview,null);
 assert.equal(draft.playerUrl,null);
 assert.ok(draft.issues.some(issue=>issue.message==='缺一张产品图'&&issue.sceneId==='s2'));
 assert.ok(draft.issues.some(issue=>issue.kind==='voiceover'&&/配音/.test(issue.message)));
 assert.equal(x.revisions.plan.artifact.requireAudio,false);
 assert.deepEqual(draft.failedScenes,[]);
 assert.ok(x.revisions.plan.artifact.renderEngine==='nmt');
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

test('素材创作初稿：每镜生成内容哈希快照，供局部更新定位变化镜头',async t=>{
 const {w,store,p}=await setup(t);
 w.start(p.id);await w.tick();await w.tick();
 const x=store.get(p.id);
 const snapshots=x.revisions.plan.draft.sceneSnapshots;
 assert.deepEqual(Object.keys(snapshots).sort(),['s1','s2']);
 assert.notEqual(snapshots.s1,snapshots.s2);
 // 初稿产物保存到项目目录，便于审稿页与实时预览。
 const projectDir=w.projectDirFor(x);
 await access(path.join(projectDir,'storyboard.json'));
 await access(path.join(projectDir,'studio-artifacts.json'));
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
 assert.match(planCall.prompt,/整片风格参考 · 风格库/);
 assert.match(planCall.prompt,/纸片立体书 · Paper Pop-up Book/);
 assert.match(planCall.prompt,/skills_producer\/context\/style\/STYLE\.md/);
 assert.match(planCall.prompt,/skills_producer\/context\/style\/poster\.jpg/);
 assert.equal(await readFile(path.join(planCall.cwd,'skills_producer','context','style','STYLE.md'),'utf8'),'# Paper Pop-up Book\n风格规则正文');
 assert.equal(await readFile(path.join(planCall.cwd,'skills_producer','context','style','poster.jpg'),'utf8'),'jpg');
 assert.equal(x.template.styleLibrary,'lemo-opuscar');
 assert.ok(!JSON.stringify(x.template).includes('风格规则正文'));
});

test('素材创作：方案转发只带契约字段，完整原文留档；只改画面描述不改变审批哈希',async t=>{
 const {planDecision} = await import('../packages/shared/src/contracts.ts');
 const {w,store,p}=await setup(t);
 w.start(p.id);await w.tick();await w.tick();
 const x=store.get(p.id);
 assert.equal(x.status,'PLAN_REVIEW',x.error);
 const projectDir=w.projectDirFor(x);
 const full=JSON.parse(await readFile(path.join(projectDir,'.studio','creative-plan.full.json'),'utf8'));
 assert.equal(full.scenes[0].visual,'大标题推入');
 assert.equal(JSON.parse(await readFile(path.join(projectDir,'creative-plan.json'),'utf8')).scenes[0].visual,undefined);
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
