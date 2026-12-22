import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm,access} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {readSfxIndex,registerSfx,resolveSfx,setCueInstance,replaceSfxAsset,syncMaterialSound} from '../apps/server/src/material/sfx.ts';

const scenes=()=>({scenes:[{id:'s1',startFrame:0,durationFrames:30},{id:'s2',startFrame:30,durationFrames:30}]});

test('共享音效资源按内容去重，多个镜头实例引用同一资源，改实例不影响其他镜头',async t=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'mat-sfx-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const a=path.join(root,'a.wav'),b=path.join(root,'b.wav');
 await writeFile(a,'AAA');await writeFile(b,'BBB');
 const first=await registerSfx({cwd:root,file:a,meta:{title:'关门',tags:['door'],source:{kind:'generated',tool:'lumina-sfx',command:'lumina make door',parameters:{seed:1},license:'generated'}}});
 const again=await registerSfx({cwd:root,file:a,meta:{title:'关门副本'}});
 assert.equal(again.reused,true);
 assert.equal(again.sfxId,first.sfxId);
 const second=await registerSfx({cwd:root,file:b,meta:{title:'咔嗒',source:{kind:'user',license:'CC0',author:'me',url:'https://example.com/x'}}});
 assert.notEqual(second.sfxId,first.sfxId);
 const index=await readSfxIndex(root);
 assert.equal(Object.keys(index.assets).length,2);
 assert.equal(index.assets[first.sfxId].source.tool,'lumina-sfx');
 assert.equal(index.assets[first.sfxId].file,path.posix.join('audio/sfx',`${index.assets[first.sfxId].sha256}.wav`));
 // 两个镜头引用同一共享音效
 await writeFile(path.join(root,'sound-plan.json'),JSON.stringify({events:[
  {id:'s1-door',sceneId:'s1',eventId:'door',plannedFrame:3,sfxId:first.sfxId},
  {id:'s2-door',sceneId:'s2',eventId:'door',plannedFrame:40,sfxId:first.sfxId},
  {id:'s2-click',sceneId:'s2',eventId:'click',plannedFrame:45,sfxId:second.sfxId},
 ]}));
 const synced=await syncMaterialSound({cwd:root,artifact:{fps:30,...scenes()}});
 assert.equal(synced.events.length,3);
 assert.ok(synced.events.every(event=>event.status==='resolved'));
 assert.equal(synced.events[0].file,index.assets[first.sfxId].file);
 assert.equal(synced.events[1].file,index.assets[first.sfxId].file);
 const before=await readFile(path.join(root,'sound-plan.json'),'utf8');
 await setCueInstance({cwd:root,sceneId:'s2',eventId:'click',patch:{gainDb:-6,durationFrames:5}});
 const plan=JSON.parse(await readFile(path.join(root,'sound-plan.json'),'utf8'));
 assert.equal(plan.events[2].gainDb,-6);
 assert.equal(plan.events[0].gainDb,undefined);
 assert.equal(plan.events[1].gainDb,undefined);
 assert.notEqual(before,JSON.stringify(plan));
 // 共享文件只有一份
 const files=await readFile(path.join(root,index.assets[first.sfxId].file),'utf8');
 assert.equal(files,'AAA');
});

