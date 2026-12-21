import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm,readdir} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {prepareCompFrames,compRenderKey,compRenderTimeoutMs,compRenderWorkers} from '../apps/server/src/artifacts/comp-resume.ts';
import {RemotionRenderer} from '../apps/server/src/artifacts/renderer.ts';
import {retry} from '../apps/server/src/workflow/project-ops.ts';

const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aX0kAAAAASUVORK5CYII=','base64');

test('comp 恢复只采用完整且画幅一致的 PNG，内容或导出规格变化则隔离缓存',async t=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'comp-resume-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const backup=path.join(root,'backup'),render=path.join(root,'render');
 await mkdir(backup,{recursive:true});
 await writeFile(path.join(backup,'00000.png'),png);
 await writeFile(path.join(backup,'00001.png'),png.subarray(0,35));
 await mkdir(path.join(render,'_frames'),{recursive:true});
 await writeFile(path.join(render,'_frames','00002.png'),png.subarray(0,35));
 assert.equal(await prepareCompFrames(render,1,1,backup),1);
 assert.deepEqual(await readdir(path.join(render,'_frames')),['00000.png']);
 const script=path.join(root,'render.py');await writeFile(script,'renderer');
 const artifact={compPath:'comp.html',width:1,height:1,fps:30,compRenderer:{script}};
 const manifest={artifacts:[{path:'comp.html',sha256:'a'}]};
 const first=await compRenderKey(manifest,artifact,'preview');
 assert.notEqual(first,await compRenderKey(manifest,artifact,'final'));
 assert.notEqual(first,await compRenderKey({artifacts:[{path:'comp.html',sha256:'b'}]},artifact,'preview'));
 assert.equal(compRenderTimeoutMs(''),21600000);
});

test('comp 渲染直接传递原有完整帧、进度日志和长任务超时，无需重做 AI',async t=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'comp-resume-run-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const script=path.join(root,'render.py');await writeFile(script,'renderer');
 const backup=path.join(root,'backup');await mkdir(backup);
 await writeFile(path.join(backup,'00000.png'),png);
 const calls=[],logs=[];
 const renderer=new RemotionRenderer({run:async(cmd,args,options)=>{
  calls.push({args,options});options.onLog('render 1/2');
  await writeFile(args[args.indexOf('--out')+1],'fake movie');return '';
 }});
 renderer.validateVideo=async()=>({warnings:[]});
 const artifact={renderEngine:'comp',compPath:'comp.html',width:1,height:1,fps:30,compRenderer:{python:'python3',script}};
 await renderer.render(root,artifact,path.join(root,'preview.mp4'),'preview',{manifest:{artifacts:[{path:'comp.html',sha256:'a'}]},resumeFrames:backup,onLog:line=>logs.push(line)});
 assert.ok(calls[0].args.includes('--resume'));
 assert.ok(calls[0].options.timeout>1800000);
 assert.equal(calls[0].options.processGroup,true);
 assert.match(logs.join(''),/找到 1 张完整帧/);
 assert.match(logs.join(''),/render 1\/2/);
});

test('只修改独立混音文件可以复用画面帧，画面引用音频时仍重新渲染',async t=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'comp-audio-cache-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const script=path.join(root,'render.py');await writeFile(script,'renderer');
 await writeFile(path.join(root,'comp.html'),'<html><script>window.__seek = t => t</script></html>');
 const artifact={compPath:'comp.html',compAudio:'mix.wav',width:1920,height:1080,fps:30,compRenderer:{script}};
 const manifest=sha=>({workDir:root,audio:'mix.wav',artifacts:[{path:'comp.html',sha256:'same-visual'},{path:'mix.wav',sha256:sha}]});
 assert.equal(await compRenderKey(manifest('one'),artifact,'preview'),await compRenderKey(manifest('two'),artifact,'preview'));
 await writeFile(path.join(root,'comp.html'),'<script>const audio = new Audio("mix.wav")</script>');
 assert.notEqual(await compRenderKey(manifest('one'),artifact,'preview'),await compRenderKey(manifest('two'),artifact,'preview'));
});

