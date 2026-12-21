import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,writeFile,rm,access} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {Store} from '../apps/server/src/database/store.ts';
import {Workflow} from '../apps/server/src/workflow/machine.ts';
import {IndexedArtifactAdapter} from '../apps/server/src/artifacts/collector.ts';
import {validateArtifact,validatePlan,validateCreativePlan,mergeLockedNarration} from '../packages/shared/src/contracts.ts';
import {hasRecordedNarration} from '../apps/server/src/workflow/script.ts';
import {NativeSkillAdapter} from '../apps/server/src/skills/native.ts';

const creativeScript=(overrides={})=>({
 source:'audio/voice.wav',
 format:'narration',
 text:'大家好。今天我们讲三个重点。',
 paragraphs:[{
  narration:'大家好。今天我们讲三个重点。',
  startSeconds:0,
  endSeconds:6.5,
  sceneId:'s01',
  onScreen:{prompts:['三个重点'],keywords:['开场','重点'],notes:'标题与关键词入场'},
  visualIntent:'用真实产品图作为开场主体，文字退后。',
  materials:[{path:'images/cover.png',startSeconds:0,endSeconds:3,note:'开场封面'}],
  questions:['是否需要展示品牌 Logo？'],
  skillExtra:{beat:'hook'},
 }],
 sentences:[{text:'大家好。今天我们讲三个重点。',startSeconds:0,endSeconds:6.5,sceneId:'s01'}],
 questions:['目标观众是否需要更口语？'],
 notes:'时间来自真实口播音频',
 ...overrides,
});
const plan=(script=creativeScript())=>({
 schemaVersion:2,
 understanding:{summary:'口播与产品图',narrationAsset:'audio/voice.wav'},
 script,
 style:{direction:'简洁推进'},
 assets:{existing:[],needs:[]},
 scenes:[{id:'s01',purpose:'开场',narration:'大家好。今天我们讲三个重点。',visual:'产品图推进',durationSeconds:6}],
 skillSources:['SKILL.md'],
});
const artifact=()=>({schemaVersion:1,fps:30,width:1080,height:1920,entry:'src/index.tsx',compositionId:'Video',scenes:[{id:'s01',startFrame:0,durationFrames:60,narration:'大家好。今天我们讲三个重点。',design:'产品图推进',assets:[],implementation:{engine:'remotion',componentId:'One'}}]});

