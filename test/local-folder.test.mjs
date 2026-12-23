import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm,readFile,lstat,readlink,realpath,access} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {scanFolder,assertUsableWorkspace,assetKindOf} from '../apps/server/src/assets/folder.ts';
import {createProjectInput} from '../apps/server/src/routes/create-project.ts';
import {presets} from '../apps/server/src/skills/presets.ts';
import {projectUploadDir,projectAssetLocation,projectMaterialRoots,normalizeProjectRelativePath} from '../apps/server/src/assets/location.ts';
import {prepareAgentAssets,remove} from '../apps/server/src/workflow/project-ops.ts';
import {Store} from '../apps/server/src/database/store.ts';
import {runtimeRoot} from '../apps/server/src/workflow/context.ts';
import {registerRuntimeRoot} from '../apps/server/src/workflow/runtime-registry.ts';

async function temp(t,name='folder-'){const root=await mkdtemp(path.join(os.tmpdir(),name));t.after(()=>rm(root,{recursive:true,force:true}));return root}

test('扫描用户文件夹：忽略隐藏项与依赖目录，保留子目录相对路径与类型',async t=>{
 const root=await temp(t);
 await mkdir(path.join(root,'audio'),{recursive:true});
 await mkdir(path.join(root,'.hidden'),{recursive:true});
 await mkdir(path.join(root,'node_modules','pkg'),{recursive:true});
 await writeFile(path.join(root,'audio','voice.wav'),'bytes');
 await writeFile(path.join(root,'讲稿.md'),'# 提纲');
 await writeFile(path.join(root,'.hidden','secret.md'),'x');
 await writeFile(path.join(root,'node_modules','pkg','index.js'),'x');
 await writeFile(path.join(root,'clip.MP4'),'x');
 const scan=await scanFolder(root);
 assert.equal(scan.files,3);
 assert.deepEqual(scan.byKind.audio,['audio/voice.wav']);
 assert.deepEqual(scan.byKind.document,['讲稿.md']);
 assert.deepEqual(scan.byKind.video,['clip.MP4']);
 assert.equal(scan.path,await realpath(root));
 assert.equal(assetKindOf('a/b.TTF'),'font');
});

test('扫描超出文件上限时明确报错，而不是悄悄给出一部分',async t=>{
 const root=await temp(t);
 for(let i=0;i<4;i++)await writeFile(path.join(root,`f${i}.png`),'x');
 await assert.rejects(()=>scanFolder(root,{maxFiles:3}),/超过 3 个素材文件/);
});

test('危险目录不能作为工作目录：根目录、主目录、仓库与 data/projects',async t=>{
 assert.throws(()=>assertUsableWorkspace('/'),/系统根目录/);
 assert.throws(()=>assertUsableWorkspace(os.homedir()),/占用/);
 const repo=path.resolve(new URL('../',import.meta.url).pathname);
 assert.throws(()=>assertUsableWorkspace(repo),/占用|包含/);
 assert.throws(()=>assertUsableWorkspace(path.join(repo,'data')),/占用|包含/);
 assert.throws(()=>assertUsableWorkspace(path.dirname(os.homedir())),/包含/);
 const ok=await temp(t);
 assert.equal(assertUsableWorkspace(ok),path.resolve(ok));
});