test('comp 渲染显式传入并行 worker 数，不受 onetake vm_stat 空闲内存估算退化成 1 的影响',()=>{
 assert.equal(compRenderWorkers('preview',{}, {cores:10,totalGb:16}),8);
 assert.equal(compRenderWorkers('final',{}, {cores:10,totalGb:16}),5);
 assert.equal(compRenderWorkers('preview',{STUDIO_COMP_RENDER_WORKERS:'3'},{cores:10,totalGb:16}),3);
 assert.equal(compRenderWorkers('preview',{}, {cores:4,totalGb:4}),1);
 assert.throws(()=>compRenderWorkers('preview',{STUDIO_COMP_RENDER_WORKERS:'0'}),/STUDIO_COMP_RENDER_WORKERS/);
});

test('无新进展看门狗中止挂起的渲染并报告已完成的帧数',async t=>{
 const {renderStallMs}=await import('../apps/server/src/agents/process.ts');
 const {run,ProcessStalledError}=await import('../apps/server/src/agents/process.ts');
 const {renderProgressOf}=await import('../apps/server/src/artifacts/comp-resume.ts');
 assert.equal(renderStallMs(''),900000);
 assert.match(renderProgressOf('15 frames on 2 workers\n 3/15  12s'),/3\/15/);
 const logs=[];
 const promise=run(process.execPath,['-e','console.log("15 frames on 2 workers");console.log(" 3/15  12s");setInterval(()=>{},1000)'],{timeout:5000,stall:800,progress:renderProgressOf,onLog:line=>logs.push(line)});
 await assert.rejects(promise,(error)=>{
  assert.equal(error.name,'ProcessStalledError');
  assert.match(error.message,/无新进展/);
  assert.match(error.message,/3\/15/);
  return true;
 });
 assert.match(logs.join(''),/判定挂起/);
});

test('渲染缓存按内容哈希保留最近几份，续渲目录不被任务结束清理',async t=>{
 const {pruneCompRenderCaches}=await import('../apps/server/src/artifacts/comp-resume.ts');
 const root=await mkdtemp(path.join(os.tmpdir(),'comp-prune-'));t.after(()=>rm(root,{recursive:true,force:true}));
 for(const name of ['a','b','c','d']){
  await mkdir(path.join(root,'comp-render',name,'_frames'),{recursive:true});
  await writeFile(path.join(root,'comp-render',name,'_frames','00000.png'),png);
 }
 assert.equal(await pruneCompRenderCaches(root,2),2);
 const remaining=await readdir(path.join(root,'comp-render'));
 assert.equal(remaining.length,2);
 const {cleanupJobTempDirs}=await import('../apps/server/src/workflow/cleanup.ts');
 const cwd=path.join(root,'project');await mkdir(path.join(cwd,'ai_runtime/comp-render','k','_frames'),{recursive:true});
 await writeFile(path.join(cwd,'ai_runtime/comp-render','k','_frames','00000.png'),png);
 await mkdir(path.join(cwd,'.studio-tmp'),{recursive:true});
 await cleanupJobTempDirs(cwd);
 assert.equal((await readdir(path.join(cwd,'ai_runtime/comp-render','k','_frames'))).length,1);
});

test('OneTake 原生验收退出 1 时恢复 Agent，会话中断时才续渲',()=>{
 // This uses the real retry dispatch. An older version may have stored the
 // broad renderRetryable flag for a deterministic exit.
 const job={id:'failed-job',stage:'production',status:'failed',sessionId:'original-session',renderRetryable:true};
 const project={id:'test',status:'FAILED',failedStage:'production'};
 const queued=[];
 const ctx={store:{transaction:fn=>fn(),get:()=>project,jobs:()=>[job]},enqueue:(_project,stage,extra)=>queued.push({stage,...extra})};
 job.error='comp 渲染失败：python3 退出 1: render.py: read window not still';
 retry(ctx,project.id);
 assert.equal(queued[0].sessionId,'original-session');
 assert.equal(queued[0].resumeRenderFromJobId,undefined);
 job.error='comp 渲染失败：python3 退出 SIGKILL: interrupted';
 retry(ctx,project.id);
 assert.equal(queued[1].resumeRenderFromJobId,'failed-job');
 assert.equal(queued[1].sessionId,undefined);
});