async function setup(t,executeOverride){
 const root=await mkdtemp(path.join(os.tmpdir(),'studio-script-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const store=new Store(root);t.after(()=>store.db.close());
 const agent={id:'replacement',check:async()=>{},execute:executeOverride||(async(task,{cwd})=>{
  if(task.stage==='plan'){await writeFile(path.join(cwd,'creative-plan.json'),JSON.stringify(plan()))}
  else if(task.stage!=='conversation'){await mkdir(path.join(cwd,'src'),{recursive:true});await writeFile(path.join(cwd,'src/index.tsx'),'animated');await writeFile(path.join(cwd,'artifact.json'),JSON.stringify(artifact()))}
  return {workDir:cwd,summary:'完成'}
 })};
 const skillRoot=path.join(root,'fixture-skill');await mkdir(skillRoot,{recursive:true});await writeFile(path.join(skillRoot,'SKILL.md'),'# fixture skill');
 const skill={id:'alternative',check:async()=>{},prepareTask:async(task)=>task.stage==='conversation'?'【Skill 对话任务】':'【Skill 任务】',validateOutput:validateArtifact,validatePlan,readDirs:async()=>[skillRoot]};
 const renderer={check:async()=>{},render:async(cwd,a,output)=>{await mkdir(path.dirname(output),{recursive:true});await writeFile(output,'test-only')}};
 const w=new Workflow({store,root,uploadsRoot:path.join(root,'uploads'),agents:{replacement:agent},skills:{alternative:skill},artifacts:{indexed:new IndexedArtifactAdapter()},renderer});
 const config=Object.fromEntries(['plan','keyframes','storyboard','production'].map(stage=>[stage,{agent:'replacement',skill:'alternative',artifact:'indexed'}]));
 const p=w.create({aspect:'9:16',title:'script',brief:'script',config});
 return {w,store,p,agent,skill,root};
}
async function toPlanReview(w,p){w.start(p.id);await w.tick();await w.tick()}

test('creative-plan 的创作脚本保留 Skill 自定义结构，不强制固定段落格式',()=>{
 const input=plan();
 assert.equal(validateCreativePlan(input).script.paragraphs[0].skillExtra.beat,'hook');
 // Skill-owned script shapes are accepted as-is; only a non-object script is rejected.
 assert.equal(validateCreativePlan({...plan(),script:{...creativeScript(),paragraphs:[{narration:123}]}}).script.paragraphs[0].narration,123);
 assert.equal(validateCreativePlan({...plan(),script:{...creativeScript(),paragraphs:[{narration:'x',startSeconds:5,endSeconds:2}]}}).script.paragraphs[0].startSeconds,5);
 assert.deepEqual(validateCreativePlan({...plan(),script:{...creativeScript(),paragraphs:[{onScreen:{prompts:[1]}}]}}).script.paragraphs[0].onScreen.prompts,[1]);
 assert.equal(validateCreativePlan({...plan(),script:{...creativeScript(),materials:[{note:'missing path'}]}}).script.materials[0].note,'missing path');
 assert.equal(validateCreativePlan({...plan(),script:'not-an-object'}).script,undefined);
});

test('规划产出动态脚本文件，直接编辑会保存并刷新待审方案版本',async t=>{
 const {w,store,p,root}=await setup(t);await toPlanReview(w,p);
 let project=store.get(p.id);
 assert.equal(project.status,'PLAN_REVIEW',project.error);
 assert.equal(project.script.paragraphs[0].onScreen.keywords[0],'开场');
 await access(path.join(root,p.id,'creative-script.json'));
 const oldHash=project.revisions.plan.hash;
 const edited=JSON.parse(JSON.stringify(project.script));
 edited.paragraphs[0].onScreen.keywords=['开场','新关键词'];
 edited.paragraphs[0].visualIntent='改用真实截图作为主体';
 edited.paragraphs[0].materials[0].note='换成更清晰的产品图';
 const result=await w.editScript(p.id,edited);
 assert.equal(result.script.paragraphs[0].onScreen.keywords[1],'新关键词');
 project=store.get(p.id);
 assert.deepEqual(project.script.paragraphs[0].onScreen.keywords,['开场','新关键词']);
 assert.deepEqual(project.revisions.plan.plan.script.paragraphs[0].onScreen.keywords,['开场','新关键词']);
 assert.notEqual(project.revisions.plan.hash,oldHash);
 const written=JSON.parse(await readFile(path.join(root,p.id,'creative-script.json'),'utf8'));
 assert.equal(written.paragraphs[0].visualIntent,'改用真实截图作为主体');
 // direct edit on a pending plan does not require re-approval or approve on behalf of user
 assert.equal(project.checkpoints.plan.status,'pending');
});

test('已有录音的口播原文与时间范围锁定：直接编辑拒绝改写，视觉字段可改',async t=>{
 const {w,store,p}=await setup(t);await toPlanReview(w,p);
 const project=store.get(p.id);
 assert.equal(hasRecordedNarration(project,project.script),true);
 const bad=JSON.parse(JSON.stringify(project.script));
 bad.paragraphs[0].narration='被改写的口播';
 await assert.rejects(()=>w.editScript(p.id,bad),/已有录音的真实口播内容需保留/);
 bad.paragraphs[0].narration=project.script.paragraphs[0].narration;
 bad.paragraphs[0].endSeconds=9;
 await assert.rejects(()=>w.editScript(p.id,bad),/已有录音的真实口播内容需保留/);
 const good=JSON.parse(JSON.stringify(project.script));
 good.paragraphs[0].onScreen.notes='只改画面补充说明';
 await w.editScript(p.id,good);
 assert.equal(store.get(p.id).script.paragraphs[0].onScreen.notes,'只改画面补充说明');
 assert.equal(store.get(p.id).script.paragraphs[0].narration,'大家好。今天我们讲三个重点。');
});

test('对话阶段接入 Skill、素材清单和脚本文件；Agent 直接改写脚本并自动保留真实口播',async t=>{
 let seen=null;
 const {w,store,p,root}=await setup(t,async(task,{cwd,prompt,readDirs})=>{
  if(task.stage==='plan'){await writeFile(path.join(cwd,'creative-plan.json'),JSON.stringify(plan()));return {workDir:cwd}}
  if(task.stage==='conversation'){
   const file=path.join(cwd,'creative-script.json');
   const current=JSON.parse(await readFile(file,'utf8'));
   seen={task,cwd,prompt,readDirs,hasManifest:await access(path.join(cwd,'skills_producer/context/asset-manifest.json')).then(()=>true,()=>false),current:JSON.parse(JSON.stringify(current))};
   current.paragraphs[0].narration='Agent 擅自改写的口播';
   current.paragraphs[0].startSeconds=99;
   current.paragraphs[0].onScreen.keywords=['已由对话更新'];
   current.paragraphs[0].visualIntent='对话调整后的画面意图';
   current.paragraphs[0].questions.push('用户是否要加入字幕？');
   current.questions=['新的待讨论问题'];
   await writeFile(file,JSON.stringify(current,null,2));
   return {workDir:cwd,summary:'已更新脚本画面文字与素材说明'};
  }
  return {workDir:cwd};
 });
 await toPlanReview(w,p);
 w.postMessage(p.id,'把画面关键词改成更有冲击力，并补充素材说明');
 await w.tick();
 assert.ok(seen,'conversation agent should run');
 assert.ok(seen.readDirs?.includes(path.join(root,'fixture-skill')));
 assert.ok(JSON.parse(await readFile(path.join(seen.cwd,'skills_producer/context/sound-tools.json'),'utf8')).tools.some(tool=>tool.role==='review'));
 assert.equal(seen.hasManifest,true);
 assert.match(seen.prompt,/creative-script\.json/);
 assert.match(seen.prompt,/Skill 对话任务/);
 assert.match(seen.prompt,/已有录音或字幕的真实口播内容/);
 assert.equal(seen.current.paragraphs[0].narration,'大家好。今天我们讲三个重点。');
 const project=store.get(p.id);
 assert.equal(project.status,'PLAN_REVIEW',project.error);
 assert.equal(project.script.paragraphs[0].narration,'大家好。今天我们讲三个重点。');
 assert.equal(project.script.paragraphs[0].startSeconds,0);
 assert.deepEqual(project.script.paragraphs[0].onScreen.keywords,['已由对话更新']);
 assert.equal(project.script.paragraphs[0].visualIntent,'对话调整后的画面意图');
 assert.deepEqual(project.script.questions,['新的待讨论问题']);
 assert.equal(project.revisions.plan.plan.script.paragraphs[0].visualIntent,'对话调整后的画面意图');
 const message=store.messages(p.id).at(-1);
 assert.equal(message.role,'agent');
 assert.match(message.text,/已更新脚本/);
 assert.match(await readFile(path.join(root,p.id,'creative-script.json'),'utf8'),/已由对话更新/);
});

test('没有已有录音时对话可以按用户意图改写口播表达',async t=>{
 const textScript={source:'notes.md',format:'script',text:'旧表达',paragraphs:[{narration:'旧表达',startSeconds:0,endSeconds:3,onScreen:{prompts:['旧提示']}}]};
 const {w,store,p}=await setup(t,async(task,{cwd})=>{
  if(task.stage==='plan'){await writeFile(path.join(cwd,'creative-plan.json'),JSON.stringify({...plan(textScript),understanding:{summary:'用户文稿'}}));return {workDir:cwd}}
  if(task.stage==='conversation'){
   const file=path.join(cwd,'creative-script.json');
   const current=JSON.parse(await readFile(file,'utf8'));
   current.text='新的表达';
   current.paragraphs[0].narration='新的表达';
   current.paragraphs[0].onScreen.prompts=['新提示'];
   await writeFile(file,JSON.stringify(current,null,2));
   return {workDir:cwd,summary:'已优化表达'};
  }
  return {workDir:cwd};
 });
 await toPlanReview(w,p);
 assert.equal(hasRecordedNarration(store.get(p.id),store.get(p.id).script),false);
 w.postMessage(p.id,'把口播表达改得更口语');
 await w.tick();
 const project=store.get(p.id);
 assert.equal(project.script.paragraphs[0].narration,'新的表达');
 assert.equal(project.script.paragraphs[0].onScreen.prompts[0],'新提示');
});

test('后续关键帧/首镜阶段可持续修订脚本并传给下一阶段，已批准方案快照不变',async t=>{
 const seen=[];
 const {w,store,p}=await setup(t,async(task,{cwd})=>{
  seen.push({stage:task.stage,script:task.script?JSON.parse(JSON.stringify(task.script)):null});
  if(task.stage==='plan'){await writeFile(path.join(cwd,'creative-plan.json'),JSON.stringify(plan()));return {workDir:cwd}}
  if(task.stage==='keyframes'){
   const file=path.join(cwd,'creative-script.json');
   const current=JSON.parse(await readFile(file,'utf8'));
   current.paragraphs[0].narration='关键帧阶段乱改的口播';
   current.paragraphs[0].onScreen.keywords=['关键帧确认的视觉词'];
   current.paragraphs[0].materials[0]={path:'images/cover.png',startSeconds:1,endSeconds:4,note:'关键帧截取片段'};
   await writeFile(file,JSON.stringify(current,null,2));
  }
  if(task.stage==='storyboard'){
   // 下一阶段必须拿到关键帧阶段更新后的脚本
   assert.equal(task.script.paragraphs[0].onScreen.keywords[0],'关键帧确认的视觉词');
   const file=path.join(cwd,'creative-script.json');
   current: {
    const current=JSON.parse(await readFile(file,'utf8'));
    assert.equal(current.paragraphs[0].onScreen.keywords[0],'关键帧确认的视觉词');
    assert.equal(current.paragraphs[0].narration,'大家好。今天我们讲三个重点。');
   }
  }
  if(task.stage==='keyframes'){await mkdir(path.join(cwd,'src'),{recursive:true});await writeFile(path.join(cwd,'src/index.tsx'),'animated');await writeFile(path.join(cwd,'artifact.json'),JSON.stringify(artifact()));return {workDir:cwd}}
  if(task.stage==='storyboard'||task.stage==='production'){await mkdir(path.join(cwd,'src'),{recursive:true});await writeFile(path.join(cwd,'src/index.tsx'),'animated');await writeFile(path.join(cwd,'artifact.json'),JSON.stringify(artifact()))}
  return {workDir:cwd};
 });
 await toPlanReview(w,p);
 const approvedPlan=store.get(p.id);
 const approvedHash=approvedPlan.revisions.plan.hash;
 w.approve(p.id,'plan',approvedHash);
 await w.tick(); // keyframes
 let project=store.get(p.id);
 assert.equal(project.status,'PRODUCTION',project.error);
 assert.equal(project.script.paragraphs[0].narration,'大家好。今天我们讲三个重点。');
 assert.deepEqual(project.script.paragraphs[0].onScreen.keywords,['关键帧确认的视觉词']);
 assert.equal(project.script.paragraphs[0].materials[0].note,'关键帧截取片段');
 assert.equal(project.revisions.plan.hash,approvedHash);
 await w.tick(); // storyboard
 project=store.get(p.id);
 assert.equal(project.status,'PRODUCTION',project.error);
 assert.ok(seen.find(item=>item.stage==='storyboard'));
 assert.equal(project.checkpoints.storyboard.status,'pending');
});

test('Skill 任务书在规划/对话/后续阶段明确动态脚本与对话协作要求',async t=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'skill-script-'));t.after(()=>rm(root,{recursive:true,force:true}));
 await mkdir(path.join(root,'references'),{recursive:true});await writeFile(path.join(root,'SKILL.md'),'# skill');await writeFile(path.join(root,'references/rules.md'),'# rules');
 const adapter=new NativeSkillAdapter({id:'fixture-skill',env:'FIXTURE_SKILL_PATH',candidates:['/nonexistent'],required:['SKILL.md','references/rules.md'],intro:'测试 Skill'},{root});
 const planPrompt=await adapter.prepareTask({id:'j1',stage:'plan',brief:'说明',assets:[]});
 assert.match(planPrompt,/可选 script/);
 assert.match(planPrompt,/Skill 原生/);
 const conversationPrompt=await adapter.prepareTask({id:'j2',stage:'conversation',brief:'说明',assets:[],script:creativeScript()});
 assert.match(conversationPrompt,/创作对话协作阶段/);
 assert.match(conversationPrompt,/creative-script\.json/);
 assert.match(conversationPrompt,/保存到当前原生产物/);
 assert.match(conversationPrompt,/真实口播原文/);
});

