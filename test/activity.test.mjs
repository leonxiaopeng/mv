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

import {traceBlocks,activityFace,activityGroupKind,activityTarget,toolFileChanges,activityGroupSummary,thoughtLine,formatElapsed} from '../packages/shared/src/activity.ts';

test('显示动词：中英文工具名归类，未知工具兜底',()=>{
  assert.equal(activityFace({kind:'thinking'}).done,'已思考');
  assert.equal(activityFace({kind:'error'}).done,'执行出错');
  assert.equal(activityFace({kind:'tool',tool:'Bash'}).done,'已运行');
  assert.equal(activityFace({kind:'tool',tool:'command_execution'}).kind,'command');
  assert.equal(activityFace({kind:'tool',tool:'Read'}).done,'已读取');
  assert.equal(activityFace({kind:'tool',tool:'Write'}).done,'已编辑');
  assert.equal(activityFace({kind:'tool',tool:'apply_patch'}).done,'已编辑');
  assert.equal(activityFace({kind:'tool',tool:'Grep'}).kind,'search');
  assert.equal(activityFace({kind:'tool',tool:'WebSearch'}).kind,'web');
  assert.equal(activityFace({kind:'tool',tool:'update_plan'}).kind,'plan');
  assert.equal(activityFace({kind:'tool',tool:'mcp__fs__read_file'}).kind,'tool');
  assert.equal(activityFace({kind:'tool',tool:'SomeUnknown'}).busy,'正在调用工具');
});

test('展示目标：文件只取 basename，命令取首行，apply_patch 多文件显示数量',()=>{
  assert.equal(activityTarget({kind:'tool',tool:'Read',input:{file_path:'/w/src/a.tsx'}}),'a.tsx');
  assert.equal(activityTarget({kind:'tool',tool:'Bash',input:{command:'npm test\nmore'}}),'npm test');
  assert.equal(activityTarget({kind:'tool',tool:'apply_patch',input:{changes:[{path:'/w/a.ts'}]}}),'a.ts');
  assert.equal(activityTarget({kind:'tool',tool:'apply_patch',input:{changes:[{path:'/w/a.ts'},{path:'/w/b.ts'}]}}),'2 个文件');
  assert.equal(activityTarget({kind:'tool',tool:'mcp__fs__read_file',input:{}}),'fs/read_file');
});

test('文件改动：Claude Edit/Write 有行数，Codex changes 只有 kind',()=>{
  assert.deepEqual(toolFileChanges({kind:'tool',tool:'Edit',input:{file_path:'/w/a.ts',old_string:'a\nb',new_string:'a\nb\nc\nd'}}),[{path:'a.ts',kind:'update',add:4,del:2}]);
  assert.deepEqual(toolFileChanges({kind:'tool',tool:'Write',input:{file_path:'/w/a.ts',content:'a\nb\n'}}),[{path:'a.ts',kind:'add',add:2,del:0}]);
  assert.deepEqual(toolFileChanges({kind:'tool',tool:'apply_patch',input:{changes:[{path:'/w/a.ts',kind:'update'},{path:'/w/b.ts',kind:'delete'}]}}),[{path:'a.ts',kind:'update'},{path:'b.ts',kind:'delete'}]);
  assert.deepEqual(toolFileChanges({kind:'tool',tool:'Bash',input:{command:'ls'}}),[]);
});

test('分组、摘要与思考标题',()=>{
  const steps=[
    {id:'1',kind:'thinking',text:'先看分镜\n**调整镜头顺序**',finishedAt:2},
    {id:'2',kind:'tool',tool:'Bash',toolId:'t',finishedAt:3},
    {id:'3',kind:'tool',tool:'Read',toolId:'r',finishedAt:4},
  ];
  const blocks=traceBlocks(steps,{live:false});
  assert.equal(blocks.length,1);
  assert.equal(blocks[0].type,'activity');
  assert.equal(blocks[0].steps.length,3);
  const textBlocks=traceBlocks([{id:'a',kind:'text',text:'段落'},...steps],{live:false});
  assert.equal(textBlocks[0].type,'text');
  assert.equal(activityGroupSummary(steps),'已运行命令、读取文件');
  assert.equal(activityGroupSummary(steps,{active:true}),'正在运行命令、读取文件');
  assert.equal(activityGroupSummary([{id:'1',kind:'thinking',text:'x'}]),'已思考');
  assert.equal(activityGroupKind(steps),'command');
  assert.equal(thoughtLine('第一行\n第二行',false),'第一行');
  assert.equal(thoughtLine('第一行\n**重点**\n第三行',true),'重点');
  assert.equal(formatElapsed(4200),'4s');
  assert.equal(formatElapsed(80000),'1m 20s');
});

