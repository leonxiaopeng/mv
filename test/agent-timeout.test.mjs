import test from 'node:test';
import assert from 'node:assert/strict';
import {agentStallMs,agentTimeoutMs,ProcessTimeoutError,run} from '../apps/server/src/agents/process.ts';

test('AI 任务默认允许两小时，运行时限可配置并拒绝无效值',()=>{
  assert.equal(agentTimeoutMs(''),7200000);
  assert.equal(agentTimeoutMs('45'),2700000);
  assert.throws(()=>agentTimeoutMs('0'),/STUDIO_AGENT_TIMEOUT_MINUTES/);
  assert.equal(agentStallMs(''),900000);
  assert.equal(agentStallMs('8'),480000);
  assert.throws(()=>agentStallMs('0'),/STUDIO_AGENT_STALL_MINUTES/);
});

test('执行器在主动结束超时进程时报告超时，而不是退出码 143',async()=>{
  const logs=[];
  await assert.rejects(run(process.execPath,['-e','setInterval(()=>{},1000)'],{timeout:50,onLog:line=>logs.push(line)}),ProcessTimeoutError);
  assert.match(logs.join(''),/运行时限/);
});