test('单段 AI 修改只采纳目标段落，其他段落与全局脚本字段保持原样，真实口播继续锁定',async t=>{
 let seen=null;
 const scriptTwo={
  source:'audio/voice.wav',format:'narration',text:'第一段口播。第二段口播。',
  paragraphs:[
   {id:'p1',narration:'第一段口播。',startSeconds:0,endSeconds:3,sceneId:'s01',onScreen:{prompts:['旧提示'],keywords:['旧词']},visualIntent:'旧意图',materials:[{path:'images/cover.png',startSeconds:0,endSeconds:2,note:'旧素材'}],questions:[]},
   {id:'p2',narration:'第二段口播。',startSeconds:3,endSeconds:6,sceneId:'s02',onScreen:{prompts:['第二段提示'],keywords:['第二段词']},visualIntent:'第二段意图',materials:[{path:'images/cover.png',startSeconds:0,endSeconds:3,note:'第二段素材'}],questions:['第二段问题']},
  ],
  sentences:[{text:'第一段口播。',startSeconds:0,endSeconds:3,sceneId:'s01'},{text:'第二段口播。',startSeconds:3,endSeconds:6,sceneId:'s02'}],
  questions:['全局问题'],notes:'来源说明',
 };
 const twoPlan={...plan(),script:scriptTwo};
 const {w,store,p}=await setup(t,async(task,{cwd,prompt})=>{
  if(task.stage==='plan'){await writeFile(path.join(cwd,'creative-plan.json'),JSON.stringify(twoPlan));return {workDir:cwd}}
  if(task.stage==='conversation'){
   const file=path.join(cwd,'creative-script.json');
   const current=JSON.parse(await readFile(file,'utf8'));
   seen={task,prompt,current:JSON.parse(JSON.stringify(current))};
   current.paragraphs[0].narration='AI 擅自改的口播';
   current.paragraphs[0].startSeconds=99;
   current.paragraphs[0].onScreen.keywords=['新词','具体画面'];
   current.paragraphs[0].visualIntent='新的画面意图';
   current.paragraphs[0].materials[0].note='调整后的素材用途';
   current.paragraphs[1].onScreen.keywords=['越界改了第二段'];
   current.questions=['越界改了全局问题'];
   current.text='越界改了全文';
   current.sentences[0].text='越界改了句子';
   await writeFile(file,JSON.stringify(current,null,2));
   return {workDir:cwd,summary:'已修改段落 1：关键词和素材用途'};
  }
  return {workDir:cwd};
 });
 await toPlanReview(w,p);
 const before=store.get(p.id);
 assert.equal(before.status,'PLAN_REVIEW',before.error);
 assert.throws(()=>w.postScriptParagraph(p.id,{index:5,instruction:'改不存在段落'}),/段落不存在/);
 assert.throws(()=>w.postScriptParagraph(p.id,{index:0,instruction:'   '}),/修改/);
 const message=w.postScriptParagraph(p.id,{index:0,paragraphId:'p1',sceneId:'s01',instruction:'第一段关键词更具体，并说明素材用途'});
 assert.equal(message.targetParagraph.index,0);
 assert.equal(message.targetParagraph.sceneId,'s01');
 await w.tick();
 const project=store.get(p.id);
 assert.equal(project.status,'PLAN_REVIEW',project.error);
 assert.ok(seen,'conversation agent should run');
 assert.equal(seen.task.targetParagraph.index,0);
 assert.equal(seen.task.targetInstruction,'第一段关键词更具体，并说明素材用途');
 assert.match(seen.prompt,/单段修改任务/);
 assert.match(seen.prompt,/只修改创作脚本 段落 1/);
 assert.match(seen.prompt,/platform|平台只会采纳目标段落/);
 assert.equal(project.script.paragraphs[0].narration,'第一段口播。');
 assert.equal(project.script.paragraphs[0].startSeconds,0);
 assert.deepEqual(project.script.paragraphs[0].onScreen.keywords,['新词','具体画面']);
 assert.equal(project.script.paragraphs[0].visualIntent,'新的画面意图');
 assert.equal(project.script.paragraphs[0].materials[0].note,'调整后的素材用途');
 assert.deepEqual(project.script.paragraphs[1].onScreen.keywords,['第二段词']);
 assert.deepEqual(project.script.paragraphs[1].questions,['第二段问题']);
 assert.deepEqual(project.script.questions,['全局问题']);
 assert.equal(project.script.text,'第一段口播。第二段口播。');
 assert.equal(project.script.sentences[0].text,'第一段口播。');
 assert.deepEqual(project.revisions.plan.plan.script.paragraphs[0].onScreen.keywords,['新词','具体画面']);
 assert.equal(store.get(p.id).status,'PLAN_REVIEW');
 assert.match(store.messages(p.id).at(-1).text,/已修改段落 1/);
});