test('本地工作目录项目：创建时扫描为原地素材，不复制；路径映射以文件夹为根',async t=>{
 const root=await temp(t,'external-create-');
 const folder=path.join(root,'我的素材');
 await mkdir(path.join(folder,'audio'),{recursive:true});
 await writeFile(path.join(folder,'audio','voice.wav'),'real-voice-bytes');
 await writeFile(path.join(folder,'讲稿.md'),'# 提纲');
 const uploadsRoot=path.join(root,'uploads');await mkdir(uploadsRoot,{recursive:true});
 const input={title:'本地项目',brief:'根据素材创作',sourceDir:folder,preset:'custom',config:{creation:{agent:'a',artifact:'indexed',skillIds:[]}}};
 const result=await createProjectInput({input,uploadsRoot,presets,skills:{},breakdown:{read:async()=>null}});
 assert.equal(result.sourceFolder,'我的素材');
 assert.deepEqual(result.assets.map(asset=>asset.relativePath).sort(),['audio/voice.wav','讲稿.md']);
 const canonical=await realpath(folder);
 assert.equal(result.assets.every(asset=>asset.path.startsWith(canonical+path.sep)),true);
 assert.deepEqual(result.workspace,{folder:'我的素材',path:canonical,external:true});
 // Nothing was copied into uploads.
 await assert.rejects(()=>access(path.join(uploadsRoot,'我的素材')));
});

test('同一文件夹不能被两个项目占用，危险目录创建时被拒绝',async t=>{
 const root=await temp(t,'external-reserve-');
 const folder=path.join(root,'素材');await mkdir(folder,{recursive:true});
 await writeFile(path.join(folder,'a.png'),'x');
 const dbRoot=path.join(root,'db');const store=new Store(dbRoot);t.after(()=>store.db.close());
 store.save({id:'other',title:'t',workspace:{external:true,path:await realpath(folder)}});
 const options={uploadsRoot:path.join(root,'uploads'),presets,skills:{},breakdown:{read:async()=>null},store};
 const input={title:'x',brief:'y',sourceDir:folder,config:{creation:{agent:'a',artifact:'indexed',skillIds:[]}}};
 await assert.rejects(()=>createProjectInput({...options,input}),/已经是另一个项目的工作目录/);
 await assert.rejects(()=>createProjectInput({...options,input:{...input,sourceDir:os.homedir()}}),/占用/);
});

test('本地目录项目：素材以工作目录内相对链接暴露，不复制字节',async t=>{
 const folder=await temp(t,'external-links-');
 await mkdir(path.join(folder,'audio'),{recursive:true});
 await writeFile(path.join(folder,'audio','voice.wav'),'real-voice-bytes');
 const project={id:'p1',workspace:{external:true,path:folder,path:folder},assets:[{name:'voice.wav',relativePath:'audio/voice.wav',path:path.join(folder,'audio','voice.wav')}]};
 await prepareAgentAssets(null,project,folder);
 const link=path.join(folder,'public','assets','audio','voice.wav');
 assert.equal((await lstat(link)).isSymbolicLink(),true);
 assert.equal(await readlink(link),path.relative(path.join(folder,'public','assets','audio'),path.join(folder,'audio','voice.wav')));
 assert.equal(await readFile(link,'utf8'),'real-voice-bytes');
 // Repeated preparation is idempotent.
 await prepareAgentAssets(null,project,folder);
 assert.equal((await lstat(link)).isSymbolicLink(),true);
 assert.equal(await readFile(path.join(folder,'audio','voice.wav'),'utf8'),'real-voice-bytes');
});

test('本地工作目录：素材路径相对文件夹，补充素材与检索素材也落在该文件夹',async t=>{
 const folder=await temp(t,'external-paths-');
 const project={id:'p1',workspace:{external:true,path:folder},sourceFolder:'我的素材'};
 assert.equal(projectUploadDir(project,'/srv/uploads'),folder);
 assert.deepEqual(projectAssetLocation({project,uploadsRoot:'/srv/uploads',relativePath:'我的素材/found/web/x.png'}),{relativePath:'found/web/x.png',path:path.join(folder,'found','web','x.png')});
 assert.equal(normalizeProjectRelativePath(project,'found/manual/a.png'),'found/manual/a.png');
 assert.deepEqual(projectMaterialRoots(project,'/srv/uploads').sort(),['/srv/uploads',path.resolve(folder)].sort());
 // Legacy projects are unchanged.
 const legacy={id:'p2',sourceFolder:'video-001'};
 assert.equal(projectUploadDir(legacy,'/srv/uploads'),path.join('/srv/uploads','video-001'));
 assert.deepEqual(projectAssetLocation({project:legacy,uploadsRoot:'/srv/uploads',relativePath:'video-001/a.png'}),{relativePath:'video-001/a.png',path:path.join('/srv/uploads','video-001','a.png')});
});

