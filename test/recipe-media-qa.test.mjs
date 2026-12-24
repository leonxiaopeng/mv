import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import os from 'node:os';import path from 'node:path';
import {Store} from '../apps/server/src/database/store.ts';
import {Workflow} from '../apps/server/src/workflow/machine.ts';
import {IndexedArtifactAdapter} from '../apps/server/src/artifacts/collector.ts';
import {runRecipeMediaQa} from '../apps/server/src/qa/recipe-media.ts';
import {studioSourceDigest} from '../packages/shared/src/studio-check.ts';
const execFileAsync=promisify(execFile);
const plan={schemaVersion:2,understanding:{summary:'开场'},style:{direction:'亮'},assets:{existing:[],needs:[]},scenes:[{id:'s1',purpose:'开场',narration:'你好',visual:'标题',durationSeconds:1}],skillSources:[]};
const sb={schemaVersion:1,fps:12,width:320,height:180,scenes:[{id:'s1',startFrame:0,durationFrames:12,narration:'',design:'标题',assets:[]}]};
async function makeVideo(file,{kind='moving'}){
 await mkdir(path.dirname(file),{recursive:true});
 const source=kind==='black'?'color=c=black:s=320x180:d=1:r=12':'testsrc=size=320x180:rate=12:duration=1';
 const args=['-hide_banner','-loglevel','error','-y','-f','lavfi','-i',source];
 if(kind!=='black')args.push('-f','lavfi','-i','sine=frequency=440:duration=1');
 args.push(...(kind==='black'?['-an']:['-shortest','-c:a','aac']),'-c:v','libx264','-pix_fmt','yuv420p',file);
 await execFileAsync('ffmpeg',args);
}
async function writeReport(cwd){const sourceDigest=await studioSourceDigest(cwd);await mkdir(path.join(cwd,'skills_producer/context'),{recursive:true});await writeFile(path.join(cwd,'skills_producer/context/check-report.json'),JSON.stringify({ok:true,sourceDigest,checkedAt:new Date().toISOString(),items:[]}));}

test('成片机检：黑屏+缺音轨报问题并生成接触表；正常视频通过',async t=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),'recipe-media-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const artifact={fps:12,width:320,height:180,scenes:[{id:'s1',startFrame:0,durationFrames:12}],requireAudio:true};
 const black=path.join(dir,'black.mp4');await makeVideo(black,{kind:'black'});
 const bad=await runRecipeMediaQa({video:black,artifact,manifest:{},outputDir:path.join(dir,'qa-black')});
 assert.equal(bad.ok,false);
 assert.ok(bad.warnings.some(w=>/黑/.test(w)),bad.warnings.join('；'));
 assert.ok(bad.warnings.some(w=>/音轨/.test(w)));
 assert.ok(bad.sheetPath&&bad.frames.length);
 const good=path.join(dir,'good.mp4');await makeVideo(good,{kind:'moving'});
 const ok=await runRecipeMediaQa({video:good,artifact,manifest:{},outputDir:path.join(dir,'qa-good')});
 assert.equal(ok.ok,true,ok.warnings.join('；'));
 assert.equal(ok.hasAudio,true);
});

async function mk(t,{agentWrite,render}){
 const root=await mkdtemp(path.join(os.tmpdir(),'recipe-media-flow-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const store=new Store(root);t.after(()=>store.db.close());const calls=[],renders=[];
 const fake={id:'replacement',check:async()=>{},execute:async(task,{cwd})=>{
  calls.push({stage:task.stage});
  if(task.stage==='plan')await writeFile(path.join(cwd,'creative-plan.json'),JSON.stringify(plan));
  else if(task.stage==='production')await agentWrite({cwd,round:calls.filter(c=>c.stage==='production').length});
  return {workDir:cwd,summary:'完成'};
 }};
 const renderer={check:async()=>{},render:async(cwd,artifact,output)=>{renders.push(output);await render({artifact,output,round:renders.length})}};
 const w=new Workflow({store,root,uploadsRoot:path.join(root,'uploads'),agents:{replacement:fake},artifacts:{indexed:new IndexedArtifactAdapter()},renderer});
 const p=w.create({title:'素材片',brief:'用素材做片',preset:'chaipian-remake',config:{creation:{agent:'replacement',artifact:'indexed'}}});
 await mkdir(path.join(w.projectDirFor(store.get(p.id)),'audio'),{recursive:true});
 w.start(p.id);await w.tick();await w.tick();
 let x=store.get(p.id);assert.equal(x.status,'PLAN_REVIEW',x.error);
 w.approve(p.id,'plan',x.revisions.plan.hash,{confirmOpenNeeds:true,confirmRenderIssues:true});
 await w.tick();
 return {store,p,calls,renders};
}

test('成片机检不过：自动让 agent 修一轮并重渲染，第二次通过',async t=>{
 const {store,p,calls,renders}=await mk(t,{
  agentWrite:async({cwd,round})=>{
   await writeFile(path.join(cwd,'storyboard.json'),JSON.stringify(round===1?sb:{...sb,scenes:[{...sb.scenes[0],design:'修复后'}]}));
   if(round===1)await writeReport(cwd);
  },
  render:async({output,round})=>makeVideo(output,{kind:round===1?'black':'moving'}),
 });
 const x=store.get(p.id);assert.equal(x.status,'DELIVERY_REVIEW',x.error);
 assert.equal(calls.filter(c=>c.stage==='production').length,2,'机检失败后只自动修一轮');
 assert.equal(renders.length,2);
 assert.equal(x.revisions.production.quality.mediaQa.ok,true);
});

test('成片机检修复一轮仍不过：保留结果并带提示进入审核，不失败',async t=>{
 const {store,p,calls}=await mk(t,{
  agentWrite:async({cwd,round})=>{
   await writeFile(path.join(cwd,'storyboard.json'),JSON.stringify(round===1?sb:{...sb,scenes:[{...sb.scenes[0],design:'仍然不行'}]}));
   if(round===1)await writeReport(cwd);
  },
  render:async({output})=>makeVideo(output,{kind:'black'}),
 });
 const x=store.get(p.id);assert.equal(x.status,'DELIVERY_REVIEW',x.error);
 assert.equal(calls.filter(c=>c.stage==='production').length,2);
 assert.equal(x.revisions.production.quality.mediaQa.ok,false);
 assert.ok(x.revisions.production.quality.mediaQa.warnings.length>0);
});

test('渲染执行失败：自动让 agent 修一轮并重渲染成功',async t=>{
 const {store,p,calls,renders}=await mk(t,{
  agentWrite:async({cwd,round})=>{
   await writeFile(path.join(cwd,'storyboard.json'),JSON.stringify(round===1?sb:{...sb,scenes:[{...sb.scenes[0],design:'修好渲染'}]}));
   if(round===1)await writeReport(cwd);
  },
  render:async({output,round})=>{
   if(round===1)throw new Error('页面执行失败：renderAt 未定义');
   await makeVideo(output,{kind:'moving'});
  },
 });
 const x=store.get(p.id);assert.equal(x.status,'DELIVERY_REVIEW',x.error);
 assert.equal(calls.filter(c=>c.stage==='production').length,2,'渲染失败自动修一轮');
 assert.equal(renders.length,2);
 assert.equal(x.revisions.production.quality.mediaQa.ok,true);
});