test('Claude 输出参数启用 --include-partial-messages，并逐行发事件',async()=>{
  const {readFile}=await import('node:fs/promises');
  const src=await readFile(new URL('../apps/server/src/agents/claude-runner.ts',import.meta.url),'utf8');
  assert.match(src,/--include-partial-messages/);
  assert.match(src,/claudeActivityEvents/);
  assert.match(src,/ctx\.onEvent/);
});

test('run() 支持 onStdin 交互式写入并在 turn 完成后结束进程',async()=>{
  const {run}=await import('../apps/server/src/agents/process.ts');
  const lines=[];
  const out=await run(process.execPath,['-e',`let b='';process.stdin.on('data',d=>{b+=d;const i=b.indexOf('\\n');if(i>=0){const m=JSON.parse(b.slice(0,i));console.log(JSON.stringify({id:m.id,echo:m.method}));}});`],{
    timeout:10000,
    onStdin:(write,end)=>{write(JSON.stringify({id:1,method:'ping'})+'\n');},
    onLine:line=>{lines.push(line);if(JSON.parse(line).echo==='ping')return true},
  });
  assert.equal(lines.length,1);
  assert.equal(JSON.parse(lines[0]).echo,'ping');
  assert.ok(out.includes('ping'));
});

import {createActivitySink,compactActivity} from '../apps/server/src/agents/activity-store.ts';

test('sink 合并连续增量与工具输出，finish 追加 agentDone 并 flush',async()=>{
  const job={id:'j1'};let writes=0;
  const sink=createActivitySink(job,()=>{writes++},{intervalMs:10000});
  sink.onEvent({kind:'thinking',text:'先'});
  sink.onEvent({kind:'thinking',text:'看'});
  sink.onEvent({kind:'tool',id:'t',tool:'Bash',input:{command:'ls'}});
  sink.onEvent({kind:'toolOutput',id:'t',text:'a'});
  sink.onEvent({kind:'toolOutput',id:'t',text:'b'});
  sink.onEvent({kind:'text',text:'好'});
  assert.equal(job.activity.filter(e=>e.kind==='thinking').length,1);
  assert.equal(job.activity.find(e=>e.kind==='thinking').text,'先看');
  assert.equal(job.activity.find(e=>e.kind==='toolOutput').text,'ab');
  assert.ok(job.activityRev>=6);
  sink.finish();
  assert.equal(job.activity.at(-1).kind,'agentDone');
  assert.equal(writes,1);
  const again=createActivitySink(job,()=>{},{intervalMs:10000});
  assert.deepEqual(job.activity,[]);
  assert.equal(job.activityRev,0);
  again.flush();
});

test('compactActivity 裁剪旧工具详情、截断长文本并只插一次省略提示',()=>{
  const events=[];
  for(let i=0;i<25;i++)events.push({at:i,kind:'tool',id:'t'+i,tool:'Bash',input:{command:'echo '+i}},{at:i,kind:'toolDone',id:'t'+i,failed:false,output:'out'+i});
  events.unshift({at:0,kind:'thinking',text:'x'.repeat(500)});
  const compacted=compactActivity(events,{recentTools:20,maxEvents:300});
  assert.equal(compacted[0].text.length,200);
  assert.equal(compacted[0].truncated,true);
  assert.equal(compacted.find(e=>e.kind==='tool'&&e.id==='t0').input,undefined);
  assert.ok(compacted.find(e=>e.kind==='tool'&&e.id==='t24').input);
  assert.equal(compacted.length,events.length);
  const many=[];
  for(let i=0;i<400;i++)many.push({at:i,kind:'status',text:'s'+i});
  const capped=compactActivity(many,{maxEvents:300});
  assert.equal(capped.length,300);
  assert.equal(capped[0].kind,'status');
  assert.match(capped[0].text,/部分执行记录超过保存上限，已省略/);
  const twice=compactActivity(capped,{maxEvents:300});
  assert.equal(twice.filter(e=>e.kind==='status'&&/超过保存上限/.test(e.text)).length,1);
});

