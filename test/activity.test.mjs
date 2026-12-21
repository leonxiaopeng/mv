import {test} from 'node:test';
import assert from 'node:assert/strict';
import {claudeActivityEvents,mergeActivity} from '../packages/shared/src/activity.ts';

test('Claude stream-json: thinking delta、full 块与工具调用/结果映射',()=>{
  assert.deepEqual(claudeActivityEvents({type:'system',subtype:'init'}),[{kind:'status',text:'已连接模型，开始思考…'}]);
  assert.deepEqual(claudeActivityEvents({type:'stream_event',event:{type:'content_block_start',content_block:{type:'thinking'}}}),[{kind:'thinkingStart'}]);
  assert.deepEqual(claudeActivityEvents({type:'stream_event',event:{type:'content_block_delta',delta:{type:'thinking_delta',thinking:'先看脚本'}}}),[{kind:'thinking',text:'先看脚本'}]);
  assert.deepEqual(claudeActivityEvents({type:'stream_event',event:{type:'content_block_delta',delta:{type:'text_delta',text:'好的'}}}),[{kind:'text',text:'好的'}]);
  assert.deepEqual(claudeActivityEvents({type:'stream_event',event:{type:'content_block_delta',delta:{type:'input_json_delta',partial_json:'{"a":'}}}),[]);
  const ev={type:'assistant',message:{content:[{type:'thinking',thinking:'思路'},{type:'text',text:'回复'},{type:'tool_use',id:'t1',name:'Read',input:{file_path:'/w/a.ts'}}]}};
  assert.deepEqual(claudeActivityEvents(ev),[{kind:'thinking',text:'思路',full:true},{kind:'text',text:'回复',full:true},{kind:'tool',id:'t1',tool:'Read',input:{file_path:'/w/a.ts'}}]);
  assert.deepEqual(claudeActivityEvents({type:'user',message:{content:[{type:'tool_result',tool_use_id:'t1',is_error:false,content:'ok'}]}}),[{kind:'toolDone',id:'t1',failed:false,output:'ok'}]);
  assert.deepEqual(claudeActivityEvents({type:'result',subtype:'error_during_execution',is_error:true,result:'API 失败'}),[{kind:'error',text:'API 失败'}]);
  assert.deepEqual(claudeActivityEvents({type:'result',subtype:'success',is_error:false,result:'done'}),[]);
  assert.deepEqual(claudeActivityEvents({type:'system',subtype:'api_retry',attempt:2}),[{kind:'status',text:'模型连接失败，正在重试（第 2 次）…'}]);
  assert.deepEqual(claudeActivityEvents({type:'system',subtype:'hook_started'}),[]);
});

test('reducer: 流式文本被完整块替换，不重复；thinking 在工具前结束',()=>{
  const events=[
    {at:1,kind:'thinkingStart'},
    {at:2,kind:'thinking',text:'先'},
    {at:3,kind:'thinking',text:'看脚本'},
    {at:10,kind:'thinking',text:'先看脚本',full:true},
    {at:20,kind:'tool',id:'t1',tool:'Read',input:{file_path:'/w/a.ts'}},
    {at:30,kind:'toolDone',id:'t1',failed:false,output:'内容'},
  ];
  const steps=mergeActivity(events);
  assert.equal(steps.length,2);
  assert.equal(steps[0].kind,'thinking');
  assert.equal(steps[0].text,'先看脚本');
  assert.equal(steps[0].finishedAt,20);
  assert.equal(steps[1].kind,'tool');
  assert.equal(steps[1].toolId,'t1');
  assert.equal(steps[1].output,'内容');
  assert.equal(steps[1].finishedAt,30);
});

test('reducer: 同一 tool 的 started/completed 按 id 合并；孤立失败生成失败行',()=>{
  const steps=mergeActivity([
    {at:1,kind:'tool',id:'c1',tool:'Bash',input:{command:'npm test'}},
    {at:2,kind:'tool',id:'c1',tool:'Bash',input:{command:'npm test -- x'}},
    {at:3,kind:'toolOutput',id:'c1',text:'running\n'},
    {at:4,kind:'toolOutput',id:'c1',text:'ok'},
    {at:5,kind:'toolDone',id:'c1',failed:false,output:'ok'},
    {at:6,kind:'toolDone',id:'ghost',failed:true},
  ]);
  assert.equal(steps.filter(s=>s.kind==='tool').length,2);
  const c1=steps.find(s=>s.toolId==='c1');
  assert.equal(c1.input.command,'npm test -- x');
  assert.equal(c1.output,'ok');
  assert.ok(c1.output.length<=2000);
  assert.equal(steps.at(-1).failed,true);
});

test('reducer: agentDone/finished 关闭未结束步骤，toolOutput 在无最终 output 时保留',()=>{
  const steps=mergeActivity([
    {at:1,kind:'tool',id:'c1',tool:'Bash',input:{command:'sleep 1'}},
    {at:2,kind:'toolOutput',id:'c1',text:'a'},
    {at:3,kind:'toolOutput',id:'c1',text:'b'},
    {at:4,kind:'agentDone'},
  ]);
  assert.equal(steps[0].finishedAt,4);
  assert.equal(steps[0].output,'ab');
  const live=mergeActivity([{at:1,kind:'text',text:'正在'}],{finished:false});
  assert.equal(live[0].finishedAt,undefined);
  const done=mergeActivity([{at:1,kind:'text',text:'正在'}],{finished:true});
  assert.equal(done[0].finishedAt,1);
});
