import {writePreviewVideo} from './fixtures/real-preview.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,writeFile,rm,access,lstat} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {Store} from '../apps/server/src/database/store.ts';
import {Workflow} from '../apps/server/src/workflow/machine.ts';
import {IndexedArtifactAdapter} from '../apps/server/src/artifacts/collector.ts';
import {validateArtifact,validatePlan} from '../packages/shared/src/contracts.ts';

const plan=()=>({schemaVersion:2,understanding:{summary:'基于上传目录的口播素材'},style:{direction:'简洁推进'},assets:{existing:[],needs:[]},scenes:[{id:'one',purpose:'开场',narration:'示例口播',visual:'素材推进',durationSeconds:2,assets:['audio/voice.wav']}],skillSources:['SKILL.md']});
const storyboard=()=>({schemaVersion:1,fps:30,width:1080,height:1920,scenes:[{id:'one',startFrame:0,durationFrames:60,narration:'示例口播',design:'素材推进',assets:['audio/voice.wav'],keyframes:['design-keyframes/one/01-入场.svg'],implementation:{engine:'remotion',componentId:'One'}}]});

async function setup(t){
 const dir=await mkdtemp(path.join(os.tmpdir(),'studio-shared-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const root=path.join(dir,'projects'),uploadsRoot=path.join(dir,'uploads');
 const uploadDir=path.join(uploadsRoot,'video-001'),audio=path.join(uploadDir,'audio','voice.wav');
 await mkdir(path.dirname(audio),{recursive:true});await writeFile(audio,'real-voice-bytes');
 const store=new Store(dir);t.after(()=>store.db.close());
 const calls=[],prepareCalls=[];
 const agent={id:'replacement',check:async()=>{},execute:async(task,{cwd})=>{
  calls.push({stage:task.stage,cwd});
  if(task.stage==='plan')await writeFile(path.join(cwd,'creative-plan.json'),JSON.stringify(plan()));
  else if(task.stage==='keyframes'){
   await mkdir(path.join(cwd,'design-keyframes','one'),{recursive:true});
   await writeFile(path.join(cwd,'design-keyframes','one','01-入场.svg'),'<svg>one</svg>');
   await writeFile(path.join(cwd,'storyboard.json'),JSON.stringify(storyboard()));
  }else{
   await mkdir(path.join(cwd,'src'),{recursive:true});await writeFile(path.join(cwd,'src/index.tsx'),'animated');
   await writeFile(path.join(cwd,'artifact.json'),JSON.stringify(storyboard()));
  }
  return {workDir:cwd};
 }};
 const skillRoot=path.join(dir,'fixture-skill');await mkdir(skillRoot,{recursive:true});await writeFile(path.join(skillRoot,'SKILL.md'),'# skill');
 const skill={id:'alternative',check:async()=>{},prepareTask:async()=>'',validateOutput:validateArtifact,validatePlan,readDirs:async()=>[skillRoot]};
 const renderer={check:async()=>{},render:async(cwd,a,output,quality)=>writePreviewVideo(cwd,a,output,quality)};
 const w=new Workflow({store,root,uploadsRoot,agents:{replacement:agent},skills:{alternative:skill},artifacts:{indexed:new IndexedArtifactAdapter()},renderer,prepareWorkspace:async(cwd)=>{prepareCalls.push(cwd)}});
 const config=Object.fromEntries(['plan','keyframes','storyboard','production'].map(stage=>[stage,{agent:'replacement',skill:'alternative',artifact:'indexed'}]));
 const p=w.create({aspect:'9:16',title:'shared',brief:'shared',sourceFolder:'video-001',assets:[{name:'voice.wav',relativePath:'video-001/audio/voice.wav',path:audio}],config});
 return {w,store,p,dir,root,uploadsRoot,uploadDir,audio,assetCalls:calls,prepareCalls};
}

test('项目产物写入 projects/<用户素材工作目录>，用户上传目录只保留素材与确认的新素材',async t=>{
 const {w,store,p,root,uploadsRoot,uploadDir,audio,assetCalls,prepareCalls}=await setup(t);
 const projectDir=path.join(root,'video-001');
 w.start(p.id);await w.tick();await w.tick();
 let project=store.get(p.id);
 assert.equal(project.status,'PLAN_REVIEW',project.error);
 assert.deepEqual(assetCalls.map(call=>call.cwd),[projectDir]);
 assert.equal(w.projectDirFor(project),projectDir);
 assert.equal(project.revisions.plan.cwd,projectDir);
 assert.equal(project.workspace.path,projectDir);
 // 项目工作区与用户上传目录分离：上传文件原地保留，不复制到工作区源目录
 assert.equal(await readFile(audio,'utf8'),'real-voice-bytes');
 assert.equal(await readFile(path.join(uploadDir,'audio','voice.wav'),'utf8'),'real-voice-bytes');
 await assert.rejects(()=>access(path.join(uploadDir,'creative-plan.json')));
 await assert.rejects(()=>access(path.join(uploadDir,'creative-script.json')));
 await assert.rejects(()=>access(path.join(uploadDir,'public')));
 await assert.rejects(()=>access(path.join(projectDir,'scenes')));
 assert.equal(await readFile(path.join(projectDir,'creative-plan.json'),'utf8').then(Boolean),true);
 // 工作区 public/assets 供 Agent/渲染器读取；上传目录不出现生成文件
 const exposed=path.join(projectDir,'public','assets','video-001','audio','voice.wav');
 assert.equal(await readFile(exposed,'utf8'),'real-voice-bytes');
 // 不再生成平台自造的 workspace/上传目录名 镜像目录
 await assert.rejects(()=>access(path.join(projectDir,'workspace')));
 // 所有阶段都不在项目目录创建 node_modules；依赖由渲染器从共享 runtime 解析
 assert.deepEqual(prepareCalls,[]);
 await assert.rejects(()=>access(path.join(projectDir,'node_modules')));
 w.approve(p.id,'plan',project.revisions.plan.hash);await w.tick();
 project=store.get(p.id);
 assert.equal(project.status,'PRODUCTION',project.error);
 assert.equal(project.revisions.keyframes.cwd,projectDir);
 assert.deepEqual(prepareCalls,[]);
 await assert.rejects(()=>access(path.join(projectDir,'scenes')));
 // 首镜阶段复用同一项目工作目录并只准备一次运行环境
 await w.tick();
 project=store.get(p.id);
 assert.equal(project.status,'PRODUCTION',project.error);
 assert.equal(project.revisions.storyboard.cwd,projectDir);
 assert.deepEqual(prepareCalls,[projectDir]);
 await assert.rejects(()=>access(path.join(projectDir,'node_modules')));
 assert.equal(assetCalls.every(call=>call.cwd===projectDir),true);
});

test('删除项目只清理项目工作区，不删除用户上传的源目录',async t=>{
 const {w,store,p,root,uploadDir,audio}=await setup(t);
 const projectDir=path.join(root,'video-001');
 w.start(p.id);await w.tick();await w.tick();
 assert.equal(store.get(p.id).status,'PLAN_REVIEW');
 await w.remove(p.id);
 assert.throws(()=>store.get(p.id),/项目不存在/);
 await assert.rejects(()=>access(projectDir));
 assert.equal(await readFile(audio,'utf8'),'real-voice-bytes');
 await access(uploadDir);
});

test('同一素材文件夹允许创建多个项目并分配独立项目目录',async t=>{
 const {w,store,p}=await setup(t);
 const second=w.create({title:'second',brief:'second',sourceFolder:'video-001',assets:p.assets,config:p.config});
 assert.notEqual(w.projectDirFor(second),w.projectDirFor(p));
 assert.equal(path.basename(w.projectDirFor(p)),'video-001');
 assert.equal(path.basename(w.projectDirFor(second)),'video-001-2');
 store.save(p);store.save(second);
 const third=w.create({title:'third',brief:'third',sourceFolder:'video-001',assets:p.assets,config:p.config});
 assert.equal(path.basename(w.projectDirFor(third)),'video-001-3');
});

test('迁移旧项目时保留已分配的 workspaceFolder 并为老项目补齐目录名',async t=>{
 const {w,store,p}=await setup(t);
 const second=w.create({title:'second',brief:'second',sourceFolder:'video-001',assets:p.assets,config:p.config});
 const legacy=store.get(second.id);
 delete legacy.workspaceFolder;
 legacy.id='legacy-project';
 legacy.title='旧项目';
 store.save(legacy);
 const secondDir=w.projectDirFor(second);
 await mkdir(secondDir,{recursive:true});
 await mkdir(path.join(w.root,'legacy-project'),{recursive:true});
 await writeFile(path.join(w.root,'legacy-project','marker.txt'),'legacy');
 await w.migrateProjectDirectories();
 const migrated=store.get('legacy-project');
 assert.equal(w.projectDirFor(second),secondDir);
 assert.equal(migrated.workspace.path,path.join(w.root,'video-001'));
 assert.equal(await readFile(path.join(w.root,'video-001','marker.txt'),'utf8'),'legacy');
});