test('Codex app-server 映射：reasoning 增量、命令/文件/搜索工具与输出增量',async()=>{
  const {createCodexTurnMapper}=await import('../apps/server/src/agents/codex-app-server.ts');
  const m=createCodexTurnMapper();
  const ev=(method,params)=>m.notification(method,params);
  assert.deepEqual(ev('item/reasoning/summaryTextDelta',{itemId:'r1',delta:'先'}),[{kind:'thinking',text:'先'}]);
  assert.deepEqual(ev('item/reasoning/summaryTextDelta',{itemId:'r1',delta:'看'}),[{kind:'thinking',text:'看'}]);
  assert.deepEqual(ev('item/reasoning/summaryTextDelta',{itemId:'r2',delta:'再'}),[{kind:'thinkingStart'},{kind:'thinking',text:'再'}]);
  assert.deepEqual(ev('item/completed',{item:{id:'r1',type:'reasoning',summary:['先看'],content:[]}}),[]);
  assert.deepEqual(ev('item/completed',{item:{id:'r3',type:'reasoning',summary:[],content:['原始思考']}}),[{kind:'thinking',text:'原始思考',full:true}]);
  const started=ev('item/started',{item:{id:'c1',type:'commandExecution',command:'npm test'}});
  assert.deepEqual(started,[{kind:'tool',id:'c1',tool:'Bash',input:{command:'npm test'}}]);
  assert.deepEqual(ev('item/commandExecution/outputDelta',{itemId:'c1',delta:'ok'}),[{kind:'toolOutput',id:'c1',text:'ok'}]);
  const done=ev('item/completed',{item:{id:'c1',type:'commandExecution',command:'npm test',aggregatedOutput:'ok',exitCode:0,status:'completed'}});
  assert.equal(done.at(-1).kind,'toolDone');
  assert.equal(done.at(-1).failed,false);
  assert.equal(done.at(-1).output,'ok');
  const fc=ev('item/started',{item:{id:'f1',type:'fileChange',changes:[{path:'/w/a.ts',kind:'add'}]}});
  assert.deepEqual(fc,[{kind:'tool',id:'f1',tool:'apply_patch',input:{changes:[{path:'/w/a.ts',kind:'add'}]}}]);
  const fcDone=ev('item/completed',{item:{id:'f1',type:'fileChange',changes:[{path:'/w/a.ts',kind:'add'}],status:'completed'}});
  assert.equal(fcDone.at(-1).failed,false);
  assert.deepEqual(ev('item/started',{item:{id:'w1',type:'webSearch',query:'风格'}}),[ {kind:'tool',id:'w1',tool:'WebSearch',input:{query:'风格'}}]);
  const err=ev('turn/completed',{threadId:'th',turn:{id:'u1',status:'failed',error:{message:'超时'}}});
  assert.ok(err.some(e=>e.kind==='error'&&e.text==='超时'));
  assert.equal(m.state.status,'failed');
  assert.deepEqual(m.request('item/commandExecution/requestApproval',{}),{result:{decision:'accept'}});
  assert.equal(m.request('item/unknown',{}).error.code,-32601);
});

test('Codex app-server 客户端：握手、thread/start、turn/start、delta 与完成',async()=>{
  const {CodexAppServerClient}=await import('../apps/server/src/agents/codex-app-server.ts');
  const writes=[];const events=[];const sessions=[];
  const c=new CodexAppServerClient({onEvent:e=>events.push(e),onSession:id=>sessions.push(id)});
  c.bind(chunk=>writes.push(JSON.parse(chunk)));
  c.start({prompt:'你好',cwd:'/w',model:'m'});
  assert.equal(writes[0].method,'initialize');
  c.line(JSON.stringify({id:writes[0].id,result:{userAgent:'x'}}));
  assert.equal(writes[1].method,'initialized');
  assert.equal(writes[2].method,'thread/start');
  assert.equal(writes[2].params.config.project_doc_max_bytes,0);
  assert.match(writes[2].params.baseInstructions,/视频创作执行器/);
  assert.match(writes[2].params.developerInstructions,/平台仓库的开发、测试和构建指令不属于视频任务/);
  c.line(JSON.stringify({id:writes[2].id,result:{thread:{id:'th1'}}}));
  assert.deepEqual(sessions,['th1']);
  assert.equal(writes[3].method,'turn/start');
  c.line(JSON.stringify({method:'turn/started',params:{threadId:'th1',turn:{id:'u1'}}}));
  c.line(JSON.stringify({method:'item/agentMessage/delta',params:{threadId:'th1',turnId:'u1',itemId:'a1',delta:'{"summary":"完成"}'}}));
  const stop=c.line(JSON.stringify({method:'turn/completed',params:{threadId:'th1',turn:{id:'u1',status:'completed'}}}));
  assert.equal(stop,true);
  assert.equal(c.result().summary,'完成');
  assert.equal(c.error(),null);
});

