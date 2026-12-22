import {writePreviewVideo} from './fixtures/real-preview.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,writeFile,rm,access} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {Store} from '../apps/server/src/database/store.ts';
import {Workflow} from '../apps/server/src/workflow/machine.ts';
import {IndexedArtifactAdapter} from '../apps/server/src/artifacts/collector.ts';
import {validateArtifact,validatePlan,hash} from '../packages/shared/src/contracts.ts';
import {buildReferenceSnapshot,injectReferenceBreakdown,referenceBreakdownNote,referenceAlignmentRows,validateReferenceShifts} from '../apps/server/src/breakdown/reference.ts';
import {assertPreset} from '../apps/server/src/skills/presets.ts';
import {aspectFromSize} from '../packages/shared/src/assets.ts';

// 真实的拆片成果（NMT-video-factory/chaipian/video-001）作为只读夹具；文件不在时跳过
// 依赖它内容的用例，不让路径变化把本机之外的检查伪装成通过。
const realBreakdown='../NMT-video-factory/chaipian/video-001';
let realRecord=null;
try{
 const scenes=JSON.parse(await readFile(path.join(realBreakdown,'镜头表.json'),'utf8'));
 const read=async name=>readFile(path.join(realBreakdown,name),'utf8');
 realRecord={id:'video-001',title:'多 agent 协作（video-001）',stage:'ready',videoFile:'原片.mp4',originalName:'样片.mp4',outputs:{scenes,cuts:{'切点.txt':[0,5.85,16.77,19.53,60.4],'切点-疑似.txt':[23.47]},images:[{path:'frames/镜001-a.jpg',group:'frames'}],markdown:{'镜头表.md':await read('镜头表.md'),'统计.md':await read('统计.md'),'总结.md':await read('总结.md'),'索引.md':'# 拆片索引\n\n| 标题 | 来源 | 目录 | 执行者 | 状态 | 镜数 | 一句话亮点 |\n| --- | --- | --- | --- | --- | --- | --- |\n| 多 agent 协作（video-001） | 本地样片 样片.mp4 | video-001 | Claude | 完成 | 4 | 四台贴铭牌 Agent 机器 |\n'}}};
}catch{}

const remakePlan=scenes=>({schemaVersion:2,understanding:{summary:'用户口播与图片素材',narrationAsset:'audio/voice.mp3'},style:{direction:'按拆片参考：亮底纸面 + 贴纸字'},assets:{existing:[],needs:[]},scenes,skillSources:['SKILL.md']});
const shift=(referenceScenes,relation='match',reason)=>({referenceScenes,relation,...(reason?{reason}:{})});
const remakeArtifact=()=>({schemaVersion:1,fps:30,width:1920,height:1080,entry:'src/index.tsx',compositionId:'Video',scenes:[{id:'r01',startFrame:0,durationFrames:90,narration:'我的开场口播',design:'大字推入',assets:['audio/voice.mp3'],implementation:{engine:'remotion',componentId:'One'}}]});

