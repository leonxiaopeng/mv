import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {acquireCodexLease,codexWorkspaceHome,localCodexSession,recoverCodexResume} from '../apps/server/src/agents/codex-session.ts';
import {run} from '../apps/server/src/agents/process.ts';
import {drainWorker} from '../apps/server/src/jobs/worker.ts';

test('Codex 运行目录和会话恢复严格按项目隔离，同一项目拒绝第二个执行器',async t=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'codex-recovery-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const a=path.join(root,'a'),b=path.join(root,'b');
 const id='01a28eca-63f2-7b90-ae09-38f54825c4d4';
 const sessions=path.join(codexWorkspaceHome(a),'sessions','2026','12','19');
 await mkdir(sessions,{recursive:true});
 await writeFile(path.join(sessions,`rollout-2026-12-19-${id}.jsonl`),'{}');
 assert.equal(await localCodexSession(codexWorkspaceHome(a),id),id);
 assert.equal(await localCodexSession(codexWorkspaceHome(b),id),undefined);
 const first=acquireCodexLease(a);
 try {
  assert.throws(()=>acquireCodexLease(a),/仍有 Codex 会话运行/);
  acquireCodexLease(b).release();
 }finally{first.release()}
 acquireCodexLease(a).release();
});

test('Codex 恢复启动写入冲突时只创建一次新会话，已开始工作或取消则不重试',async()=>{
 const conflict=new Error('thread-store conflict: thread a already has an active writer');
 const calls=[],logs=[];
 const result=await recoverCodexResume('old-session',async id=>{
  calls.push(id);
  if(id)throw conflict;
  return 'continued';
 },line=>logs.push(line));
 assert.equal(result,'continued');
 assert.deepEqual(calls,['old-session',undefined]);
 assert.match(logs.join(''),/仅自动尝试一次/);
 let attempts=0;
 await assert.rejects(recoverCodexResume('old-session',async(_id,started)=>{attempts++;started();throw conflict},()=>{}),conflict);
 assert.equal(attempts,1);
 const controller=new AbortController();
 await assert.rejects(recoverCodexResume('old-session',async()=>{controller.abort();throw conflict},()=>{},controller.signal),conflict);
 assert.equal(attempts,1);
 await assert.rejects(recoverCodexResume('old-session',async()=>{throw new Error('network error')},()=>{}),/network error/);
});

test('取消后仅在真实子进程退出时结算，避免旧会话仍在写入',async()=>{
 const controller=new AbortController();let closed=false;
 const command='process.on("SIGTERM",()=>setTimeout(()=>{console.log("closed");process.exit(0)},120));console.log("ready");setInterval(()=>{},1000)';
 const promise=run(process.execPath,['-e',command],{signal:controller.signal,timeout:5000,onLog:line=>{
  if(line.includes('ready'))controller.abort();
  if(line.includes('closed'))closed=true;
 }});
 await assert.rejects(promise,{name:'AbortError'});
 assert.equal(closed,true);
});

test('控制器收到关闭请求先停止取新任务，并等待当前作业完成',async()=>{
 let busy=true,stopped=false,closed=false;
 const draining=drainWorker(()=>{stopped=true},()=>busy,5).then(()=>{closed=true});
 await new Promise(resolve=>setTimeout(resolve,20));
 assert.equal(stopped,true);
 assert.equal(closed,false);
 busy=false;
 await draining;
 assert.equal(closed,true);
});
