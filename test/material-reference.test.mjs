import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createProjectInput} from '../apps/server/src/routes/create-project.ts';
import {Store} from '../apps/server/src/database/store.ts';
import {Workflow} from '../apps/server/src/workflow/machine.ts';
import {IndexedArtifactAdapter} from '../apps/server/src/artifacts/collector.ts';

const fakeAgents={replacement:{id:'replacement',check:async()=>{},execute:async()=>({})}};
const fakeSkills={material:{id:'material-create',check:async()=>{},prepareTask:async()=>'',validateOutput:artifact=>artifact,validatePlan:plan=>plan}};

test('素材创作可上传参考视频：创建时冻结来源，预设固定 NMT 渲染目标',async t=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),'mat-ref-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const uploads=path.join(dir,'uploads');
 const assetFile=path.join(uploads,'clip/img.png');await mkdir(path.dirname(assetFile),{recursive:true});await writeFile(assetFile,'png');
 const breakdown={read:async(id)=>{if(id==='missing')throw new Error('拆片记录不存在');return {id,title:'参考片',stage:'uploaded',videoFile:'原片.mp4',subtitleFile:'原字幕.srt',videoInfo:{width:1080,height:1920,aspect:'9:16'}}}};
 const presets={'chaipian-remake':{id:'chaipian-remake',title:'素材创作'}};
 const input=await createProjectInput({input:{preset:'chaipian-remake',assets:[{name:'img.png',relativePath:'clip/img.png',path:assetFile}],referenceVideoId:'ref-12345678'},uploadsRoot:uploads,presets,skills:{},breakdown});
 assert.equal(input.referenceSource.id,'ref-12345678');
 assert.equal(input.referenceSource.videoFile,'原片.mp4');
 assert.equal(input.referenceSource.subtitleFile,'原字幕.srt');
 assert.deepEqual(input.referenceSource.videoInfo,{width:1080,height:1920,aspect:'9:16'});
 await assert.rejects(()=>createProjectInput({input:{preset:'chaipian-remake',assets:[],referenceVideoId:'missing'},uploadsRoot:uploads,presets,skills:{},breakdown}),/拆片记录不存在/);
 await assert.rejects(()=>createProjectInput({input:{preset:'chaipian-remake',assets:[],referenceVideoId:'ref-12345678',referenceBreakdownId:'ref-12345678'},uploadsRoot:uploads,presets,skills:{},breakdown}),/只能选择一个/);
 await assert.rejects(()=>createProjectInput({input:{preset:'chaipian-remake',assets:[],referenceSource:{id:'x',videoFile:'原片.mp4'}},uploadsRoot:uploads,presets,skills:{},breakdown}),/上传记录选择/);
 const store=new Store(path.join(dir,'data'));t.after(()=>store.db.close());
 const root=path.join(dir,'projects');await mkdir(root,{recursive:true});
 const w=new Workflow({store,root,uploadsRoot:uploads,agents:fakeAgents,skills:fakeSkills,artifacts:{indexed:new IndexedArtifactAdapter()},renderer:{}});
 const config=Object.fromEntries(['plan','production'].map(stage=>[stage,{agent:'replacement',skill:'material',artifact:'indexed'}]));
 const project=w.create({title:'我的素材',brief:'基于素材做视频',preset:'chaipian-remake',config,assets:[{name:'img.png',relativePath:'clip/img.png',path:assetFile}],referenceSource:input.referenceSource});
 assert.equal(project.referenceSource.id,'ref-12345678');
 assert.equal(project.referenceSource.videoFile,'原片.mp4');
 assert.equal(project.template.renderTarget,'nmt');
 assert.equal(project.config.plan.skill,undefined);
 // 不带参考视频的素材创作同样固定 NMT，不强制参考
 const noRef=w.create({title:'无参考',brief:'基于素材做视频',preset:'chaipian-remake',config,assets:[]});
 assert.equal(noRef.referenceSource,null);
 assert.equal(noRef.referenceBreakdown,null);
 assert.equal(noRef.template.renderTarget,'nmt');
 assert.throws(()=>w.create({title:'坏来源',brief:'x',preset:'chaipian-remake',config,referenceSource:{id:'x'}}),/参考视频来源无效/);
});