test('runJob 的日志写入节流：连续 onLog 不逐次写库，结束时写出最终日志',async()=>{
  const {readFile}=await import('node:fs/promises');
  const src=await readFile(new URL('../apps/server/src/workflow/job-runner.ts',import.meta.url),'utf8');
  assert.match(src,/let flushTimer|let persistTimer|lastLogPersist/);
  assert.match(src,/setTimeout\(/);
  assert.match(src,/clearTimeout\(/);
});

test('项目接口只对最新与最新带活动的任务返回 activity，SSE 签名含 activityRev',async()=>{
  const {readFile}=await import('node:fs/promises');
  const src=await readFile(new URL('../apps/server/src/routes/projects.ts',import.meta.url),'utf8');
  assert.match(src,/activityRev\|\|0/);
  assert.match(src,/trimJobs/);
  const {trimJobs}=await import('../apps/server/src/routes/projects.ts');
  const jobs=[{id:'a',status:'completed',log:'x',activity:[{kind:'status',at:1,text:'old'}],activityRev:3},{id:'b',status:'completed',log:'y'},{id:'c',status:'running',log:'z',activity:[{kind:'status',at:2,text:'new'}],activityRev:1}];
  const out=trimJobs(jobs);
  assert.equal(out[0].activity,undefined);
  assert.equal(out[2].activity.length,1);
  assert.equal(out[2].activityRev,1);
});

test('AgentActivity 使用共享 reducer，不再自己解析 CLI 日志展示实时过程',async()=>{
  const {readFile}=await import('node:fs/promises');
  const src=await readFile(new URL('../apps/web/src/components/AgentActivity.tsx',import.meta.url),'utf8');
  assert.match(src,/mergeActivity/);
  assert.match(src,/traceBlocks/);
  assert.match(src,/packages\/shared\/src\/activity/);
  assert.doesNotMatch(src,/limit=4|limit=3/);
  assert.match(src,/parseAgentActivity/);
});

test('修复：长思考流式后完整块不重复（超过 2000 字）',()=>{
  const long='a'.repeat(2500);
  const steps=mergeActivity([
    {at:1,kind:'thinking',text:long},
    {at:2,kind:'text',text:long},
    {at:3,kind:'thinking',text:long,full:true},
    {at:4,kind:'text',text:long,full:true},
  ]);
  assert.equal(steps.filter(s=>s.kind==='thinking').length,1);
  assert.equal(steps.filter(s=>s.kind==='text').length,1);
  assert.equal(steps[0].text.length,2000);
});

test('修复：重复的完整文本（不同轮次）不被去重吞掉',()=>{
  const steps=mergeActivity([
    {at:1,kind:'text',text:'已完成检查',full:true},
    {at:2,kind:'tool',id:'t1',tool:'Bash',input:{command:'ls'}},
    {at:3,kind:'toolDone',id:'t1',failed:false},
    {at:4,kind:'text',text:'已完成检查',full:true},
  ]);
  assert.equal(steps.filter(s=>s.kind==='text').length,2);
});

test('修复：sink 构造时清空旧记录会在 flush 时立即落库',()=>{
  const job={id:'j1',activity:[{kind:'status',at:1,text:'old'}],activityRev:5};
  let writes=0;
  const sink=createActivitySink(job,()=>{writes++},{intervalMs:10000});
  assert.deepEqual(job.activity,[]);
  sink.flush();
  assert.equal(writes,1);
  sink.finish();
});

test('修复：文件名含空格时仍只显示 basename',()=>{
  assert.equal(activityTarget({kind:'tool',tool:'Read',input:{file_path:'/Users/me/My Project/a.ts'}}),'a.ts');
});

test('修复：formatElapsed 不出现 60s / 1m 60s',()=>{
  assert.equal(formatElapsed(59999),'59s');
  assert.equal(formatElapsed(119500),'1m 59s');
  assert.equal(formatElapsed(4200),'4s');
  assert.equal(formatElapsed(80000),'1m 20s');
});

test('修复：compactActivity 恰好保留最近 20 个工具的详情',()=>{
  const events=[];
  for(let i=0;i<25;i++)events.push({at:i,kind:'tool',id:'t'+i,tool:'Bash',input:{command:'echo '+i}},{at:i,kind:'toolDone',id:'t'+i,failed:false,output:'out'+i});
  const compacted=compactActivity(events,{recentTools:20,maxEvents:300});
  assert.equal(compacted.find(e=>e.kind==='tool'&&e.id==='t4').input,undefined);
  assert.ok(compacted.find(e=>e.kind==='tool'&&e.id==='t5').input);
  assert.equal(compacted.find(e=>e.kind==='toolDone'&&e.id==='t4').output,undefined);
  assert.ok(compacted.find(e=>e.kind==='toolDone'&&e.id==='t5').output);
});

test('修复：Codex 握手（initialize/thread/resume）不算 turn 已开始',async()=>{
  const {CodexAppServerClient}=await import('../apps/server/src/agents/codex-app-server.ts');
  const writes=[];let activity=0;
  const c=new CodexAppServerClient({onActivity:()=>{activity++}});
  c.bind(chunk=>writes.push(JSON.parse(chunk)));
  c.start({prompt:'hi',cwd:'/w',resumeId:'old'});
  c.line(JSON.stringify({id:writes[0].id,result:{}}));
  assert.equal(writes.at(-1).method,'thread/resume');
  assert.equal(activity,0);
  c.line(JSON.stringify({id:writes.at(-1).id,result:{thread:{id:'old'}}}));
  assert.equal(writes.at(-1).method,'turn/start');
  assert.equal(activity,0);
  // turn/start 成功才算真正开始
  const turnReq=writes.at(-1);
  c.line(JSON.stringify({id:turnReq.id,result:{turn:{id:'u1'}}}));
  assert.ok(activity>=1);
});

test('修复：job-runner 节流延迟不会为负；/jobs 也走 trimJobs',async()=>{
  const {readFile}=await import('node:fs/promises');
  const runner=await readFile(new URL('../apps/server/src/workflow/job-runner.ts',import.meta.url),'utf8');
  assert.match(runner,/Math\.max\(0,\s*400-\(now-lastLogPersist\)/);
  const routes=await readFile(new URL('../apps/server/src/routes/projects.ts',import.meta.url),'utf8');
  assert.match(routes,/operation==='jobs'\?trimJobs\(store\.jobs\(id\)\)/);
});

test('Codex 用量累计本轮请求，去除恢复前历史与重复通知',async()=>{
 const {createCodexTurnMapper}=await import('../apps/server/src/agents/codex-app-server.ts');
 const m=createCodexTurnMapper();
 const usage=(input,output,cached)=>({inputTokens:input,outputTokens:output,cachedInputTokens:cached,totalTokens:input+output,reasoningOutputTokens:0});
 const first={tokenUsage:{last:usage(100,10,80),total:usage(10100,1010,8080)}};
 m.notification('thread/tokenUsage/updated',first);
 m.notification('thread/tokenUsage/updated',first);
 m.notification('thread/tokenUsage/updated',{tokenUsage:{last:usage(130,20,100),total:usage(10230,1030,8180)}});
 assert.equal(m.state.usage.input_tokens,230);
 assert.equal(m.state.usage.output_tokens,30);
 assert.equal(m.state.usage.cached_input_tokens,180);
 assert.equal(m.state.usage.total_tokens,260);
 assert.equal(m.state.usage.request_count,2);
 assert.equal(m.state.usage.last_request_input_tokens,130);
 assert.equal(m.state.usage.requests.length,2);
});
