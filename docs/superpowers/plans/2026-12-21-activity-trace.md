# AI 执行过程可视化（Activity Trace）Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the log-regex「AI 实时动态」with a real execution trace: server adapters normalize Claude stream-json and Codex app-server JSON-RPC into one persisted event stream; a shared reducer + React component render thinking, tool calls, file changes, outputs and errors with per-round folding, live updates and history.

**Architecture:** `packages/shared/src/activity.ts` holds pure types, Claude event mapping, reducer (`mergeActivity`), grouping and Chinese display helpers. Server: `apps/server/src/agents/activity-store.ts` (incremental-event sink + `compactActivity` cap), `codex-app-server.ts` (JSON-RPC client + notification mapper), `claude-runner.ts` (adds `--include-partial-messages` + emits events), `codex-runner.ts` (execute switches from `exec --json` to `app-server`), `process.ts` (`onStdin` hook), `job-runner.ts` (log write throttle), `routes/projects.ts` (SSE revision + response trim). Web: `AgentActivity.tsx` rewrite, `ProjectProgress.tsx` history, `CreativeAnalysis.tsx` prop update, `style.css`.

**Tech Stack:** Node 22 TypeScript (run directly, `.ts` extensions in server/shared imports), node:test, React + esbuild/Vite web bundle, no new dependencies.

**Spec:** `docs/superpowers/specs/2026-12-21-activity-trace-design.md`

## Global Constraints

- Creator-facing Chinese copy; default one line per step, details inside `<details>`; thinking folds to one title line (`thoughtLine`).
- No new npm dependencies, no Tailwind/icon library (inline SVG only), no Markdown renderer (plain text `white-space: pre-wrap`).
- `AGENTS.md`: platform does not depend on a specific Agent/model/Skill; event data is written by the platform to the `job` record only; agent writes stay confined to the project workdir (Codex keeps `sandbox-exec` outer sandbox + isolated `CODEX_HOME` + lease).
- Event cap: recent 20 tool calls keep full `input`/`output`/`detail`; `maxEvents=300`; per-event truncation `input` ≤4000 serialized chars, `output`/`toolOutput` text ≤2000 chars, `thinking`/`text` ≤8000 chars.
- Consecutive streaming `thinking`/`text` deltas and consecutive `toolOutput` for the same tool id are merged by the sink into one persisted event.
- SSE signature uses monotonic `job.activityRev` (not `activity.length`). `trimJobs` returns `activity` only for the newest job and the newest job that has `activity`.
- Claude runs with `--include-partial-messages`; Codex runs via `codex app-server --stdio` (no `codex exec --json` path left). `thread/start` uses `approvalPolicy:'never'`, `sandbox:'danger-full-access'`, `config:{bypass_hook_trust:true}`; `run()` keeps timeout/stall/process-group cleanup.
- Existing export paths of `codex-runner.ts` (`codexSandboxProfile`, `prepareCodexHome`, `minimalCodexConfig`, `cachedMarketplaceConfig`, `isolatedMcpHome`, `codexTopLevelString`, `readCodexDefaultModel`, `CodexAdapter`) stay importable from that file so `test/adapters.test.mjs` and other modules keep working.
- Run `npm test`, `npm run build`, `npm run typecheck` before claiming completion.

## Review Focus

- A job restarted after controller restart (same job re-executed): the sink must clear old `activity`/`activityRev` at the start of `agent.execute` so no duplicate/stale steps show.
- Long streaming run (>300 events, per-token deltas): deltas merge, old tool detail is trimmed, the overflow notice is inserted once, and the frontend still receives updates (SSE driven by `activityRev`, not length).
- Job that keeps running after `agent.execute` returns (render/collect): the trace must show completed steps, not「正在…」, because `finish()` appended `agentDone`.
- Codex `thread/resume` fails with「already has an active writer」: `recoverCodexResume` falls back to a fresh `thread/start` once; other resume errors surface as job failure with session kept.
- Claude CLI run where the model emits no `thinking` blocks (observed on DeepSeek): trace still shows text + tool calls; a `thinking_delta` stream followed by a full `assistant` thinking block must not duplicate or leak the「1+1等于2。」-style text twice.

---

### Task 1: Shared activity types, Claude event mapping and reducer

**Files:**
- Create: `packages/shared/src/activity.ts`
- Test: `test/activity.test.mjs` (new)

**Interfaces:**
- Produces:
```ts
export type ActivityEventInput =
 | {kind:'status';text:string} | {kind:'error';text:string}
 | {kind:'thinkingStart'} | {kind:'thinking';text:string;full?:boolean}
 | {kind:'text';text:string;full?:boolean}
 | {kind:'tool';id:string;tool:string;input?:unknown;detail?:string}
 | {kind:'toolOutput';id:string;text:string}
 | {kind:'toolDone';id:string;failed?:boolean;output?:string}
 | {kind:'agentDone'};
export type ActivityEvent = ActivityEventInput & {at:number};
export interface ActivityStep {id:string;kind:'thinking'|'text'|'tool'|'error';text?:string;toolId?:string;tool?:string;input?:unknown;detail?:string;startedAt?:number;finishedAt?:number|string;failed?:boolean;output?:string;truncated?:boolean}
export function claudeActivityEvents(event:any):ActivityEventInput[]
export function mergeActivity(events:ActivityEvent[],opts?:{finished?:boolean}):ActivityStep[]
```

- [ ] **Step 1: Write the failing tests**

`test/activity.test.mjs`:
```js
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test test/activity.test.mjs`
Expected: FAIL (cannot find module `../packages/shared/src/activity.ts`)

- [ ] **Step 3: Implement `packages/shared/src/activity.ts`**