test('运行态目录登记在工作台数据目录，不写在用户文件夹旁边',async t=>{
 const folder=await temp(t,'external-runtime-');
 const runtime=path.join(folder,'..',`runtime-${path.basename(folder)}`);
 registerRuntimeRoot(folder,runtime);
 assert.equal(runtimeRoot(folder),runtime);
});

test('删除本地目录项目只移除平台自有子目录，用户素材与文件夹保留',async t=>{
 const folder=await temp(t,'external-remove-');
 const projectId='p-del';
 await mkdir(path.join(folder,'audio'),{recursive:true});
 await writeFile(path.join(folder,'audio','voice.wav'),'keep-me');
 await writeFile(path.join(folder,'讲稿.md'),'# 我的稿子');
 await mkdir(path.join(folder,'previews'),{recursive:true});
 await writeFile(path.join(folder,'previews','x.mp4'),'platform');
 await mkdir(path.join(folder,'.studio'),{recursive:true});
 await writeFile(path.join(folder,'.studio','workspace.json'),JSON.stringify({projectId,external:true}));
 await mkdir(path.join(folder,'public','assets'),{recursive:true});
 const {symlink}=await import('node:fs/promises');
 await symlink('../../audio/voice.wav',path.join(folder,'public','assets','voice.wav'));
 const store={get:()=>({id:projectId,workspace:{external:true,path:folder},runtimeDir:path.join(folder,'..','runtime-del')}),delete:()=>{}};
 const ctx={store,root:path.join(folder,'..','projects'),projectDirFor:(p)=>p.workspace.path,editorFor:()=>null,liveWorkbenches:new Map()};
 await remove(ctx,projectId);
 assert.equal(await readFile(path.join(folder,'audio','voice.wav'),'utf8'),'keep-me');
 assert.equal(await readFile(path.join(folder,'讲稿.md'),'utf8'),'# 我的稿子');
 await assert.rejects(()=>access(path.join(folder,'previews')));
 await assert.rejects(()=>access(path.join(folder,'.studio')));
 await assert.rejects(()=>access(path.join(folder,'public')));
});