test('替换共享音效先列出受影响实例，确认后才切换引用，旧文件保留',async t=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'mat-sfx-replace-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const a=path.join(root,'a.wav'),b=path.join(root,'b.wav');
 await writeFile(a,'AAA');await writeFile(b,'BBB');
 const first=await registerSfx({cwd:root,file:a,meta:{title:'关门'}});
 await writeFile(path.join(root,'sound-plan.json'),JSON.stringify({events:[
  {id:'s1-door',sceneId:'s1',eventId:'door',plannedFrame:3,sfxId:first.sfxId},
  {id:'s2-door',sceneId:'s2',eventId:'door',plannedFrame:40,sfxId:first.sfxId},
 ]}));
 const preview=await replaceSfxAsset({cwd:root,oldSfxId:first.sfxId,file:b});
 assert.equal(preview.switched,false);
 assert.deepEqual(preview.affected,[{sceneId:'s1',eventId:'door'},{sceneId:'s2',eventId:'door'}]);
 let plan=JSON.parse(await readFile(path.join(root,'sound-plan.json'),'utf8'));
 assert.equal(plan.events[0].sfxId,first.sfxId);
 const applied=await replaceSfxAsset({cwd:root,oldSfxId:first.sfxId,file:b,confirm:true,meta:{title:'新关门'}});
 assert.equal(applied.switched,true);
 assert.equal(applied.switchedCount,2);
 plan=JSON.parse(await readFile(path.join(root,'sound-plan.json'),'utf8'));
 assert.equal(plan.events[0].sfxId,applied.sfxId);
 assert.equal(plan.events[1].sfxId,applied.sfxId);
 const index=await readSfxIndex(root);
 assert.ok(index.assets[first.sfxId]);
 assert.ok(index.assets[applied.sfxId]);
 await access(path.join(root,index.assets[first.sfxId].file));
});

test('复用优先：先命中项目共享资源，再命中共享素材库，不重复生成',async t=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'mat-sfx-reuse-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const file=path.join(root,'lib-door.wav');await writeFile(file,'LIB');
 const library={list:({kind})=>kind==='sfx'?{assets:[{id:'lib_1',kind:'sfx',title:'木门关闭',description:'关门声',tags:['door'],file:'files/x.wav',provenance:{sourceUrl:'https://example.com/sfx',author:'author'},license:{status:'approved',note:'CC0'}}]}:{assets:[]},filePath:async()=>file};
 const miss=await resolveSfx({cwd:root,query:'雨声',library});
 assert.equal(miss.sfxId,null);
 const hit=await resolveSfx({cwd:root,query:'关门',library});
 assert.equal(hit.reused,true);
 assert.equal(hit.from,'library');
 const index=await readSfxIndex(root);
 assert.equal(index.assets[hit.sfxId].source.kind,'library');
 assert.equal(index.assets[hit.sfxId].source.license,'approved');
 assert.equal(index.assets[hit.sfxId].source.url,'https://example.com/sfx');
 const again=await resolveSfx({cwd:root,query:'关门',library});
 assert.equal(again.from,'project');
 assert.equal(again.sfxId,hit.sfxId);
});

test('局部更新只刷新变化镜头的声音事件，其他镜头 cue 原样保留',async t=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'mat-sfx-scope-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const a=path.join(root,'a.wav');await writeFile(a,'AAA');
 const first=await registerSfx({cwd:root,file:a,meta:{title:'关门'}});
 await mkdir(path.join(root,'.runtime/sound'),{recursive:true});
 await writeFile(path.join(root,'sound-plan.json'),JSON.stringify({events:[
  {id:'s1-door',sceneId:'s1',eventId:'door',plannedFrame:3,sfxId:first.sfxId},
  {id:'s2-door',sceneId:'s2',eventId:'door',plannedFrame:40,sfxId:first.sfxId},
 ]}));
 const before=await syncMaterialSound({cwd:root,artifact:{fps:30,...scenes()}});
 // s2 的 cue 在 .runtime 里被标了自定义增益；只更新 s1 时 s2 原样保留。
 await writeFile(path.join(root,'.runtime/sound/sfx-cues.json'),JSON.stringify({schemaVersion:1,fps:30,events:[{...before.events[0],gainDb:-3},{...before.events[1],gainDb:-9,status:'resolved'}]}));
 await writeFile(path.join(root,'sound-plan.json'),JSON.stringify({events:[
  {id:'s1-door',sceneId:'s1',eventId:'door',plannedFrame:5,sfxId:first.sfxId},
  {id:'s2-door',sceneId:'s2',eventId:'door',plannedFrame:40,sfxId:first.sfxId},
 ]}));
 const after=await syncMaterialSound({cwd:root,artifact:{fps:30,...scenes()},changedSceneIds:['s1']});
 assert.equal(after.events[0].plannedFrame,5);
 assert.equal(after.events[1].gainDb,-9);
 assert.equal(after.events[1].sceneId,'s2');
});