test('mergeLockedNarration 保留录音口播与时间但采纳视觉字段',()=>{
 const previous=creativeScript();
 const incoming=JSON.parse(JSON.stringify(previous));
 incoming.text='改写';
 incoming.paragraphs[0].narration='改写';
 incoming.paragraphs[0].startSeconds=5;
 incoming.paragraphs[0].onScreen.keywords=['新词'];
 const merged=mergeLockedNarration(previous,incoming);
 assert.equal(merged.changed,true);
 assert.equal(merged.script.text,previous.text);
 assert.equal(merged.script.paragraphs[0].narration,previous.paragraphs[0].narration);
 assert.equal(merged.script.paragraphs[0].startSeconds,0);
 assert.deepEqual(merged.script.paragraphs[0].onScreen.keywords,['新词']);
});

test('没有脚本的 Skill 在对话中直接修改 creative-plan.json，保留 Skill 原生字段并刷新待审版本',async t=>{
 let savedPlan=null;
 const nativePlan={...plan(),script:undefined,onetake:{concepts:['概念A','概念B','概念C'],chosenConcept:'概念B',look:'ember',beatSheet:[{t:0,beat:'点出现'},{t:2,beat:'点变标题'}]}};
 const {w,store,p,root}=await setup(t,async(task,{cwd})=>{
  if(task.stage==='plan'){await writeFile(path.join(cwd,'creative-plan.json'),JSON.stringify(nativePlan));return {workDir:cwd}}
  if(task.stage==='conversation'){
   const file=path.join(cwd,'creative-plan.json');
   const current=JSON.parse(await readFile(file,'utf8'));
   savedPlan=JSON.parse(JSON.stringify(current));
   current.onetake.chosenConcept='概念C';
   current.onetake.beatSheet=[{t:0,beat:'点从卡片飞出'},{t:2,beat:'标题落定'}];
   current.style.direction='换成一镜到底的位移动效';
   await writeFile(file,JSON.stringify(current,null,2));
   return {workDir:cwd,summary:'已调整概念与节拍表'};
  }
  return {workDir:cwd};
 });
 await toPlanReview(w,p);
 let project=store.get(p.id);
 assert.equal(project.status,'PLAN_REVIEW',project.error);
 assert.equal(project.script??null,null);
 assert.equal(project.revisions.plan.plan.onetake.chosenConcept,'概念B');
 const oldHash=project.revisions.plan.hash;
 w.postMessage(p.id,'把概念换成第三个，节拍更紧凑');
 await w.tick();
 project=store.get(p.id);
 assert.equal(project.status,'PLAN_REVIEW',project.error);
 assert.equal(project.revisions.plan.plan.onetake.chosenConcept,'概念C');
 assert.deepEqual(project.revisions.plan.plan.onetake.beatSheet.map(item=>item.beat),['点从卡片飞出','标题落定']);
 assert.equal(project.revisions.plan.plan.style.direction,'换成一镜到底的位移动效');
 assert.notEqual(project.revisions.plan.hash,oldHash);
 assert.equal(project.script??null,null);
 assert.equal(project.checkpoints.plan.status,'pending');
});

