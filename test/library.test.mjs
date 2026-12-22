import {writePreviewVideo} from './fixtures/real-preview.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile,mkdtemp,mkdir,writeFile,rm,access} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {Store} from '../apps/server/src/database/store.ts';
import {LibraryManager,classifyLibraryKind} from '../apps/server/src/library/manager.ts';
import {Workflow} from '../apps/server/src/workflow/machine.ts';
import {IndexedArtifactAdapter,fileHash} from '../apps/server/src/artifacts/collector.ts';
import {libraryRoutes} from '../apps/server/src/routes/library.ts';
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

test('工作流不自动入库，用户显式收录后候选素材才进入素材库',async t=>{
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
 const renderer={check:async()=>{},render:async(cwd,a,output,quality)=>writePreviewVideo(cwd,a,output,quality)};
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
 assert.equal(library.list({kind:'image'}).assets.length,0,'创作主路径不得触发全库收录');
 let summary;
 assert.equal(await libraryRoutes({req:{method:'POST'},res:{},url:new URL('http://x/api/library/collect'),parts:['api','library','collect'],library,json:(_r,_s,data)=>{summary=data},body:async()=>Buffer.from(JSON.stringify({projectId:p.id})),store,workflow:w,uploadsRoot:w.uploadsRoot}),true);
 assert.ok(summary.added>=1);
 const assets=library.list({kind:'image'}).assets;
 assert.ok(assets.some(asset=>asset.kind==='image'&&asset.status==='candidate'&&asset.sources[0].projectId===p.id&&asset.sources[0].stage==='storyboard'));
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

test('用户认可案例绑定实际作品和版本指纹，仅按选择复用；源码变化立即失效',async t=>{
 const {dir,store,library}=await setupLibrary(t);
 const projectDir=path.join(dir,'project');await mkdir(path.join(projectDir,'src'),{recursive:true});
 const source=path.join(projectDir,'src','motion.tsx');await writeFile(source,'export const motion = 1;');
 const artifact={fps:12,width:320,height:180,renderEngine:'native',scenes:[{id:'s1',startFrame:0,durationFrames:12,implementation:{engine:'remotion',componentId:'fixture-card',props:{title:'demo'}}}]};
 await writePreviewVideo(projectDir,artifact,path.join(projectDir,'previews','j1.mp4'));
 const {previewDigestOf}=await import('../apps/server/src/workflow/revision-hash.ts');
 const video={kind:'video',verified:true,jobId:'j1',path:'previews/j1.mp4',contentHash:await fileHash(path.join(projectDir,'previews','j1.mp4')),durationSeconds:1};
 const revision={hash:'revision-confirmed',hashVersion:2,hashInput:{previewDigest:previewDigestOf(video)},quality:{currentReviewVideo:video},jobId:'j1',cwd:projectDir,artifact,artifactManifest:{workDir:projectDir,engine:'native',artifacts:[{path:'src/motion.tsx',sha256:await fileHash(source)}]}};
 const project={id:'p1',title:'有用的示例',revisions:{production:revision},approvals:[]};
 const args={project,projectDir,revisionHash:revision.hash,sceneId:'s1',preferences:['字幕少一点'],description:'绿色入场'};
 await assert.rejects(()=>library.saveCase(args),/许可|授权/);
 const originalPreview=await readFile(path.join(projectDir,video.path));
 await writeFile(path.join(projectDir,video.path),'replaced');
 await assert.rejects(()=>library.saveCase({...args,license:{status:'accepted',note:'fixture'}}),/核验/);
 await writeFile(path.join(projectDir,video.path),originalPreview);
 await mkdir(path.join(projectDir,'codex-state'),{recursive:true});await writeFile(path.join(projectDir,'codex-state','auth.json'),'fixture not shared');
 const record=await library.saveCase({...args,license:{status:'user_owned',note:'本地合成测试媒体，作者本人'}});assert.equal(record.status,'approved');
 assert.equal(record.metadata.creativeCase.revisionHash,revision.hash);assert.equal(record.metadata.creativeCase.sceneId,'s1');
 assert.equal(record.metadata.creativeCase.preview.kind,'video');assert.ok(record.metadata.creativeCase.preview.sha256);
 assert.equal(library.indexEntries().entries.some(item=>item.id===record.id),false,'案例不会被自动加入常规素材索引');
 assert.deepEqual(await library.caseReferences([]),[]);
 const [selected]=await library.caseReferences([record.id]);
 assert.equal(selected.available,true);assert.notEqual(selected.source.root,projectDir);assert.ok(selected.source.root.startsWith(library.root+path.sep));
 assert.equal(await readFile(path.join(selected.source.root,'src','motion.tsx'),'utf8'),'export const motion = 1;');
 await assert.rejects(readFile(path.join(selected.source.root,'codex-state','auth.json')),{code:'ENOENT'});
 assert.deepEqual(selected.preferences,['字幕少一点']);assert.equal(selected.source.params.scenes[0].implementation.props.title,'demo');
 const candidate=await library.saveComponentCandidate({caseId:record.id,entry:'src/motion.tsx',name:'fixture-card',parameters:{title:'demo'}});
 assert.equal(candidate.status,'candidate');assert.throws(()=>library.update(candidate.id,{status:'approved'}),/独立测试|维护者/);
 await writeFile(source,'export const motion = 2;');
 const [stale]=await library.caseReferences([record.id]);assert.equal(stale.available,false);assert.match(stale.warning,/指纹/);assert.equal(stale.source,undefined);
 await assert.rejects(()=>library.saveCase({...args,license:{status:'accepted',note:'测试'}}),/指纹/);
 assert.equal(project.approvals.length,0,'案例认可不是视频成片审批');
 await library.remove(record.id);
 await assert.rejects(access(selected.source.root),{code:'ENOENT'});
});

test('直接可播的已核验视频快照也能登记案例，预览路由绑定内容版本',async t=>{
 const {dir,store,library}=await setupLibrary(t);
 const projectDir=path.join(dir,'snapshot-project');await mkdir(projectDir,{recursive:true});
 const media=path.join(projectDir,'film.mp4');
 const artifact={fps:12,width:320,height:180,scenes:[{id:'s1',startFrame:0,durationFrames:12}]};
 await writePreviewVideo(projectDir,artifact,media);
 await writeFile(path.join(projectDir,'studio-artifacts.json'),JSON.stringify({engine:'preview',preview:'film.mp4'}));
 const project={id:'p-snapshot',title:'已核验作品',revisions:{}},job={id:'j-snapshot'};
 const {publishFinalPreview,previewMatchesManifest}=await import('../apps/server/src/artifacts/live-preview.ts');
 const {previewDigestOf}=await import('../apps/server/src/workflow/revision-hash.ts');
 const live=await publishFinalPreview({ctx:{},project,job,cwd:projectDir,projectDir});
 assert.equal(live.verified,true);
 const manifest=await new IndexedArtifactAdapter().collect(projectDir,'production',{preview:live});
 assert.equal(previewMatchesManifest(live,manifest),true);
 project.revisions.production={hash:'rev-snapshot',hashVersion:2,hashInput:{previewDigest:previewDigestOf(live)},jobId:job.id,cwd:projectDir,artifact:{...manifest.storyboard,renderEngine:'preview'},artifactManifest:manifest,livePreview:live};
 const record=await library.saveCase({project,projectDir,revisionHash:'rev-snapshot',license:{status:'user_owned',note:'合成测试片'}});
 const [reference]=await library.caseReferences([record.id]);
 assert.equal(reference.available,true);
 assert.equal(reference.preview.kind,'snapshot-video');
 assert.equal(reference.preview.contentHash,live.contentHash);
 assert.ok(reference.preview.path.startsWith(library.root+path.sep));
 let status,headers;
 const handled=await libraryRoutes({req:{method:'GET'},res:{writeHead:(code,values)=>{status=code;headers=values},end:()=>{}},url:new URL('http://local.test/'),parts:['api','library',record.id,'case-preview'],library,store,workflow:{},json:()=>assert.fail('预览预期重定向')});
 assert.equal(handled,true);assert.equal(status,302);
 assert.equal(new URL(headers.Location,'http://local.test').searchParams.get('hash'),live.contentHash);
});