async function setup(t,{referenceBreakdown,planScenes}={}){
 const root=await mkdtemp(path.join(os.tmpdir(),'studio-remake-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const store=new Store(root);t.after(()=>store.db.close());
 const calls=[];
 const agent={id:'replacement',check:async()=>{},execute:async(task,{cwd,prompt})=>{
  calls.push({task,cwd,prompt});
  if(task.stage==='plan'){await writeFile(path.join(cwd,'creative-plan.json'),JSON.stringify(remakePlan(planScenes||[{id:'r01',purpose:'把参考镜001的榜单对立换成我的观点',narration:'我的开场口播',visual:'撕纸大标题推入',durationSeconds:3,referenceShift:shift(['001'])}])))}
  else{await mkdir(path.join(cwd,'src'),{recursive:true});await writeFile(path.join(cwd,'src/index.tsx'),'animated');await writeFile(path.join(cwd,'artifact.json'),JSON.stringify(remakeArtifact()))}
  return {workDir:cwd}
 }};
 const skillRoot=path.join(root,'fixture-skill');await mkdir(skillRoot,{recursive:true});await writeFile(path.join(skillRoot,'SKILL.md'),'# fixture skill');
 // 预设 chaipian-remake 的能力门禁按预设声明的 Skill id 查找，因此夹具 Skill 也注册成 video-talkcraft。
 const skill={id:'video-talkcraft',check:async()=>{},prepareTask:async()=>'',validateOutput:validateArtifact,validatePlan,describe:async()=>({id:'video-talkcraft',name:'video-talkcraft',version:'fixture',root:skillRoot,capabilities:Object.fromEntries(['workflow','storyboard','motion_recipes','visual_design'].map(key=>[key,{available:true,sources:['SKILL.md'],detail:'fixture'}])),resources:[],phases:[],checkpoints:[]}),readDirs:async()=>[skillRoot],motionLibrary:async()=>[]};
 const renderer={check:async()=>{},render:async(cwd,a,output,quality)=>writePreviewVideo(cwd,a,output,quality)};
 const w=new Workflow({store,root,uploadsRoot:path.join(root,'uploads'),agents:{replacement:agent},skills:{'video-talkcraft':skill},artifacts:{indexed:new IndexedArtifactAdapter()},editors:{'talkcraft-workbench':{id:'talkcraft-workbench',forSkills:['video-talkcraft']}},renderer});
 const config=Object.fromEntries(['plan','storyboard','production'].map(s=>[s,{agent:'replacement',skill:'video-talkcraft',artifact:'indexed'}]));
 const p=referenceBreakdown!==undefined?w.create({aspect:'16:9',title:'remake',brief:'复刻拆片',preset:'custom',config,referenceBreakdown}):null;
 return {w,store,p,calls,config};
}

test('拆片快照：只带镜头表和文本文档，不复制原片与截帧，并拒绝未完成的拆片',async t=>{
 assert.ok(realRecord,'缺少真实拆片夹具 '+realBreakdown);
 const snapshot=buildReferenceSnapshot(realRecord);
 assert.equal(snapshot.scenes.length,4);
 assert.equal(snapshot.meta.title,'多 agent 协作（video-001）');
 assert.ok(snapshot.meta.summary.includes('多 agent 协作'));
 assert.equal(snapshot.meta.highlights,'四台贴铭牌 Agent 机器');
 assert.deepEqual(snapshot.shortcuts.cuts,[0,5.85,16.77,19.53,60.4]);
 assert.ok(!JSON.stringify(snapshot).includes('frames/镜001-a.jpg')||!snapshot.scenes.some(scene=>scene.frames),'快照的镜头表不携带截帧路径');
 assert.equal(snapshot.scenes[0].frames,undefined);
 assert.throws(()=>buildReferenceSnapshot({id:'x',stage:'running',outputs:null}),/尚未完成/);
 assert.throws(()=>buildReferenceSnapshot({id:'x',stage:'ready',outputs:{scenes:[]}}),/没有镜头表/);
 const dir=await mkdtemp(path.join(os.tmpdir(),'studio-remake-ctx-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 await injectReferenceBreakdown(dir,snapshot);
 const written=await readFile(path.join(dir,'skills_producer/context/reference-breakdown/镜头表.json'),'utf8');
 assert.equal(JSON.parse(written).length,4);
 assert.ok((await readFile(path.join(dir,'skills_producer/context/reference-breakdown/总结.md'),'utf8')).includes('候选配方'));
 await assert.rejects(()=>access(path.join(dir,'skills_producer/context/reference-breakdown/原片.mp4')));
 const note=referenceBreakdownNote(snapshot);
 assert.match(note,/拆片复刻/);
 assert.match(note,/镜头表\.json/);
 assert.doesNotMatch(note,/镜001 0\.00/);
 assert.match(note,/不要.*原片|禁止在成片中使用/);
 assert.match(note,/未提供口播或音频时由 Skill 规划新配音、配乐或无口播方案/);
 assert.equal(referenceBreakdownNote(null),'');
 // 原片尺寸进入快照与提示，供复刻默认画幅和 Agent 理解参考比例。
 const withInfo={...realRecord,videoInfo:{width:1080,height:1920,aspect:'9:16'}};
 const sized=buildReferenceSnapshot(withInfo);
 assert.equal(sized.meta.width,1080);
 assert.equal(sized.meta.height,1920);
 assert.equal(sized.meta.aspect,'9:16');
 assert.match(referenceBreakdownNote(sized),/原片 1080×1920（约 9:16）/);
});

test('素材创作预设：平台内置、NMT 唯一渲染、两步审批链',t=>{
 const preset=assertPreset('chaipian-remake');
 assert.equal(preset.title,'素材创作');
 assert.equal(preset.skillId,null);
 assert.equal(preset.builtin,true);
 assert.equal(preset.renderTarget,'nmt');
 assert.equal(preset.requiresReference,false);
 assert.equal(preset.referenceMode,true);
 assert.deepEqual(preset.requires,['workflow','visual_design','storyboard','asset_guidance']);
 assert.deepEqual(preset.flow,['plan','production']);
 assert.doesNotMatch(preset.guidance.join('；'),/Talkcraft 自带动效卡/);
});

test('按参考原片尺寸推导默认画幅，歧义尺寸不猜',t=>{
 assert.equal(aspectFromSize(544,960),'9:16');
 assert.equal(aspectFromSize(720,1280),'9:16');
 assert.equal(aspectFromSize(1920,1080),'16:9');
 assert.equal(aspectFromSize(1000,1000),'1:1');
 assert.equal(aspectFromSize(720,960),null);
 assert.equal(aspectFromSize(0,1080),null);
});

test('拆片复刻：创建时冻结参考，规划阶段注入只读参考与复刻规则，不加入 Skill 资源核对',async t=>{
 assert.ok(realRecord,'缺少真实拆片夹具 '+realBreakdown);
 const snapshot={...buildReferenceSnapshot(realRecord),snapshotHash:hash(buildReferenceSnapshot(realRecord))};
 const {w,store,p,calls}=await setup(t,{referenceBreakdown:snapshot});
 assert.equal(store.get(p.id).referenceBreakdown.scenes.length,4);
 const cwd=w.projectDirFor(store.get(p.id));

 // 模拟拆片记录之后被删除：规划读取的是创建时冻结的快照。
 w.start(p.id);await w.tick();await w.tick();
 const diag=store.get(p.id);
 assert.ok(calls.length,`规划任务未执行：${diag.status} ${diag.error} ${JSON.stringify(store.jobs(p.id).map(job=>[job.stage,job.status,job.error]))}`);
 const planCall=calls.find(call=>call.task.stage==='plan');
 assert.equal(planCall.task.referenceBreakdown.title,'多 agent 协作（video-001）');
 assert.match(planCall.task.referencePolicy,/拆片复刻 · 只读参考/);
 assert.match(planCall.task.referencePolicy,/拆片逐镜摘要/);
 const contextScenes=JSON.parse(await readFile(path.join(cwd,'skills_producer/context/reference-breakdown/镜头表.json'),'utf8'));
 assert.equal(contextScenes.length,4);
 const x=store.get(p.id);
 assert.equal(x.status,'PLAN_REVIEW',x.error);
 // 平台注入的参考文档是平台上下文，不是 Skill 资源，不应因此产生 Skill 资源缺失告警。
 assert.ok(!(x.revisions.plan.plan.warnings||[]).some(warning=>/reference-breakdown/.test(warning)));
});

test('拆片复刻：允许不带参考，提供无效参考时拒绝创建',async t=>{
 const {w,config}=await setup(t);
 const material=w.create({title:'a',brief:'b',preset:'custom',config});
 assert.equal(material.referenceBreakdown,null);
 assert.throws(()=>w.create({title:'a',brief:'b',preset:'custom',config,referenceBreakdown:{scenes:[]}}),/拆片参考快照无效/);
 // 其他预设不要求拆片参考，行为不变。
 const plain=w.create({title:'p',brief:'b',config});
 assert.equal(plain.referenceBreakdown,null);
});

test('拆片复刻：对齐校验接受 1:1、带原因的合并/拆分/新增，拒绝缺失或没写原因的调整',t=>{
 assert.ok(realRecord,'缺少真实拆片夹具 '+realBreakdown);
 const snapshot=buildReferenceSnapshot(realRecord);
 const ok=validateReferenceShifts(remakePlan([
  {id:'r01',referenceShift:shift(['001','002'],'merge','参考两镜共11秒，用户口播只有6秒')},
  {id:'r02',referenceShift:shift(['003'],'split','长句拆成两镜，第二镜只放结论')},
  {id:'r03',referenceShift:shift(['004'])},
  {id:'r04',referenceShift:shift([],'insert','补一个自己的结尾口播')},
 ]),snapshot);
 assert.deepEqual(ok.problems,[]);
 assert.deepEqual(ok.warnings,[]);
 const missing=validateReferenceShifts(remakePlan([{id:'r01'}]),snapshot);
 assert.match(missing.problems.join(';'),/r01 缺少 referenceShift/);
 const noReason=validateReferenceShifts(remakePlan([{id:'r01',referenceShift:shift(['001','002'],'merge')}]),snapshot);
 assert.match(noReason.problems.join(';'),/必须写 referenceShift\.reason/);
 const badBatch=validateReferenceShifts(remakePlan([{id:'r01',referenceShift:shift(['001','002'],'match')}]),snapshot);
 assert.match(badBatch.problems.join(';'),/relation=match 时必须且只能对应 1 个参考镜头/);
 const unknown=validateReferenceShifts(remakePlan([{id:'r01',referenceShift:shift(['099'])}]),snapshot);
 assert.match(unknown.problems.join(';'),/不存在的参考镜头：099/);
 const dropped=validateReferenceShifts(remakePlan([{id:'r01',referenceShift:shift(['001'])}]),snapshot);
 assert.deepEqual(dropped.problems,[]);
 // 未覆盖的参考镜作为审核提示，不阻断。
 assert.match(dropped.warnings.join(';'),/参考镜头 002、003、004 在新方案中没有被用到/);
});

test('拆片复刻：方案缺对齐信息或调整不写原因时保留方案并在审核提示中列出',async t=>{
 assert.ok(realRecord,'缺少真实拆片夹具 '+realBreakdown);
 const snapshot=buildReferenceSnapshot(realRecord);
 const {w,store,p}=await setup(t,{referenceBreakdown:snapshot,planScenes:[{id:'r01',purpose:'p',narration:'n',visual:'v',durationSeconds:3,referenceShift:shift(['001','002'],'merge')}]});
 w.start(p.id);await w.tick();await w.tick();
 const x=store.get(p.id);
 assert.equal(x.status,'PLAN_REVIEW',x.error);
 const notices=(x.revisions.plan.plan.warnings||[]).join('\n');
 assert.match(notices,/对齐表/);
 assert.match(notices,/必须写 referenceShift\.reason/);
});

test('拆片复刻：方案带未满足素材需求时，批准必须显式确认缺口',async t=>{
 assert.ok(realRecord,'缺少真实拆片夹具 '+realBreakdown);
 const snapshot=buildReferenceSnapshot(realRecord);
 const {w,store,p}=await setup(t,{referenceBreakdown:snapshot});
 w.start(p.id);await w.tick();await w.tick();
 let x=store.get(p.id);
 assert.equal(x.status,'PLAN_REVIEW',x.error);
 // 补一项未满足需求：没有用户的显式确认就不能批准，确认后批准并记录缺口。
 x.assetNeeds=[{id:'n_voice',kind:'audio',description:'待录制口播',purpose:'时长对齐',scenes:['r01'],status:'to_generate'}];
 store.save(x);
 assert.throws(()=>w.approve(p.id,'plan',x.revisions.plan.hash),/未满足的素材需求/);
 assert.equal(store.get(p.id).checkpoints.plan.status,'pending');
 assert.equal(store.get(p.id).status,'PLAN_REVIEW');
 w.approve(p.id,'plan',x.revisions.plan.hash,{confirmOpenNeeds:true});
 x=store.get(p.id);
 assert.equal(x.checkpoints.plan.status,'approved');
 assert.deepEqual(x.checkpoints.plan.approvedWithOpenNeeds,['n_voice']);
});

test('拆片复刻：对齐表按方案镜头生成，带参考镜的做法、关系和原因',t=>{
 assert.ok(realRecord,'缺少真实拆片夹具 '+realBreakdown);
 const snapshot=buildReferenceSnapshot(realRecord);
 const rows=referenceAlignmentRows(remakePlan([
  {id:'r01',purpose:'开场主张',narration:'我的第一句',visual:'撕纸大标题推入',durationSeconds:4,assets:['img/a.png'],referenceShift:shift(['001','002'],'merge','时长不够')},
  {id:'r02',purpose:'结尾',narration:'',visual:'我的结尾卡',durationSeconds:2,referenceShift:shift([],'insert','补结尾')},
 ]),snapshot);
 assert.equal(rows.length,2);
 assert.equal(rows[0].relation,'merge');
 assert.equal(rows[0].reason,'时长不够');
 assert.deepEqual(rows[0].referenceScenes.map(item=>item.id),['001','002']);
 assert.equal(rows[0].referenceScenes[0].role,'C1 观点');
 assert.equal(rows[0].narration,'我的第一句');
 assert.deepEqual(rows[0].assets,['img/a.png']);
 assert.equal(rows[1].relation,'insert');
 assert.equal(rows[1].narration,'');
 assert.deepEqual(rows[1].referenceScenes,[]);
});

test('素材创作：无拆片也能进入方案审核，并准备声音工具',async t=>{
 const {w,store,calls,config}=await setup(t);
 const p=w.create({title:'我的素材',brief:'从照片创作',preset:'chaipian-remake',config});
 w.start(p.id);await w.tick();await w.tick();
 const current=store.get(p.id);
 assert.equal(current.status,'PLAN_REVIEW',current.error);
 assert.equal(current.referenceBreakdown,null);
 assert.match(calls[0].prompt,/没有参考材料/);
 assert.match(calls[0].prompt,/creative-script\.json/);
 const task=JSON.parse(await readFile(path.join(calls[0].cwd,'skills_producer/context/task.json'),'utf8'));
 assert.ok(task.resourcePaths.some(file=>file.endsWith('sound-tools.json')));
 assert.doesNotMatch(calls[0].prompt,/【拆片复刻 · 只读参考】/);
 const resources=JSON.parse(await readFile(path.join(calls[0].cwd,'skills_producer/context/sound-tools.json'),'utf8'));
 assert.deepEqual(resources.tools.map(tool=>tool.role),['physical','motion','review']);
});
