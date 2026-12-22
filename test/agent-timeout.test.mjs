import test from 'node:test';
import assert from 'node:assert/strict';
import {ProcessStalledError,ProcessTimeoutError,run} from '../apps/server/src/agents/process.ts';

test('长任务默认不设时间上限，只有显式传入时才启用超时或看门狗',async()=>{
 const result=await run(process.execPath,['-e','setTimeout(()=>console.log("done"),80)']);
 assert.match(result,/done/);
 const logs=[];
 await assert.rejects(run(process.execPath,['-e','setInterval(()=>{},1000)'],{timeout:50,onLog:line=>logs.push(line)}),ProcessTimeoutError);
 assert.match(logs.join(''),/运行时限/);
 await assert.rejects(run(process.execPath,['-e','setInterval(()=>{},1000)'],{stall:80}),ProcessStalledError);
});