test('方案批准后对话修改 creative-plan.json 会作废审批并回到方案待审',async t=>{
 const nativePlan={...plan(),script:undefined,onetake:{concepts:['A','B','C'],chosenConcept:'B',look:'ember',beatSheet:['点出现','点变标题']}};
 const {w,store,p}=await setup(t,async(task,{cwd})=>{
  if(task.stage==='plan'){await writeFile(path.join(cwd,'creative-plan.json'),JSON.stringify(nativePlan));return {workDir:cwd}}
  if(task.stage==='conversation'){
   const file=path.join(cwd,'creative-plan.json');
   const current=JSON.parse(await readFile(file,'utf8'));
   current.onetake.chosenConcept='A';
   await writeFile(file,JSON.stringify(current,null,2));
   return {workDir:cwd,summary:'已改概念'};
  }
  if(task.stage==='keyframes'){
   await mkdir(path.join(cwd,'src'),{recursive:true});await writeFile(path.join(cwd,'src/index.tsx'),'animated');await writeFile(path.join(cwd,'artifact.json'),JSON.stringify(artifact()));
  }
  return {workDir:cwd};
 });
 await toPlanReview(w,p);
 const project=store.get(p.id);
 w.approve(p.id,'plan',project.revisions.plan.hash);
 await w.tick();
 assert.equal(store.get(p.id).revisions.keyframes!==undefined,true,'keyframes revision exists');
 await w.tick();
 assert.equal(store.get(p.id).revisions.storyboard!==undefined,true,'storyboard revision exists');
 w.postMessage(p.id,'方案批准后把概念换成第一个');
 await w.tick();
 const updated=store.get(p.id);
 assert.equal(updated.revisions.plan.plan.onetake.chosenConcept,'A');
 assert.equal(updated.checkpoints.plan.status,'pending');
 assert.equal(updated.approvals.length,0);
 assert.equal(updated.revisions.keyframes,undefined);
 assert.equal(updated.revisions.storyboard,undefined);
 assert.equal(updated.status,'PLAN_REVIEW',updated.error);
});