test('声音面板 API：列出共享资源与实例、改实例失效审批、试听接口校验项目资源',async t=>{
 const {projectMaterialSfxRoutes}=await import('../apps/server/src/routes/material-sfx.ts');
 const root=await mkdtemp(path.join(os.tmpdir(),'mat-sfx-api-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const a=path.join(root,'a.wav');await writeFile(a,'AAA');
 const projectDir=path.join(root,'proj');await mkdir(projectDir,{recursive:true});
 const asset=path.join(root,'asset.wav');await writeFile(asset,'AAA');
 const registered=await registerSfx({cwd:projectDir,file:asset,meta:{title:'关门'}});
 await writeFile(path.join(projectDir,'sound-plan.json'),JSON.stringify({events:[{id:'s1-door',sceneId:'s1',eventId:'door',plannedFrame:3,sfxId:registered.sfxId}]}));
 const project={id:'p1',preset:'chaipian-remake',status:'PLAN_REVIEW',revisions:{plan:{hash:'h'}},checkpoints:{plan:{status:'approved'}},approvals:[]};
 let saved=null;
 const store={get:()=>project,save:value=>{saved=value},jobs:()=>[]};
 const queued=[];const workflow={projectDirFor:()=>projectDir,invalidate:(p,stage)=>{p.invalidated=stage;p.checkpoints.delivery.status='pending'},enqueue:(p,stage,details)=>{const job={id:'refresh',stage,...details};queued.push(job);return job}};
 const call=async(method,parts,body={})=>{
  let out=null,handled=false;
  handled=await projectMaterialSfxRoutes({req:{method},res:{},url:new URL('http://x/'),parts,store,workflow,library:null,json:(_r,_s,payload)=>{out=payload},body:async()=>Buffer.from(JSON.stringify(body)),base:root});
  return {handled,out};
 };
 const listed=await call('GET',['api','projects','p1','sfx']);
 assert.equal(listed.handled,true);
 assert.equal(listed.out.assets.length,1);
 assert.equal(listed.out.assets[0].scenes[0],'s1');
 assert.match(listed.out.assets[0].fileUrl,/^\/project-sfx\/p1\//);
 const cue=await call('POST',['api','projects','p1','sfx','cue'],{sceneId:'s1',eventId:'door',gainDb:-4});
 assert.equal(cue.out.updated,1);
 assert.equal(saved,null,'还没有可播放作品时只记录声音实例');
 assert.equal(project.checkpoints.plan.status,'approved');
 assert.equal(queued.length,0);
 const plan=JSON.parse(await readFile(path.join(projectDir,'sound-plan.json'),'utf8'));
 assert.equal(plan.events[0].gainDb,-4);
 project.revisions.production={artifact:{fps:30,scenes:[{id:'s1'}]},hash:'prod-old',livePreview:{verified:true,contentHash:'old'}};project.checkpoints.delivery={status:'approved'};project.status='DELIVERY_REVIEW';
 const updated=await call('POST',['api','projects','p1','sfx','cue'],{sceneId:'s1',eventId:'door',gainDb:-2});
 assert.equal(updated.out.refreshJobId,'refresh');
 assert.equal(saved.invalidated,'production');assert.equal(saved.checkpoints.plan.status,'approved');assert.equal(saved.checkpoints.delivery.status,'pending');
 assert.equal(saved.revisions.production.previewStale,true);assert.equal(saved.revisions.production.reviewVerified,false);assert.equal(saved.revisions.production.livePreview.stale,true);
 assert.deepEqual(queued,[{id:'refresh',stage:'preview-refresh',reviewStage:'production',previousStatus:'DELIVERY_REVIEW',soundChanged:true,affectedScenes:['s1']}]);
});