Implement the types above and:
- `claudeActivityEvents(event)` exactly per spec §2: `system/init` → status「已连接模型，开始思考…」; `system/api_retry` → status「模型连接失败，正在重试（第 N 次）…」(omit `（第 N 次）` if no numeric `attempt`); `stream_event` `content_block_start` with `content_block.type==='thinking'` → `thinkingStart`; `content_block_delta` `thinking_delta` → `{kind:'thinking',text:delta.thinking}`, `text_delta` → `{kind:'text',text:delta.text}`; `input_json_delta` and other `stream_event` types ignored; `assistant` maps each `message.content` block (`thinking`→thinking full, `text`→text full, `tool_use`→tool with id/name/input); `user` maps each `tool_result` to `toolDone` with `id=tool_use_id`, `failed=Boolean(is_error)`, `output` = string content or JSON/string join of content array, truncated to 2000 chars; `result` with `is_error || subtype!=='success'` → `error` with text `result.result || result.api_error_status || result.subtype`; all other events return `[]`. Never throw on malformed events.
- `mergeActivity(events, {finished=false}={})`: follow spec §4. Step ids: tools use `toolId` as `id`; thinking/text get `thinking-<n>` / `text-<n>` where n is the event index. Rules:
  - `thinkingStart`: close an open non-tool step (`finishedAt=at`); push a new open thinking step.
  - `thinking`/`text`: if `full` and an open step of the same kind exists whose text already contains the incoming text (or vice-versa after trimming), replace/keep accordingly (replace when the open step's text is a prefix of the full text, skip when the open step already contains the full text); if `full` with no open same-kind step, push a new step `{finishedAt:at}` (already finished) unless its text is empty. Non-full deltas append to an open same-kind step or push a new open one. Opening a thinking/text step closes a previous open thinking step. Pushing text closes an open thinking step.
  - `tool`: close any open non-tool step at `at`; find existing step with `toolId===id` and update `tool`/`input` (new input replaces old), else push `{id:'tool-'+id,kind:'tool',toolId:id,tool,input,startedAt:at}`.
  - `toolOutput`: find tool step by `toolId`; append to `step.output` (creating it), then slice to 2000 chars; ignore if not found.
  - `toolDone`: find tool step; set `finishedAt=at`, `failed=Boolean(failed)`, and if `output` non-empty set `output=output.slice(0,2000)` (it replaces streamed output); if not found and `failed`, push `{id:'tool-'+id,kind:'tool',toolId:id,tool:'',finishedAt:at,failed:true}`.
  - `error`: close open thinking; push `{id:'error-'+i,kind:'error',text,startedAt:at,finishedAt:at}`.
  - `status`: ignored for visible steps (no step).
  - `agentDone`: close every open step with `finishedAt=at`; mark as finished.
  - If `finished` (from opts or `agentDone`), close any remaining open step with `finishedAt` = last event's `at` (or `'done'`).
  - Keep at most 2000 chars per `thinking`/`text` step text in the reducer too (slice).

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test test/activity.test.mjs`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add packages/shared/src/activity.ts test/activity.test.mjs
git commit -m "feat(activity): shared activity event model, Claude mapping and reducer"
```

---

### Task 2: Shared display helpers and trace grouping

**Files:**
- Modify: `packages/shared/src/activity.ts`
- Test: `test/activity.test.mjs` (append)

**Interfaces:**
- Produces:
```ts
export type TraceBlock = {type:'text';id:string;text:string} | {type:'activity';id:string;steps:ActivityStep[];active?:boolean};
export function traceBlocks(steps:ActivityStep[],opts?:{live?:boolean}):TraceBlock[]
export function activityFace(step:ActivityStep):{kind:string;busy:string;done:string}
export function activityGroupKind(steps:ActivityStep[]):string
export function activityTarget(step:ActivityStep):string
export function toolFileChanges(step:ActivityStep):{path:string;kind:'add'|'update'|'delete';add?:number;del?:number}[]
export function activityGroupSummary(steps:ActivityStep[],opts?:{active?:boolean}):string
export function thoughtLine(text:string,streaming?:boolean):string
export function formatElapsed(ms:number):string
```

- [ ] **Step 1: Write the failing tests**

Append to `test/activity.test.mjs`:
```js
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test test/activity.test.mjs`
Expected: FAIL (missing exports)

- [ ] **Step 3: Implement helpers in `packages/shared/src/activity.ts`**

- `activityFace`: spec §4 mapping. Order matters: check specific before generic — `verify`/`workflow` not needed; normalize tool by stripping `mcp__.*` prefix into `{kind:'tool', busy:'正在调用工具', done:'已调用工具'}` but for target display keep `server/tool`. Rules (case-insensitive on full tool name): `bash|shell|command|terminal|^exec` → command; `read|view` → read (also `read_file`); `write|edit|patch|apply_patch|file_change|notebookedit` → edit; `search|grep|glob|list|find` → search; `web|fetch` → web; `todo|update_plan|plan` → plan; `image_generation|imagegen` → image（正在生成图片/已生成图片）; `view_image` → read; default tool.
- `traceBlocks(steps,{live})`: text steps become `{type:'text',id,text}`; non-text steps (`thinking`,`tool`,`error`) accumulate into `{type:'activity',id:first.id,steps:[...]}`; if `live`, the last block is `active:true` when it is an activity block.
- `activityGroupKind`: most frequent `activityFace(step).kind` among non-thinking/error steps (skip `thinking`/`status`); ties pick the first; empty → `'thinking'`.
- `activityTarget`: `thinking` → `thoughtLine(step.text, !step.finishedAt)`; `tool` with `mcp__server__tool` and no file/command input → `server/tool`; read input keys in order `file_path,filePath,path,command,cmd,query,pattern,url,todos`; `apply_patch` uses `input.changes`: 0 → `''`, 1 → basename of `changes[0].path`, >1 → `${n} 个文件`; for `read`/`edit` kinds take basename (split on `/` and `\`); command/target takes first line, trimmed, sliced to 120 chars.
- `toolFileChanges`: `Edit`/`MultiEdit`: `file_path` basename, `kind:'update'`, `add` = count lines of `new_string` (empty → 0; `split('\n').length`), `del` = lines of `old_string`. `Write`: `kind:'add'`, `add` = lines of `content`, `del:0`. `apply_patch`: map each `input.changes` element `{path,kind?,diff?}` to `{path:basename, kind: kind||'update', ...(diff? lineCounts(diff):{})}` where `lineCounts` counts lines starting with `+`/`-` excluding `+++`/`---`. Everything else → `[]`.
- `activityGroupSummary(steps,{active=false})`: spec §4: skip thinking/status; produce unique action nouns from `activityFace` done labels (strip leading `已`), mapped to nouns: 运行→运行命令, 读取→读取文件, 编辑→编辑文件, 搜索→搜索代码, 浏览→浏览网页, 查看→查看文件, 生成图片→生成图片, 更新计划→更新计划, 调用工具→调用工具; keep order, max 3 then add「等」; prefix `active?'正在':'已'`; if no non-thinking steps → `active?'正在思考':'已思考'`.
- `thoughtLine(text, streaming=false)`: last `**...**` match (2–80 chars, no newline) if any; else strip `*#`>`` from each line, keep non-empty; `streaming ? last : first`; '' if none.
- `formatElapsed(ms)`: `<60s` → `${Math.round(ms/1000)}s` (min `1s` for ≥1000ms, `<1000` → `${ms}ms`); else `${Math.floor(ms/60000)}m ${Math.round((ms%60000)/1000)}s`.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test test/activity.test.mjs`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add packages/shared/src/activity.ts test/activity.test.mjs
git commit -m "feat(activity): display helpers, file-change extraction and trace grouping"
```

---

### Task 3: Claude runner emits activity events (partial messages)

**Files:**
- Modify: `packages/shared/src/types.ts` (`ExecutionContext`)
- Modify: `apps/server/src/agents/claude-runner.ts`
- Test: `test/activity.test.mjs` (append runner-args + event-emission test), `test/adapters.test.mjs` (if a Claude arg assertion needs updating)

**Interfaces:**
- Consumes: `claudeActivityEvents`, `ActivityEventInput` (Task 1).
- Produces: `ExecutionContext.onEvent?: (event: ActivityEventInput) => void` in `packages/shared/src/types.ts`; `ClaudeAdapter.execute` calls `ctx.onEvent?.(event)` for every mapped event.

- [ ] **Step 1: Write the failing test**

Append to `test/activity.test.mjs`:
```js
test('Claude 输出参数启用 --include-partial-messages，并逐行发事件',async()=>{
  const {readFile}=await import('node:fs/promises');
  const src=await readFile(new URL('../apps/server/src/agents/claude-runner.ts',import.meta.url),'utf8');
  assert.match(src,/--include-partial-messages/);
  assert.match(src,/claudeActivityEvents/);
  assert.match(src,/ctx\.onEvent/);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test test/activity.test.mjs`
Expected: FAIL (pattern `--include-partial-messages` not found)

- [ ] **Step 3: Implement**

- `packages/shared/src/types.ts`: import type `ActivityEventInput` from `./activity.ts`; add `onEvent?:(event:ActivityEventInput)=>void;` to `ExecutionContext`.
- `apps/server/src/agents/claude-runner.ts`: import `claudeActivityEvents` from `../../../../packages/shared/src/activity.ts`; add `'--include-partial-messages'` to `args` array right after `'--verbose'`; in `onLine`, after parsing `event`, call `for(const mapped of claudeActivityEvents(event))ctx.onEvent?.(mapped)`. Ensure `onLine` still records `sessionId` and `resultEvent` exactly as before (parse JSON once).
- Check `test/adapters.test.mjs` for args assertions; if any assert exact Claude args, update to include `--include-partial-messages`.

- [ ] **Step 4: Run tests**

Run: `node --test test/activity.test.mjs test/adapters.test.mjs`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add packages/shared/src/types.ts apps/server/src/agents/claude-runner.ts test/activity.test.mjs test/adapters.test.mjs
git commit -m "feat(activity): emit normalized activity events from the Claude runner"
```

---

### Task 4: `run()` stdin hook

**Files:**
- Modify: `apps/server/src/agents/process.ts`
- Test: `test/activity.test.mjs` (append)

**Interfaces:**
- Produces: `RunOptions.onStdin?: (write:(chunk:string)=>void, end:(chunk?:string)=>void)=>void`. When provided, called right after spawn; `run()` must NOT auto-end stdin with `p.stdin.end(input)` (the hook's `end` does it). `write` writes directly to `p.stdin`; `end(chunk?)` writes optional chunk then calls `p.stdin.end()`.

- [ ] **Step 1: Write the failing test**

Append to `test/activity.test.mjs`:
```js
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test test/activity.test.mjs`
Expected: FAIL (`onStdin` ignored, process exits without echo)

- [ ] **Step 3: Implement in `apps/server/src/agents/process.ts`**

Add `onStdin` to `RunOptions` and destructuring; after `try{if(p.pid)onSpawn?.(p.pid)}...` block replace `p.stdin.end(input);` with:
```ts
if(onStdin)onStdin(chunk=>{if(!p.stdin.destroyed)p.stdin.write(chunk)},chunk=>{if(!p.stdin.destroyed)p.stdin.end(chunk)});
else p.stdin.end(input);
```
Keep existing `p.stdin.on('error')` EPIPE handling.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test test/activity.test.mjs`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add apps/server/src/agents/process.ts test/activity.test.mjs
git commit -m "feat(process): expose onStdin hook for JSON-RPC child processes"
```

---

### Task 5: Activity sink and compaction

**Files:**
- Create: `apps/server/src/agents/activity-store.ts`
- Test: `test/activity.test.mjs` (append)

**Interfaces:**
- Consumes: `ActivityEvent`, `ActivityEventInput` (Task 1).
- Produces:
```ts
export function compactActivity(events:ActivityEvent[],opts?:{recentTools?:number;maxEvents?:number}):ActivityEvent[]
export function createActivitySink(job:any,persist:()=>void,opts?:{intervalMs?:number;recentTools?:number;maxEvents?:number}):{onEvent:(event:ActivityEventInput)=>void;flush:()=>void;finish:()=>void}
```
`createActivitySink`: on construction sets `job.activity=[]`, `job.activityRev=0`. `onEvent` fills `at=Date.now()` (if absent), merges consecutive no-`full` `thinking`/`text` into last event when its kind matches and it has no `full` (append `text`, slice combined to 8000), merges consecutive `toolOutput` with same `id` into last event `text` (slice 2000); otherwise pushes a deep-copied event truncated (`input` JSON.stringify ≤4000 → if longer store string `${json.slice(0,3997)}…`? keep object truncated via serialized placeholder `{__truncated:true,text:...}`; `output` ≤2000). Applies `compactActivity`, increments `job.activityRev`, schedules `persist` at most once per `intervalMs` (default 500). `flush()` clears timer, calls `persist()`. `finish()` pushes `{kind:'agentDone',at:Date.now()}` if last event isn't `agentDone`, then `flush()`. Timer must be `.unref?.()` so tests exit.

- [ ] **Step 1: Write the failing tests**

Append to `test/activity.test.mjs`:
```js
test('sink 合并连续增量与工具输出，finish 追加 agentDone 并 flush',async()=>{
  const {createActivitySink}=await import('../apps/server/src/agents/activity-store.ts');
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
  // imported below with compactActivity
});
```
Move the compaction test into its own import line at the top of the file: `import {compactActivity} from '../apps/server/src/agents/activity-store.ts';` and write:
```js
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test test/activity.test.mjs`
Expected: FAIL (module not found)

- [ ] **Step 3: Implement `apps/server/src/agents/activity-store.ts`**

- `OMITTED='部分执行记录超过保存上限，已省略。'`
- `compactActivity(events,{recentTools=20,maxEvents=300})`: find index of the `(recentTools)`-th tool from the end (`kind==='tool'`); any `tool` before it → strip `input`,`detail`; matching `toolDone` before it → strip `output`; any `thinking`/`text` before it with `text.length>200` → slice 200 + `truncated:true`; `toolOutput` before it → drop; preserve `thinkingStart`/`agentDone`. Then if length > `maxEvents`, drop from the front until length is `maxEvents-1`, then unshift `{kind:'status',at:firstDroppedAt,text:OMITTED}` unless the current first event is already that status text (in which case drop to maxEvents keeping it). Return new array, never mutate input.
- `createActivitySink(job,persist,{intervalMs=500,recentTools,maxEvents}={})`: as Interfaces above. Truncation: `input` — if `JSON.stringify(input).length>4000` store `{truncated:true,text:json.slice(0,3900)}`; `output`/`toolOutput` slice 2000; `thinking`/`text` slice 8000 in `onEvent`.
- Tests: run with a large `intervalMs` (10000) and call `finish()` synchronously so the timer never fires and `writes===1` is deterministic. No `unref` assertion needed if the test always clears the timer via `finish()`, but still call `persistTimer.unref?.()` in the sink.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test test/activity.test.mjs`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add apps/server/src/agents/activity-store.ts test/activity.test.mjs
git commit -m "feat(activity): bounded activity sink with delta merging and compaction"
```

---

### Task 6: Wire the sink into all agent.execute call sites

**Files:**
- Modify: `apps/server/src/workflow/creative-stage.ts` (around line 241)
- Modify: `apps/server/src/workflow/stage-handlers.ts` (conversation, around line 187)
- Modify: `apps/server/src/workflow/review-repair.ts` (around line 136)
- Modify: `apps/server/src/material/agent.ts` (around line 97)
- Modify: `apps/server/src/workflow/workbench-apply.ts` (around line 83)

**Interfaces:**
- Consumes: `createActivitySink` (Task 5), `ExecutionContext.onEvent` (Task 3).

- [ ] **Step 1: Update each call site**

In each file, import `{createActivitySink}` from `../agents/activity-store.ts` (relative path `../agents/...`; `material/agent.ts` uses `../agents/activity-store.ts`). Right before `agent.execute(...)`:
```ts
const activity=createActivitySink(job,()=>ctx.store.job(job));
```
Add `onEvent: activity.onEvent` to the context object passed to `agent.execute`, and wrap the call in `try{...}finally{activity.finish()}` so `finish()` always runs (including throws). For `creative-stage.ts`, the existing `try{...}finally{job.agentDurationMs=...}` can host `activity.finish()` in that same finally; keep `appendLog` untouched. Do not create a sink when `agent.execute` is skipped due to recovered render (no sink → `job.activity` remains unset, old-tasks fallback still works).
- `workbench-apply.ts` and `review-repair.ts` have no `try/finally` around execute — add one.

- [ ] **Step 2: Run existing workflow tests**

Run: `node --test test/workflow.test.mjs test/review-repair.test.mjs`
Expected: PASS (fake agents ignore `onEvent`; job records now gain empty `activity` arrays after agent stages — tests must still pass)

- [ ] **Step 3: Typecheck**

Run: `npm run typecheck`
Expected: PASS

- [ ] **Step 4: Commit**

```bash
git add apps/server/src/workflow/creative-stage.ts apps/server/src/workflow/stage-handlers.ts apps/server/src/workflow/review-repair.ts apps/server/src/material/agent.ts apps/server/src/workflow/workbench-apply.ts
git commit -m "feat(activity): record activity events for every agent execution"
```

---

### Task 7: Codex app-server client and mapper

**Files:**
- Create: `apps/server/src/agents/codex-app-server.ts`
- Modify: `apps/server/src/agents/codex-runner.ts` (replace `execute` body only; keep all helper exports)
- Test: `test/activity.test.mjs` (append mapper + client protocol tests using fake stdio lines)

**Interfaces:**
- Consumes: `ActivityEventInput` (Task 1), `run()` + `onStdin` (Task 4), `recoverCodexResume`, `acquireCodexLease`, `prepareCodexHome`, `codexWorkspaceHome`, `localCodexSession`, `isCodexWriterConflict` (existing).
- Produces in `codex-app-server.ts`:
```ts
export interface CodexTurnMapper {
  state:{threadId:string;turnId:string;status:'running'|'completed'|'failed';error:string;lastMessage:string;usage:any};
  notification(method:string,params:any):ActivityEventInput[];
  request(method:string,params:any):{result?:any;error?:{code:number;message:string}};
}
export function createCodexTurnMapper():CodexTurnMapper;
export class CodexAppServerClient {
  constructor(opts:{onEvent?:(e:ActivityEventInput)=>void;onSession?:(id:string)=>void});
  bind(write:(chunk:string)=>void):void;
  start(opts:{prompt:string;cwd:string;model?:string;resumeId?:string;images?:string[]}):void;
  line(line:string):boolean; // consume one stdout line; returns true when process should stop
  finish():void; // called when process closed: if not completed, set error
  interrupt():void;
  result():{summary?:string;sessionId?:string;usage:any;interaction:any};
  error():Error|null;
}
```

- [ ] **Step 1: Write the failing tests**

Append to `test/activity.test.mjs`:
```js
test('Codex app-server 映射：reasoning 增量、命令/文件/搜索工具与输出增量',async()=>{
  const {createCodexTurnMapper}=await import('../apps/server/src/agents/codex-app-server.ts');
  const m=createCodexTurnMapper();
  const ev=(method,params)=>m.notification(method,params);
  assert.deepEqual(ev('item/reasoning/summaryTextDelta',{itemId:'r1',delta:'先'}),[{kind:'thinking',text:'先'}]);
  assert.deepEqual(ev('item/reasoning/summaryTextDelta',{itemId:'r1',delta:'看'}),[{kind:'thinking',text:'看'}]);
  // itemId 变化（新的 reasoning 块）时 mapper 自身发出 thinkingStart 以切分思考段落
  assert.deepEqual(ev('item/reasoning/summaryTextDelta',{itemId:'r2',delta:'再'}),[{kind:'thinkingStart'},{kind:'thinking',text:'再'}]);
  // 已有增量的 reasoning item 在 completed 时不重复发完整块
  assert.deepEqual(ev('item/completed',{item:{id:'r1',type:'reasoning',summary:['先看'],content:[]}}),[]);
  // 没有收到任何增量的 reasoning item 在 completed 时发完整块（DeepSeek 等无 summary 模型走 content）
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
```

Note: the mapper tracks the last reasoning `itemId`; a delta for a different `itemId` first emits `thinkingStart` so the reducer starts a new thinking step. Reasoning items that already received deltas emit nothing on completion; items with no delta emit `thinking{full:true}` using `summary` joined or `content` joined. Same rule for `agentMessage`: with deltas → sets `lastMessage` only; without deltas → emits `text{full:true}`.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test test/activity.test.mjs`
Expected: FAIL (module missing)

- [ ] **Step 3: Implement `apps/server/src/agents/codex-app-server.ts`**

`createCodexTurnMapper()`:
- `state={threadId:'',turnId:'',status:'running',error:'',lastMessage:'',usage:null}`; track `reasonedItems=new Set()`, `textItems=new Set()`.
- `notification(method,params)`:
  - `item/agentMessage/delta` → mark `textItems.add(itemId)`, return `[{kind:'text',text:delta}]`.
  - `item/reasoning/summaryTextDelta` / `item/reasoning/textDelta` → if `itemId!==lastReasoningItem` set `lastReasoningItem=itemId` and prepend `{kind:'thinkingStart'}` (only when there was a previous reasoning item or deltas already open? Always emit `thinkingStart` when the item changes from a different previous item; the first delta of a session does not need one — emit `thinkingStart` only if `lastReasoningItem` was set and differs); mark `reasonedItems.add(itemId)`, append `{kind:'thinking',text:delta}`.
  - `item/started` / `item/completed`: delegate `itemEvents(item, completed)`:
    - `commandExecution` → on start `[{kind:'tool',id,tool:'Bash',input:{command}}]`; on completed `[{kind:'tool',id,tool:'Bash',input:{command}},{kind:'toolDone',id,failed:(exitCode!=null&&exitCode!==0)||status==='failed',output:aggregatedOutput}]`.
    - `fileChange` → start `[{kind:'tool',id,tool:'apply_patch',input:{changes: changes.map(({path,kind})=>({path,kind}))}}]`; completed same `tool` + `toolDone{failed: status==='failed'||status==='declined'}`. (If item has `diff` per change keep it.)
    - `mcpToolCall` → start `[{kind:'tool',id,tool:'mcp__'+server+'__'+tool,input:arguments||{}}]`; completed tool + `toolDone{failed:Boolean(error)||status==='failed', output: result?JSON.stringify(result).slice(0,2000):undefined}`.
    - `webSearch` → start `[{kind:'tool',id,tool:'WebSearch',input:{query}}]`; completed same tool + `toolDone{failed:false}`.
    - `imageGeneration` → start `[{kind:'tool',id,tool:'image_generate',input:{prompt:revisedPrompt||''}}]`; completed tool + `toolDone{failed:Boolean(failure)||status==='failed'}`.
    - `imageView` → start `[{kind:'tool',id,tool:'view_image',input:{path}}]`; completed tool + `toolDone{failed:false}`.
    - `plan` → completed `[{kind:'tool',id,tool:'update_plan',input:{plan:text}},{kind:'toolDone',id,failed:false}]`.
    - `dynamicToolCall` → start `[{kind:'tool',id,tool, input:arguments}]`; completed tool + `toolDone{failed:success===false||status==='failed', output: contentItems?JSON.stringify(contentItems).slice(0,2000):undefined}`.
    - `collabAgentToolCall` → start `[{kind:'tool',id,tool:'Agent',input:{prompt}}]`; completed tool + `toolDone{failed:status==='failed', output:''}`.
    - `agentMessage`: on completed: `state.lastMessage=text||''`; if `textItems` has id → `[]`, else `[{kind:'text',text,full:true}]`.
    - `reasoning`: on completed: text = `(summary||[]).join('\n\n') || (content||[]).join('\n\n')`; if empty or `reasonedItems.has(id)` → `[]`; else `[{kind:'thinking',text,full:true}]`.
    - others (`userMessage`,`hookPrompt`,`functionCallOutput`,`contextCompaction`,`sleep`,`enteredReviewMode`,`exitedReviewMode`,`subAgentActivity`) → `[]`.
  - `item/commandExecution/outputDelta` → `[{kind:'toolOutput',id:itemId,text:delta}]`.
  - `item/fileChange/patchUpdated` → if `item` present, `[{kind:'tool',id:item.id,tool:'apply_patch',input:{changes:...}}]`, else `[]`. (Params shape may carry `item` or `changes`; handle both `params.item` and `params.changes`+`params.itemId`.)
  - `error` → if `willRetry`: `[{kind:'status',text:'模型连接失败，正在重试…'}]`; else set `state.error=params.error?.message||''`, return `[]`.
  - `thread/tokenUsage/updated` → set `state.usage` from `params.tokenUsage?.last` mapped `{input_tokens:inputTokens,output_tokens:outputTokens,cached_input_tokens:cachedInputTokens,reasoning_output_tokens:reasoningOutputTokens,total_tokens:totalTokens}`; return `[]`.
  - `turn/started` → set `state.turnId=params.turn?.id||''` if empty; return `[]`.
  - `turn/completed` → `const turn=params.turn||{}`; if `turn.status==='completed'` set `state.status='completed'`; else set `state.status='failed'`, `state.error=turn.error?.message||state.error||('Codex turn '+turn.status)`, return `[{kind:'error',text:state.error}]`; return `[]`.
  - any other notification → `[]`.
- `request(method)`: for `item/commandExecution/requestApproval`, `item/fileChange/requestApproval`, `item/permissions/requestApproval`, `applyPatchApproval`, `execCommandApproval` → `{result:{decision:'accept'}}`; else `{error:{code:-32601,message:'method not supported: '+method}}`.

`CodexAppServerClient`:
- fields: `write`, `nextId=1`, `pending=new Map<number,'initialize'|'thread/start'|'thread/resume'|'turn/start'>()`, `mapper=createCodexTurnMapper()`, `startOpts`, `started=false`, `closed=false`, `requests=[...]`? Only needs the four request kinds.
- `bind(write)`: store write.
- `start({prompt,cwd,model,resumeId,images})`: store opts; send `{id:nextId++,method:'initialize',params:{clientInfo:{name:'ai-video-studio',title:'AI Video Studio',version:'1'}}}` with pending kind `'initialize'`.
- `request(id,method,params)`: sends JSON line.
- `line(line)`: trim; if not starts `{` return false; parse catch return false. If `msg.id!=null && msg.method===undefined` → resolve pending: `initialize` success → send `{method:'initialized',params:{}}` then send `thread/start` `{cwd:startOpts.cwd, ...(model?{model}:{}), approvalPolicy:'never', sandbox:'danger-full-access', config:{bypass_hook_trust:true}}` or `thread/resume` `{threadId:resumeId, cwd, ...(model?{model}:{}), approvalPolicy:'never', sandbox:'danger-full-access', config:{bypass_hook_trust:true}}`; error → `this.failure=new Error(...)` return true. `thread/start|resume` result → `threadId=result.thread.id`; onSession?.(id); send `turn/start` with `{threadId, input:[{type:'text',text:prompt,text_elements:[]}, ...(images||[]).map(path=>({type:'localImage',path}))]}`; error → failure = `new Error((method==='thread/resume'?'thread/resume failed: ':'Codex app-server 失败：')+(msg.error?.message||'unknown'))`. return true. `turn/start` result → `turnId=mapper.state.turnId=result.turn?.id||mapper.state.turnId`; error → failure and return true.
  If `msg.method` with `msg.id!=null` (server request) → send reply `{[id]: msg.id, ...mapper.request(msg.method,msg.params)}`; return false.
  If notification → events=mapper.notification(method,params); for each onEvent; if `params.threadId` differs from mapper.state.threadId (subagent) still forward? ignore subagent for now (filter to main thread once threadId set). Return `mapper.state.status!=='running'`.
- `finish()`: if mapper.state.status==='running' set failed and error 'Codex app-server 提前退出'.
- `interrupt()`: if threadId & turnId send `turn/interrupt` request (fire and forget).
- `result()`: parse `mapper.state.lastMessage` via `parseAgentFinalJson`; return `{summary: parsed?.summary || (!parsed?.interaction ? text : undefined), sessionId: mapper.state.threadId || startOpts?.resumeId, usage: mapper.state.usage, interaction: parsed?.interaction}`.
- `error()`: if `failure` return it; if `mapper.state.status==='failed'` return `new Error(mapper.state.error||'Codex failed')`; if not completed return `new Error('Codex app-server 提前退出')`; else null. Attach `sessionId` to errors in runner.

`codex-runner.ts` execute changes:
- unchanged setup (lease, prepareCodexHome, sandbox profile, isolation file, taskTmp/taskHome/cacheEnv, resumeId via localCodexSession, recovery note).
- `attempt(resume, markStarted)`:
  - `const prompt = ...; const client = new CodexAppServerClient({onEvent:ctx.onEvent,onSession:id=>{sessionId=id;if(sessionId!==lastSaved){lastSaved=sessionId;ctx.onSession?.(sessionId)}}});`
  - `const onAbort=()=>client.interrupt(); ctx.signal?.addEventListener('abort',onAbort);` remove in finally.
  - `await run('/usr/bin/sandbox-exec',['-f',isolationFile,'codex','app-server','--stdio'],{...ctx,timeout:agentTimeoutMs(),stall:agentStallMs(),onSpawn:pid=>lease.attach(pid),processGroup:true,onStdin:(write)=>{client.bind(write);client.start({prompt:prompt+(prompt.includes(interactionProtocol)?'':'\n'+interactionProtocol)+recoveryNote,cwd:ctx.cwd,model:task.model,resumeId:resume,images:Array.isArray(task.images)?task.images:[]})},onLine:line=>{const stop=client.line(line);if(stop)return true;return false}, // markStarted is called via the client's onActivity callback for any progress message,env:{...process.env,CODEX_HOME:codexHome,TMPDIR:taskTmp,TMP:taskTmp,TEMP:taskTmp,CFFIXED_USER_HOME:taskHome,XDG_CACHE_HOME:cacheEnv.XDG_CACHE_HOME,EARSHOT_HOME:cacheEnv.EARSHOT_HOME,XDG_CONFIG_HOME:path.join(taskHome,'.config'),...toolEnvironment()}})`
  - Note: do not pass `input` (onStdin path). `markStarted` is invoked from client via an `onActivity` callback or inside onLine after `line()` when events were produced / a pending resolved. Simplify: wrap `ctx.onEvent` / onSession? Provide client option `onActivity?:()=>void` called from `line()` for any message. Runner passes `()=>markStarted()`.
  - After run: `client.finish()`; `const err=client.error(); if(err){Object.assign(err,{sessionId:sessionId||client.result().sessionId});throw err}`; return `{workDir:ctx.cwd,...client.result()}`.
- `recoverCodexResume(resumeId, attempt, ctx.onLog, ctx.signal)` still wraps.
- Keep `codexSandboxProfile`, helpers, etc. in `codex-runner.ts` unchanged.
- `usage` mapping handled by mapper.

- [ ] **Step 4: Run tests**

Run: `node --test test/activity.test.mjs test/adapters.test.mjs test/codex-recovery.test.mjs test/session-resume.test.mjs`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add apps/server/src/agents/codex-app-server.ts apps/server/src/agents/codex-runner.ts test/activity.test.mjs
git commit -m "feat(codex): stream one Codex turn over app-server JSON-RPC"
```

---

### Task 8: Log write throttling

**Files:**
- Modify: `apps/server/src/workflow/job-runner.ts`
- Test: `test/activity.test.mjs` (append)

**Interfaces:**
- `runJob` keeps `onLog(text)` updating in-memory `log` synchronously and writing `job` at most every 400ms; clears timer and persists final state in the existing `finally` (already does `job.log=log; ctx.store.job(job)`).

- [ ] **Step 1: Write the failing test**

Append to `test/activity.test.mjs`:
```js
test('runJob 的日志写入节流：连续 onLog 不逐次写库，结束时写出最终日志',async()=>{
  const {readFile}=await import('node:fs/promises');
  const src=await readFile(new URL('../apps/server/src/workflow/job-runner.ts',import.meta.url),'utf8');
  assert.match(src,/let flushTimer|let persistTimer/);
  assert.match(src,/setTimeout\(/);
  assert.match(src,/clearTimeout\(/);
});
```
(Keep this structural test light; behavior is covered by `test/workflow.test.mjs` `onLog` assertions that check the job log after the job ends.)

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test test/activity.test.mjs`
Expected: FAIL

- [ ] **Step 3: Implement**

In `job-runner.ts`: keep `sanitizeLog`; replace `onLog`:
```ts
let persistTimer:ReturnType<typeof setTimeout>|undefined;
const persistLog=()=>{if(persistTimer){clearTimeout(persistTimer);persistTimer=undefined}job.log=log;job.resumeCheckpoint={stage:job.stage,updatedAt:new Date().toISOString(),logTail:log.slice(-4000)};ctx.store.job(job)};
const onLog=(text:string)=>{log=(log+sanitizeLog(text)).slice(-30000);if(!persistTimer){persistTimer=setTimeout(()=>{persistTimer=undefined;job.log=log;job.resumeCheckpoint={stage:job.stage,updatedAt:new Date().toISOString(),logTail:log.slice(-4000)};ctx.store.job(job)},400);persistTimer.unref?.()}};
```
In the `finally` block, before the existing `job.log=log;job.finishedAt=...;ctx.store.job(job)`, clear `persistTimer` if set (and set `persistTimer=undefined`).
- Existing `finally` also appends cleanup text to `log` — keep ordering.

- [ ] **Step 4: Run tests**

Run: `node --test test/workflow.test.mjs test/activity.test.mjs`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add apps/server/src/workflow/job-runner.ts test/activity.test.mjs
git commit -m "perf(jobs): throttle job log persistence for streaming output"
```

---

### Task 9: Project API: SSE revision and activity trim

**Files:**
- Modify: `apps/server/src/routes/projects.ts`
- Test: `test/activity.test.mjs` (append)

**Interfaces:**
- `signature()` jobs array `[job.id,job.status,(job.log||'').length,job.activityRev||0]`.
- `trimJobs(jobs)`: compute newest job (last element) and newest job with non-empty `activity`; for every other job remove `activity` and `activityRev` (keep `log` trimming as before); for the two kept jobs keep `activity`/`activityRev`.

- [ ] **Step 1: Write the failing test**

Append to `test/activity.test.mjs`:
```js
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test test/activity.test.mjs`
Expected: FAIL (`trimJobs` not exported, regex miss)

- [ ] **Step 3: Implement**

Export `trimJobs` from `routes/projects.ts` and apply the rule above; in `signature()` change the jobs map to include `job.activityRev||0`. (Search the file for `log||'').length` or `job.log||''` to locate the exact expression.)

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test test/activity.test.mjs`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add apps/server/src/routes/projects.ts test/activity.test.mjs
git commit -m "feat(api): push activity revisions over SSE and trim old job activity"
```

---

### Task 10: Frontend trace view

**Files:**
- Modify: `apps/web/src/components/AgentActivity.tsx` (rewrite; keep `parseAgentActivity` export for legacy fallback)
- Modify: `apps/web/src/components/ProjectProgress.tsx`
- Modify: `apps/web/src/pages/CreativeAnalysis.tsx:97`
- Modify: `apps/web/src/style.css` (`.agent-activity` block around lines 500–515)
- Test: `test/activity.test.mjs` (append a pure-helper-level check that the component imports shared reducer and has no `limit` prop), or reuse typecheck/build as the gate.

**Interfaces:**
- Consumes: `mergeActivity`, `traceBlocks`, `activityFace`, `activityGroupKind`, `activityTarget`, `toolFileChanges`, `activityGroupSummary`, `thoughtLine`, `formatElapsed` from `../../../packages/shared/src/activity` (web files import shared as `apps/web/src/pages/Assets.tsx` does: `'../../../../packages/shared/src/activity'` from `components/` is one level deeper — verify with the same relative depth used in `apps/web/src/api/client.ts`, which is `../../../../packages/shared/src/...` from `src/api`, so from `src/components` also `../../../../packages/shared/src/activity`).
- Produces: `export function AgentActivity({job}:{job:any})` (no `limit` prop).

- [ ] **Step 1: Rewrite `AgentActivity.tsx`**

- Keep `parseAgentActivity(log, limit=6)` and its `AgentActivityEntry` type unchanged for the legacy fallback.
- New inline SVG icon components (15px, `currentColor`, `aria-hidden`): thinking(brain-ish circle/dots), command(terminal `>_`), read(book/document), edit(pencil), search(magnifier), web(globe), plan(list), tool(wrench), error(alert triangle), chevron(down). Map from `face.kind` (`thinking`,`command`,`read`,`edit`,`search`,`web`,`plan`,`image`,`tool`,`error`).
- `AgentActivity({job})`:
  - If `job.activity?.length`: `const steps=mergeActivity(job.activity,{finished:job.status!=='running'}); const live=job.status==='running'&&!job.activity.some(e=>e.kind==='agentDone'); const blocks=traceBlocks(steps,{live});` render `<div className="agent-activity">` with existing header (`pulse-dot` when running, `AI 实时动态`, status pill) and `<div className="execution-scroll">` containing blocks:
    - text block → `<div className="reply-trace-text">{block.text}</div>` (pre-wrap).
    - activity block: if `live && block.active && block.steps.length===1 && steps[0].kind!=='thinking'` → render single `<Step>`; if `block.steps.length===1 && kind!=='thinking'` → single `<Step>`; else `<ActivityGroup block live={live}/>`.
  - `ActivityGroup`: active block → `.execution-group.is-running` directly listing `<Step>`s (no summary header); completed → `<details className="execution-group-fold">` summary with group icon (`activityGroupKind`) + `activityGroupSummary(steps,{active:false})` + `${failed.length} 步失败` if any + chevron; body lists steps; failed steps always shown below even when closed; default open = `active || expandAll` (no expandAll prop in progress view).
  - `Step`: row with icon, label (busy if running `startedAt && !finishedAt`; failed `执行失败`; else done label; command with duration ≥1s → `已在${formatElapsed}内运行`), target `activityTarget(step)`, chevron; `<details>` body: duration `耗时 ${formatElapsed(finishedAt-startedAt)}` when both numeric; thinking → `<pre className="execution-thought">{step.text||thought title}</pre>` wait — thinking uses `thoughtLine(text,!finishedAt)` in the summary row: summary shows `label` then `· ${thoughtLine}`, expanding shows full text in `<pre>`; tool → tool name (uppercase original), `<pre>` JSON.stringify(input,null,2) sliced 8000, `toolFileChanges(step)` list with basename + `+add` green `−del` red or `新增/修改/删除` badge when `add===undefined`; output `<pre className="execution-detail execution-output">{step.output}</pre>` when present.
  - Auto-follow: `.execution-scroll` has `max-height:300px; overflow:auto`; a `useRef` + `useLayoutEffect` scrolls to bottom while `live` unless user scrolled up more than 40px.
  - Legacy fallback (no `activity`): existing list rendering from `parseAgentActivity(job.log||'', 6)` (newest first).
- `ProjectProgress.tsx`: keep `currentJob` live display `<AgentActivity job={currentJob}/>`; when there is no active/failed job, find the last job with non-empty `activity` (jobs already trimmed by API to at most the newest + latest with activity), and render `<details className="progress-history"><summary>AI 执行过程 · {stageLabel}（{activitySteps} 步）</summary><AgentActivity job={historyJob}/></details>` where stage label uses existing `jobStageLabels`/phases fallback. Remove `limit={3}`.
- `CreativeAnalysis.tsx`: `<AgentActivity job={latestJob}/>` (drop `limit={6}`).
- `style.css`: replace `.agent-activity ul/li` legacy rules with new `.execution-*` rules keeping `.agent-activity`/`.agent-activity-head` and legacy `.activity-*` classes: `.execution-scroll{max-height:300px;overflow:auto;...}`, `.execution-step`, `.execution-step-title`, `.execution-step-target`, `.execution-item` details, `.execution-item-expanded`, `.execution-thought`, `.execution-detail`, `.execution-group-fold`, `.execution-group-title`, `.execution-group-failed-count`, `.execution-step.is-failed` red, `.execution-file-changes`, `.reply-trace-text{white-space:pre-wrap}`, `.progress-history` styling.

- [ ] **Step 2: Build and typecheck**

Run: `npm run typecheck && npm run build`
Expected: PASS

- [ ] **Step 3: Add a small structural test**

Append to `test/activity.test.mjs`:
```js
test('AgentActivity 使用共享 reducer，不再自己解析 CLI 日志展示实时过程',async()=>{
  const {readFile}=await import('node:fs/promises');
  const src=await readFile(new URL('../apps/web/src/components/AgentActivity.tsx',import.meta.url),'utf8');
  assert.match(src,/mergeActivity/);
  assert.match(src,/traceBlocks/);
  assert.match(src,/packages\/shared\/src\/activity/);
  assert.doesNotMatch(src,/limit=4|limit=3/);
  assert.match(src,/parseAgentActivity/);
});
```

- [ ] **Step 4: Run test**

Run: `node --test test/activity.test.mjs`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/components/AgentActivity.tsx apps/web/src/components/ProjectProgress.tsx apps/web/src/pages/CreativeAnalysis.tsx apps/web/src/style.css test/activity.test.mjs
git commit -m "feat(web): render AI execution trace with folding, thinking titles and history"
```

---

### Task 11: Full verification

**Files:** none.

- [ ] **Step 1: Run the full suite and builds**

Run: `npm test && npm run build && npm run typecheck`
Expected: all PASS.

- [ ] **Step 2: Fix and re-run anything that fails**

If a pre-existing test fails because of the new `activity` field on jobs or changed Claude args, fix the code or assertion to reflect the new contract (not by weakening behavior assertions).

- [ ] **Step 3: Commit any fixes**

```bash
git add -A
git commit -m "test: verify activity trace across suite"
```