test('本地工作目录项目全流程：Agent 在用户文件夹内工作，运行态在平台数据目录',async t=>{
 const {Workflow} = await import('../apps/server/src/workflow/machine.ts');
 const {IndexedArtifactAdapter} = await import('../apps/server/src/artifacts/collector.ts');
 const {validateArtifact,validatePlan} = await import('../packages/shared/src/contracts.ts');
 const {writePreviewVideo} = await import('./fixtures/real-preview.mjs');
 const base=await temp(t,'external-flow-');
 const folder=path.join(base,'我的素材');await mkdir(folder,{recursive:true});
 await writeFile(path.join(folder,'voice.wav'),'real-voice-bytes');
 const root=path.join(base,'projects'),uploadsRoot=path.join(base,'uploads');await mkdir(root,{recursive:true});await mkdir(uploadsRoot,{recursive:true});
 const store=new Store(base);t.after(()=>store.db.close());
 const calls=[];
 const plan=()=>({schemaVersion:2,understanding:{summary:'本地素材'},style:{direction:'简洁'},assets:{existing:[],needs:[]},scenes:[{id:'one',purpose:'开场',narration:'示例',visual:'素材推进',durationSeconds:2,assets:['voice.wav']}],skillSources:['SKILL.md']});
 const agent={id:'replacement',check:async()=>{},execute:async(task,{cwd})=>{calls.push(cwd);await writeFile(path.join(cwd,'creative-plan.json'),JSON.stringify(plan()));return {workDir:cwd}}};
 const skillRoot=path.join(base,'fixture-skill');await mkdir(skillRoot,{recursive:true});await writeFile(path.join(skillRoot,'SKILL.md'),'# skill');
 const skill={id:'alternative',check:async()=>{},validateOutput:validateArtifact,validatePlan,readDirs:async()=>[skillRoot]};
 const renderer={check:async()=>{},render:async(cwd,a,output,quality)=>writePreviewVideo(cwd,a,output,quality)};
 const w=new Workflow({store,root,uploadsRoot,agents:{replacement:agent},skills:{alternative:skill},artifacts:{indexed:new IndexedArtifactAdapter()},renderer});
 const canonical=await realpath(folder);
 const config={creation:{agent:'replacement',artifact:'indexed',skillIds:['alternative']}};
 const project=w.create({title:'本地项目',brief:'依据本地素材创作',sourceFolder:'我的素材',
  assets:[{name:'voice.wav',relativePath:'voice.wav',path:path.join(folder,'voice.wav')}],config,
  workspace:{folder:'我的素材',path:canonical,external:true}});
 w.start(project.id);await w.tick();
 const updated=store.get(project.id);
 assert.equal(updated.status,'PLAN_REVIEW',updated.error);
 assert.equal(updated.workspace.path,canonical);
 assert.equal(w.projectDirFor(updated),canonical);
 assert.deepEqual(calls,[canonical]);
 // Agent output and platform context live in the user's folder.
 await access(path.join(folder,'creative-plan.json'));
 await access(path.join(folder,'skills_producer','context','asset-manifest.json'));
 // Material is linked under public/assets without copying bytes.
 assert.equal((await lstat(path.join(folder,'public','assets','voice.wav'))).isSymbolicLink(),true);
 // Nothing was created in projects/ for this project; runtime state is under data/runtime/<id>.
 await assert.rejects(()=>access(path.join(root,'我的素材')));
 assert.ok(updated.runtimeDir.includes(path.join('data','runtime',project.id)));
 assert.equal(runtimeRoot(canonical),updated.runtimeDir);
});

test('创建后立即占用文件夹：第二个项目不能选择同一目录',async t=>{
 const {Workflow} = await import('../apps/server/src/workflow/machine.ts');
 const base=await temp(t,'external-claim-');
 const folder=path.join(base,'素材');await mkdir(folder,{recursive:true});
 await writeFile(path.join(folder,'a.png'),'x');
 const root=path.join(base,'projects'),uploadsRoot=path.join(base,'uploads');await mkdir(root,{recursive:true});await mkdir(uploadsRoot,{recursive:true});
 const store=new Store(base);t.after(()=>store.db.close());
 const agent={id:'a',check:async()=>{},execute:async()=>({})};
 const w=new Workflow({store,root,uploadsRoot,agents:{a:agent},skills:{},artifacts:{indexed:{check:async()=>({}),collect:async()=>({}),validate:async()=>{},verify:async()=>{}}},renderer:{check:async()=>{},render:async()=>{}}});
 const config={creation:{agent:'a',artifact:'indexed',skillIds:[]}};
 const canonical=await realpath(folder);
 w.create({title:'一',brief:'x',sourceFolder:'素材',assets:[{name:'a.png',relativePath:'a.png',path:path.join(folder,'a.png')}],config,workspace:{folder:'素材',path:canonical,external:true}});
 const marker=JSON.parse(await readFile(path.join(folder,'.studio','workspace.json'),'utf8'));
 assert.equal(marker.external,true);
 const options={uploadsRoot,presets,skills:{},breakdown:{read:async()=>null},store};
 await assert.rejects(()=>createProjectInput({...options,input:{title:'二',brief:'y',sourceDir:folder,config}}),/已经是另一个项目的工作目录|已有工作台项目记录/);
});
