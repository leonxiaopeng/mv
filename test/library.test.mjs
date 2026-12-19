import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm,access} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {Store} from '../apps/server/src/database/store.ts';
import {LibraryManager,classifyLibraryKind} from '../apps/server/src/library/manager.ts';
import {Workflow} from '../apps/server/src/workflow/machine.ts';
import {IndexedArtifactAdapter} from '../apps/server/src/artifacts/collector.ts';
import {validateArtifact,validatePlan} from '../packages/shared/src/contracts.ts';

async function setupLibrary(t){
 const dir=await mkdtemp(path.join(os.tmpdir(),'library-test-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const store=new Store(path.join(dir,'data'));t.after(()=>store.db.close());
 const library=new LibraryManager({store,root:path.join(dir,'data/library')});
 return {dir,store,library};
}

test('素材库按扩展名与路径分类图片/视频/音乐/音效/音频/文档',()=>{
 assert.equal(classifyLibraryKind('cover.png'),'image');
 assert.equal(classifyLibraryKind('clips/a.mp4'),'video');
 assert.equal(classifyLibraryKind('public/assets/音乐/bgm_theme.mp3'),'music');
 assert.equal(classifyLibraryKind('public/assets/音效/fs_pop.wav'),'sfx');
 assert.equal(classifyLibraryKind('audio/12月11日.wav'),'audio');
 assert.equal(classifyLibraryKind('script.md'),'document');
 assert.equal(classifyLibraryKind('main.tsx'),'other');
});

test('素材库按内容哈希去重，可审核、修改标签与删除',async t=>{
 const {dir,store,library}=await setupLibrary(t);
 await mkdir(path.join(dir,'in'),{recursive:true});
 const a=path.join(dir,'in','a.wav'),b=path.join(dir,'in','b.wav');
 await writeFile(a,'RIFF-same-audio');await writeFile(b,'RIFF-same-audio');
 const first=await library.ingestFile({file:a,kind:'sfx',title:'开场音效',tags:['test'],source:{projectId:'p1',projectTitle:'P1',relativePath:'sfx/a.wav'}});
 assert.equal(first.deduplicated,false);
 assert.equal(first.asset.status,'candidate');
 assert.equal(first.asset.kind,'sfx');
 assert.equal(first.asset.sha256.length,64);
 assert.ok(first.asset.file.startsWith('files/'));
 const second=await library.ingestFile({file:b,kind:'sfx',source:{projectId:'p2',projectTitle:'P2',relativePath:'sfx/b.wav'}});
 assert.equal(second.deduplicated,true);
 assert.equal(second.asset.id,first.asset.id);
 assert.equal(store.libraryAssets().length,1);
 assert.equal(second.asset.sources.length,2);
 const approved=library.update(first.asset.id,{status:'approved',title:'改名音效',tags:'开场, 节奏',description:'用于开场'});
 assert.equal(approved.status,'approved');
 assert.equal(approved.title,'改名音效');
 assert.deepEqual(approved.tags,['开场','节奏']);
 assert.ok(approved.approvedAt);
 assert.equal(library.list({status:'approved'}).assets.length,1);
 assert.equal(library.list({kind:'audio'}).assets.length,1);
 assert.equal(library.list({q:'节奏'}).assets.length,1);
 assert.equal(library.list({q:'不存在'}).assets.length,0);
 const file=await library.filePath(approved);await access(file);
 await library.remove(approved.id);
 assert.equal(store.libraryAssets().length,0);
 await assert.rejects(access(file));
});

test('任务工作目录自动入库跳过用户输入副本和预览渲染',async t=>{
 const {dir,store,library}=await setupLibrary(t);
 const input=path.join(dir,'uploads','voice.wav');await mkdir(path.dirname(input),{recursive:true});await writeFile(input,'original-voice-bytes');
 const cwd=path.join(dir,'scene');
 await mkdir(path.join(cwd,'public/assets/sfx'),{recursive:true});
 await mkdir(path.join(cwd,'generated'),{recursive:true});
 await writeFile(path.join(cwd,'public/assets/voice.wav'),'original-voice-bytes');
 await writeFile(path.join(cwd,'public/assets/sfx/pop.wav'),'generated-pop-bytes');
 await writeFile(path.join(cwd,'generated/cover.png'),'generated-cover-bytes');
 await writeFile(path.join(cwd,'preview.mp4'),'render-preview');
 await mkdir(path.join(cwd,'.studio-render'),{recursive:true});
 await writeFile(path.join(cwd,'.studio-render/preview.mp4'),'render-preview');
 const project={id:'p1',title:'演示项目',assets:[{path:input}],config:{production:{agent:'claude',skill:'video-talkcraft'}}};
 const result=await library.ingestWorkspace({cwd,project,job:{id:'j1',stage:'production',sceneId:'s01'}});
 assert.equal(result.added.length,2,JSON.stringify(result));
 assert.ok(result.skipped.includes('public/assets/voice.wav'));
 assert.ok(!result.added.some(asset=>asset.title==='preview.mp4'));
 assert.deepEqual(result.added.map(asset=>asset.kind).sort(),['image','sfx']);
 assert.ok(result.added.every(asset=>asset.status==='candidate'));
 assert.ok(result.added.every(asset=>asset.sources[0].projectId==='p1'&&asset.sources[0].stage==='production'&&asset.sources[0].agentId==='claude'));
 assert.equal(store.libraryAssets().length,2);
});

test('工作流在分镜任务完成后自动把生成素材加入素材库',async t=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),'library-workflow-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const store=new Store(path.join(dir,'data'));t.after(()=>store.db.close());
 const library=new LibraryManager({store,root:path.join(dir,'data/library')});
 const artifact=()=>({schemaVersion:1,fps:30,width:640,height:360,entry:'src/index.tsx',compositionId:'Video',scenes:[{id:'one',startFrame:0,durationFrames:30,narration:'示例',design:'生成',assets:[],implementation:{engine:'remotion',componentId:'One'}}]});
 const plan=()=>({schemaVersion:2,understanding:{summary:'素材'},style:{direction:'风格'},assets:{existing:[],needs:[]},scenes:[{id:'one',purpose:'开场',narration:'示例',visual:'画面',durationSeconds:1}],skillSources:['SKILL.md']});
 const agent={id:'replacement',check:async()=>{},execute:async(task,{cwd})=>{
  if(task.stage==='plan')await writeFile(path.join(cwd,'creative-plan.json'),JSON.stringify(plan()));
  else{
   await mkdir(path.join(cwd,'src'),{recursive:true});
   await writeFile(path.join(cwd,'src/index.tsx'),'animated');
   await writeFile(path.join(cwd,'artifact.json'),JSON.stringify(artifact()));
   await mkdir(path.join(cwd,'public/assets/generated'),{recursive:true});
   await writeFile(path.join(cwd,'public/assets/generated/cover.png'),'generated-cover-png');
  }
  return {workDir:cwd};
 }};
 const skillRoot=path.join(dir,'fixture-skill');await mkdir(skillRoot,{recursive:true});await writeFile(path.join(skillRoot,'SKILL.md'),'# skill');
 const skill={id:'alternative',check:async()=>{},prepareTask:async()=>'',validateOutput:validateArtifact,validatePlan,readDirs:async()=>[skillRoot]};
 const renderer={check:async()=>{},render:async(cwd,a,output)=>{await mkdir(path.dirname(output),{recursive:true});await writeFile(output,'test-only')}};
 const w=new Workflow({store,root:path.join(dir,'projects'),uploadsRoot:path.join(dir,'uploads'),agents:{replacement:agent},skills:{alternative:skill},artifacts:{indexed:new IndexedArtifactAdapter()},renderer,library});
 const config=Object.fromEntries(['plan','storyboard','production'].map(stage=>[stage,{agent:'replacement',skill:'alternative',artifact:'indexed'}]));
 const p=w.create({title:'test',brief:'test',config});
 w.start(p.id);await w.tick();await w.tick();
 const afterPlan=store.get(p.id);assert.equal(afterPlan.status,'PLAN_REVIEW',afterPlan.error);
 w.approve(p.id,'plan',afterPlan.revisions.plan.hash);await w.tick();
 const afterKeyframes=store.get(p.id);assert.equal(afterKeyframes.status,'PRODUCTION',afterKeyframes.error);
 assert.equal(afterKeyframes.checkpoints.keyframes,undefined);
 assert.ok(afterKeyframes.revisions.keyframes);
 await w.tick();
 const afterStoryboard=store.get(p.id);assert.equal(afterStoryboard.status,'PRODUCTION',afterStoryboard.error);
 assert.equal(afterStoryboard.checkpoints.storyboard.status,'pending');
 const assets=library.list({kind:'image'}).assets;
 assert.ok(assets.length>=1,JSON.stringify(store.libraryAssets()));
 assert.ok(assets.some(asset=>asset.kind==='image'&&asset.sources[0].projectId===p.id&&asset.sources[0].stage==='storyboard'));
 const job=store.jobs(p.id).find(item=>item.stage==='storyboard');
 assert.ok(job.libraryIngest.added>=1);
});


test('相同字体的重复入库保留 quality.best 里的字体族信息（manager 与 cache 共用 bestCopy）',async t=>{
 const {dir,store,library}=await setupLibrary(t);
 await mkdir(path.join(dir,'in'),{recursive:true});
 const font=path.join(dir,'in','DemoSans-Regular.ttf');await writeFile(font,Buffer.concat([Buffer.from([0,1,0,0]),Buffer.alloc(64,3)]));
 const first=await library.ingestFile({file:font,origin:'upload',projectId:'p1',source:{relativePath:'fonts/DemoSans-Regular.ttf',store:'library'}});
 assert.equal(first.asset.kind,'font');
 const second=await library.ingestFile({file:font,origin:'upload',projectId:'p2',provenance:{provider:'web',sourceUrl:'https://example.com/font',license:{note:'OFL'}},source:{relativePath:'fonts/DemoSans-Regular.ttf',store:'library',provider:'web'}});
 assert.equal(second.deduplicated,true);
 const saved=store.libraryAssets()[0];
 assert.equal(saved.quality.best.family,'DemoSans');
 assert.equal(saved.quality.best.kind,'font');
});
