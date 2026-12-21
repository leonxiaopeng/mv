# AI 执行过程可视化（Activity Trace）· 设计

日期：2026-12-21

## 背景与意图

项目页的「AI 实时动态」目前由 `apps/web/src/components/AgentActivity.tsx` 直接对 `job.log` 做正则猜测，最多展示 3～6 行摘要。`job.log` 是原始 CLI 输出（Claude `stream-json`、Codex `exec --json`）与平台日志的混合文本，会被截断到 3 万字，接口再截到 5000 字。创作者看不到模型在思考什么、调用了哪些工具、改了哪些文件，也看不到一份任务结束后的完整过程记录。

目标：给最终使用工作台的**创作者**一个类似 Codex / Claude Code 界面的执行过程视图：思考（一行标题 + 可展开原文）、工具调用（读文件、运行命令、编辑文件、搜索等）、命令输出、失败步骤、耗时；按轮次折叠，运行中实时更新，任务结束后仍可回看。

参考实现：Tencent LoopForge（MIT）的工作台。它证实了「服务端把不同 CLI 事件归一化成同构事件流 + 前端 reducer 渲染」的架构；本设计借鉴其事件模型与交互（轮次折叠、思考标题化、存储裁剪、懒加载细节），用本项目的 TypeScript 重写，不引入其依赖或组件。

## 目标

1. Claude 与 Codex 的 CLI 输出在服务端适配器内被归一化成统一事件，前端不再解析原始日志。
2. 创作者视图：默认折叠的轮次、一行一条动作、思考显示一行标题、编辑显示文件名与 +/− 行数；点开可看原始工具名、参数与输出。
3. 事件随任务持久化（有上限与裁剪），任务结束后可在项目页回看。
4. 保持 `AGENTS.md` 约束：不依赖具体 Agent/模型/Skill，统一协议；事件数据只落 `job` 记录（数据库由平台写入，不是 AI 写）。
5. 一次性完成两个 CLI 的实时流：Claude 增加 `--include-partial-messages`；Codex 改用 `codex app-server`（stdio JSON-RPC）做流式思考/回复/命令输出，不再使用 `codex exec --json`。不保留半成品路径。

## 非目标

- 不实现子 Agent 嵌套过程（事件模型保留扩展空间，本阶段不展示 `parent`）。
- 不改动任务流程、审批闸门、状态机、提示词或 Skill。
- 不展示 tool_result 的完整内容给创作者之外的角色、不提供技术调试视图（双标签页暂不做）。
- 不引入第三方 UI 库、图标库或 Tailwind；图标用少量内联 SVG。
- 不改变既有日志 `job.log` 的收集方式（仍用于排障与恢复），只是不再作为 UI 数据源（旧任务无事件时保留旧解析作为只读回退）。

## 约束

- 共享纯函数模块放 `packages/shared/src/activity.ts`（事件类型、CLI 事件解析、reducer、展示动词、分组摘要），服务端与前端都可导入（`apps/web/src/api/client.ts` 已有从 `packages/shared/src` 导入的先例，构建脚本 esbuild 打包 web）。
- 前端只有 React + 手写 CSS（`apps/web/src/style.css`），没有 Markdown 渲染器；文本按纯文本展示。
- `ExecutionContext`（`packages/shared/src/types.ts`）增加可选 `onEvent?: (event: RawActivityEvent) => void`，两个适配器在解析 `onLine` 时调用；调用点传 sink，不修改 `run()` 的通用行为。
- 测试用 `node --test test/*.test.mjs`，可直接导入 `.ts`；改动后运行 `npm test`、`npm run build`、`npm run typecheck`。

## 方案对比

- **A. 前端解析 `job.log`**（不推荐）：日志被截断、接口截 5000 字，长任务早期步骤丢失；Codex 写文件/思考字段只能猜。
- **B. 服务端归一化 + 共享 reducer + 前端渲染**（选用）：LoopForge 验证过的架构；两个 CLI 适配器只映射事件，前端只消费同构 `ActivityEvent`；将来接 `app-server` 或其它 CLI 只需改适配器事件映射。
- **C. 引入 LoopForge 或其组件**：技术栈不同（Go 后端 + Tailwind 风格 CSS），许可证与维护耦合风险高；只借鉴设计。

## 设计

### 1. 事件模型（`packages/shared/src/activity.ts`）

归一化事件（持久化在 `job.activity: ActivityEvent[]`，按数组顺序为 `seq`）：

```ts
export type ActivityEvent =
  | {kind:'status'; at:number; text:string}
  | {kind:'error'; at:number; text:string}
  | {kind:'thinkingStart'; at:number}
  | {kind:'thinking'; at:number; text:string; full?:boolean}
  | {kind:'text'; at:number; text:string; full?:boolean}
  | {kind:'tool'; at:number; id:string; tool:string; input?:unknown; detail?:string}
  | {kind:'toolOutput'; at:number; id:string; text:string}
  | {kind:'toolDone'; at:number; id:string; failed?:boolean; output?:string}
  | {kind:'agentDone'; at:number};
```

`at` 为毫秒时间戳（由 sink 填入）。`full:true` 表示完整块（CLI 一次性给出），无 `full` 表示流式增量。持久化的事件数组中，连续的流式增量由 sink **合并到同一个事件**（见第 3 节），因此数组长度不随 token 数线性增长。`toolOutput` 是工具执行过程中的输出增量（Codex `item/commandExecution/outputDelta`），sink 把同一 `id` 的连续 `toolOutput` 合并进一个事件的 `text`，前端 reducer 追加到对应 tool 步骤的 `output`。`agentDone` 由 sink 的 `finish()` 在 `agent.execute` 结束（成功或失败）时追加，标记「模型执行结束」；此后任务可能仍在渲染/收集产物，前端据此把轮次视为完成、不再显示「正在…」。

### 2. CLI 事件映射

`claudeActivityEvents(event: any): ActivityEventInput[]`

- `type==='system' && subtype==='init'` → `status`「已连接模型，开始思考…」。
- `type==='stream_event'`（需启用 `--include-partial-messages`）：
  - `content_block_start`：`thinking` → `thinkingStart`；其余忽略。
  - `content_block_delta`：`thinking_delta` → `thinking`（增量）；`text_delta` → `text`（增量）；`input_json_delta` 忽略（工具参数以完整块为准）。
- `type==='assistant'`：遍历 `message.content`：
  - `thinking` → `thinking`（`full:true`）；
  - `text` → `text`（`full:true`）；
  - `tool_use` → `tool`（`id`、`name`、`input`）。
- `type==='user'`：`tool_result` → `toolDone`（`id=tool_use_id`、`failed=is_error`；`output` 截断到 2000 字）。不转发结果内容以外的参数。
- `type==='result'`：`is_error` 或 `subtype!=='success'` → `error`（文本取 `result.result || api_error_status || subtype`）。
- `type==='system' && subtype==='api_retry'` → `status`「模型连接失败，正在重试（第 N 次）…」（N 取 `attempt`，缺省省略）；其它 `system` 子类型忽略。

适配器改动：`claude-runner.ts` 的参数增加 `--include-partial-messages`；`onLine` 内解析 JSON 后把 `claudeActivityEvents(event)` 逐个交给 `ctx.onEvent`。`assertClaudeResult` 只取 `result` 事件，不受新增 `stream_event` 影响。

`codexActivityEvents` 不再需要：Codex 走 `app-server`（见 2b），JSON-RPC 通知到 `ActivityEvent` 的映射在 `codex-app-server.ts` 内完成并同样归一化到此事件模型。

### 2b. Codex `app-server` 适配器（`apps/server/src/agents/codex-app-server.ts`）

改用 `codex app-server --stdio`（本机 0.175.0 实测握手成功），stdio JSON-RPC：

- 启动：`/usr/bin/sandbox-exec -f <isolationFile> codex app-server --stdio`，沿用现有 `prepareCodexHome`（隔离的 `CODEX_HOME`、`auth.json` 拷贝、MCP/plugins 清洗）、`CODEX_HOME` 环境变量、`taskTmp`/`taskHome`、`codexWorkspaceHome`、租约 `acquireCodexLease`、`codexSandboxProfile`。外层 sandbox 仍是唯一写入边界；内层 Codex sandbox/approval 关闭（`thread/start` 传 `approvalPolicy:'never'`、`sandbox:'danger-full-access'`、`config:{bypass_hook_trust:true}`），等价于原 `exec` 的 `--dangerously-bypass-approvals-and-sandbox`。
- 流程：写 `{"id":1,"method":"initialize","params":{"clientInfo":{"name":"ai-video-studio","title":"AI Video Studio","version":"1"}}}` → 等响应 → 写 `{"method":"initialized","params":{}}` → `thread/start`（参数含 `cwd`、`model`）或 `thread/resume`（`threadId`）→ 取 `result.thread.id` 作为 `sessionId` 并回调 `ctx.onSession` → `turn/start`（`threadId`、`input:[{type:'text',text:prompt,text_elements:[]}, ...images: {type:'localImage',path}]`）→ 等待 `turn/completed`。
- 输出消息：`item/agentMessage/delta` 累加；`item/completed`（type `agentMessage`）提供完整文本，作为最终回复写入解析（`parseAgentFinalJson`），同时作为兜底（若该 item 未收到任何 delta 则发 `text{full:true}`）。
- 思考：`item/reasoning/summaryTextDelta` 与 `item/reasoning/textDelta` → `thinking` 增量；`item/completed` 的 `reasoning` 若该 item 无 delta 到达 → `thinking`（`full:true`，文本取 `summary.join('\n\n')`，空则 `content.join('\n\n')`，这是 DeepSeek 等无 summary 模型的兜底）。
- 工具：`item/started` 时发 `tool`，`item/completed` 时补发 `tool`（同一 id 合并）+ `toolDone`：
  - `commandExecution` → tool `Bash`，input `{command}`；完成时 `failed = exitCode!=null && exitCode!==0 || status==='failed'`，`output` 取 `aggregatedOutput`；`item/commandExecution/outputDelta` → `toolOutput{id:itemId, text:delta}`。
  - `fileChange` → tool `apply_patch`，input `{changes:[{path,kind}]}`；`item/fileChange/patchUpdated` → 以同一 id 重发 `tool` 更新 `changes`；完成时 `failed = status==='failed'|'declined'`。实测 `changes` 无 diff 文本。
  - `mcpToolCall` → tool `mcp__{server}__{tool}`，input `arguments`；完成时 `failed = Boolean(error) || status==='failed'`，`output = JSON.stringify(result)` 截断。
  - `webSearch` → tool `WebSearch`，input `{query}`。
  - `imageGeneration` → tool `image_generate`；`imageView` → tool `view_image`，input `{path}`；`plan` → tool `update_plan`；`dynamicToolCall` → tool `{tool}`，input `arguments`；`collabAgentToolCall` → tool `Agent`。
  - `userMessage`/`hookPrompt`/`contextCompaction`/`sleep`/`enteredReviewMode`/`exitedReviewMode`/`functionCallOutput`/`subAgentActivity` 忽略。
- 错误与重试：`error` 通知 `willRetry=true` → `status`「模型连接失败，正在重试…」；`willRetry=false` → 记住 `turnError`；`turn/completed` 的 `turn.status!=='completed'` → `error`（取 `turn.error.message` 或 `turnError` 或 `Codex turn <status>`）并让本次执行失败（抛错，保留 sessionId）。JSON-RPC `error` 响应 → 对应请求失败；`thread/resume` 失败若文本匹配 `isCodexWriterConflict`，仍走现有 `recoverCodexResume` 自动改用 `thread/start` 重试一次。
- 用量：`thread/tokenUsage/updated` 的 `tokenUsage.last` → `usage`（映射为 `{input_tokens: inputTokens, output_tokens: outputTokens, cached_input_tokens: cachedInputTokens, reasoning_output_tokens: reasoningOutputTokens, total_tokens: totalTokens}`）。
- 取消：`AbortSignal` 触发时先写 `turn/interrupt{threadId,turnId}`（若已知），随后由 `run()` 的进程组 SIGTERM 终止；进程退出即结束。
- 服务端请求（带 `id` 的 JSON-RPC，如 `item/commandExecution/requestApproval`、`item/fileChange/requestApproval`、`item/permissions/requestApproval`）：正常不会出现（approvalPolicy never），若出现则对审批类回复 `{"decision":"accept"}`，其余回复 JSON-RPC error `-32601`，并继续。
- `process.ts` 的 `run()` 增加可选 `onStdin?: (write:(chunk:string)=>void, end:()=>void)=>void`（spawn 后调用），使适配器能在 `onLine` 回调里读写 JSON-RPC；超时/中止/stall/进程组清理沿用 `run()` 既有逻辑；收到 `turn/completed` 后 `onLine` 返回 `true` 结束进程。
- 最终回复保存在内存（最后 `agentMessage`），不依赖 `-o` 文件。

### 2c. 日志写入节流

`apps/server/src/workflow/job-runner.ts` 的 `onLog` 改为更新内存 `log` 并节流写库（约 400ms 一次，`finally` 时 flush），避免逐 token 的 stdout 分块导致同步 SQLite 写入卡住事件循环；`job.resumeCheckpoint.logTail` 与 `job.log` 在 flush 时更新。

### 3. 服务端 sink 与持久化

新文件 `apps/server/src/agents/activity-store.ts`：

- `createActivitySink(job, persist, {intervalMs=500}={})`：**每次 `agent.execute` 调用时新建**，构造时清空 `job.activity=[]`、`job.activityRev=0`（服务器重启后同一 job 会重新执行，因此不能沿用旧过程）。返回 `{onEvent, finish, flush}`：
  - `onEvent(event)`：填 `at` → **合并连续增量**：若 `event` 为无 `full` 的 `thinking`/`text`，且 `job.activity` 最后一条是同类无 `full` 事件，则把 `text` 追加到该条（`text` 上限 8000 字符，超出就截断并停止追加）；否则新 push。`thinkingStart`/`tool`/`full:true`/`toolDone`/`error`/`status`/`agentDone` 直接 push 并打断增量合并。→ 截断（`input` 序列化后最长 4000 字符、`output` 最长 2000 字符，超出加省略标记）→ 调 `compactActivity`（见下）→ `job.activityRev=(job.activityRev||0)+1` → 节流持久化。
  - **节流持久化**：`onEvent` 不立即写库，最多每 `intervalMs` 调一次 `persist()`（各调用点传 `() => ctx.store.job(job)`）；`flush()` 立即写库并清定时器；`finish()` 追加 `agentDone` 后 `flush()`。所有调用点在 `try/finally` 里 `finish()`。
  - 实时性不依赖写库频率：`persist` 只是把内存里的 `job` 写进 SQLite，SSE 每次 refresh 走 `store.jobs()` 读库，所以 500ms 足够平滑。
- `compactActivity(events, {recentTools=20, maxEvents=300})`（纯函数，便于测试）：
  - 从尾部数最近 `recentTools` 个 `tool` 事件；更早的 `tool` 去掉 `input`、`output`、`detail`，其配对的 `toolDone` 只留 `failed`；更早的 `thinking`/`text` 超过 200 字截断并标 `truncated:true`；保留 `thinkingStart`/`agentDone` 边界。
  - 若事件数仍超 `maxEvents`，从最旧丢弃至 `maxEvents-1`，并在头部插入 `status`「部分执行记录超过保存上限，已省略。」（若头部已是该提示则不重复插入）。
- 调用点（5 处 `agent.execute`）：`creative-stage.ts`、`stage-handlers.ts`（conversation）、`review-repair.ts`、`material/agent.ts`、`workbench-apply.ts`，各自创建 sink 并把 `onEvent: sink.onEvent` 加入 `agent.execute` 的 context，`finally` 调 `sink.finish()`。

### 4. 共享 reducer 与展示辅助（`packages/shared/src/activity.ts`）

- `mergeActivity(events, {finished=false}): ActivityStep[]`
  - 维护步骤数组：`thinking`、`text`、`tool`、`error`（`status` 不进入可见步骤）。
  - `thinkingStart`：结束前一个未结束的非 tool 步骤，开新 thinking 步骤。
  - `thinking`/`text` 增量：追加到同类未结束步骤；`full:true` 时：若已有同类未结束步骤且已有文本以完整文本为前缀（流式后补全）→ 以完整文本替换；若该步骤文本已包含完整文本 → 跳过；否则新建步骤（或替换空步骤）。进入非 tool 步骤前结束前一个 thinking（`finishedAt=at`）。
  - `tool`：结束未结束的非 tool 步骤；按 `id` 查找已有 tool 步骤（存在则补 `input`/`detail`/`tool`），否则新建（`startedAt=at`）。
  - `toolOutput`：按 `id` 找 tool 步骤，把 `text` 追加到现有 `output`（截断到 2000 字符），若没有 tool 步骤则忽略（`toolDone` 会带最终 output）。
  - `toolDone`：按 `id` 找 tool 步骤，设 `finishedAt=at`、`failed`、`output`（若已有流式输出且最终 output 非空则用最终 output）；找不到且 `failed` 时新增一行失败 tool。
  - `error`：结束前一 thinking，新增 error 步骤。
  - `agentDone`：结束所有未结束步骤，并结束尾部 thinking/text；之后 `finished` 视为 true。
  - `finished=true` 时把尾部未结束步骤的 `finishedAt` 标为最后一个事件 `at`（或 `'done'`）。
- `traceBlocks(steps, {live})`：把步骤组织为块：`text` 步骤单独成文本块；连续的 `thinking`/`tool`/`error` 步骤组成一个「轮次」块；轮次内：运行中（live 且是最后一块）展开显示全部步骤，已完成折叠成一行摘要 `activityGroupSummary`。失败步骤即使在折叠时也保持在折叠下方可见。
- `activityFace(step)`：工具名 → `{kind, busy, done}`（中文）：
  - `Bash/Shell/Command/terminal/exec*` → command「正在运行 / 已运行」
  - `read|Read|view` → read「正在读取 / 已读取」
  - `write|edit|patch|apply_patch|file_change|NotebookEdit` → edit「正在编辑 / 已编辑」
  - `search|grep|glob|Grep|Glob` → search「正在搜索 / 已搜索」
  - `web.*|WebSearch|WebFetch` → web「正在浏览 / 已浏览」
  - `todo|update_plan|plan` → plan「正在更新计划 / 已更新计划」
  - `thinking` →「正在思考 / 已思考」；`error` →「执行出错」；其余 → tool「正在调用工具 / 已调用工具」。
  - mcp 工具去前缀展示：`mcp__server__tool` → tool，目标显示 `server/tool`。
- `activityTarget(step)`：tool 的展示目标：从 `input` 里按顺序取 `file_path|filePath|path|command|cmd|query|pattern|url|todos`；`apply_patch` 取 `input.changes[0].path`（多个文件时显示「N 个文件」）；文件类（read/edit）只取 basename；命令取第一行；其他取首行截 120 字。
- `toolFileChanges(step)`：从 `input` 推导文件改动 `[{path, kind, add?, del?}]`：
  - `Edit`/`MultiEdit`：`file_path` + 行数差（`new_string` 行数 / `old_string` 行数），`kind:'update'`；
  - `Write`：`file_path` + `content` 行数（`add`），`del=0`，`kind:'add'`；
  - `apply_patch`：`input.changes` 数组 `{path, kind?, diff?}`（Codex 只有 `path`/`kind:add|update|delete`，没有 `diff`；若有 `diff` 字符串则按 `+`/`-` 行（排除 `+++`/`---`）补行数）；
  - 无法解析返回 `[]`。
- `activityGroupSummary(steps, {active})`：去重后的动作名词按出现顺序拼接，如「已运行命令、读取文件」，超 3 项加「等」；只有 thinking 时返回「已思考/正在思考」。
- `thoughtLine(text, streaming)`：优先最后一个 `**小标题**`，否则去 markdown 符号后的行：运行中取最后一行，完成取第一行。
- `formatElapsed(ms)`：`4s`、`1m 20s`。

### 5. 前端组件（`apps/web/src/components/AgentActivity.tsx` 重写）

- Props：`{job}`（去掉 `limit`，更新 `ProjectProgress.tsx` 与 `CreativeAnalysis.tsx` 调用）。
- 数据：`job.activity` 有值 → `mergeActivity(job.activity, {finished: job.status!=='running'})` → `traceBlocks`；`agentDone` 事件本身即结束所有未完成步骤（等同 `finished`），所以渲染/收集产物期间最后一步显示为已完成而不是「正在…」。无 `activity`（旧任务）→ 保留原 `parseAgentActivity(job.log)` 的摘要回退（移至组件内部或 `AgentActivityLegacy` 函数），不显示展开细节。
- 编辑类步骤的文件改动行：`file-scene.tsx +48 −12`（有行数时）或 `file-scene.tsx` + 「新增/修改/删除」徽标（Codex 无 diff 时）。
- 结构（沿用 `.agent-activity` 容器与头部「AI 实时动态」+ 状态 pill）：
  - 可滚动内容区（`max-height: 300px`，底部渐隐；运行时若用户未向上滚动则自动跟随最新步骤）。
  - 文本块：纯文本段落（`white-space: pre-wrap`）。
  - 轮次块：`<details>`；折叠标题为图标 + 摘要 + 失败计数（如有）+ 箭头；活动轮次无标题直接列出步骤。
  - 步骤行：图标 + 动作标签 + 目标 + 状态；`<details>` 展开显示耗时（`耗时 4s`）、原始工具名、完整参数（JSON `pre`）、输出（`pre`，限高滚动）；编辑类步骤在展开里额外列出文件改动 `scene-01.tsx +48`、`-12` 着色。失败步骤红色 + 感叹图标。
  - 思考行：折叠显示 `已思考 · 标题`/`正在思考 · 标题`；展开显示思考原文。
  - 单工具调用的轮次直接显示该步骤，不额外包一层（同 LoopForge）。
  - 错误步骤红色显示文本。
- 图标：组件内联 SVG 小组件（`people` 不需要；用 `brain/terminal/book/pencil/search/globe/check/wrench/alert/chevron`），不引入依赖。
- 样式：改写 `apps/web/src/style.css` 中 `.agent-activity` 区块，沿用现有深色配色变量（`--line-soft`、`#aebcd3` 等），新增 `.execution-*` 系列类名。

### 6. 结束后的回看

`ProjectProgress.tsx`：当前活动/失败任务仍显示实时 `AgentActivity`；当没有活动/失败任务时，若最近一个有 `activity` 的任务存在，在进度卡底部显示一个折叠的 `<details className="progress-history">`「AI 执行过程 · {任务阶段名}（N 步）」，展开后渲染同一个 `AgentActivity`（`live=false`，各轮次默认折叠）。

### 7. 实时更新

`apps/server/src/routes/projects.ts` SSE `signature()` 的 jobs 数组从 `[id,status,log.length]` 改为 `[id,status,log.length,job.activityRev||0]`。不能用 `activity.length`：事件数达到 `maxEvents` 后长度不再变化，增量合并也不增加长度；`activityRev` 是每个被接收事件递增的单调计数（sink 维护并随 job 持久化），保证任何内容变化都能触发前端刷新（现有前端 `EventSource` 收到消息即 `refresh()` 拉取项目）。

**接口返回裁剪**：`trimJobs`（`routes/projects.ts`）对每个 job 去掉 `activity`，只保留两类 job 的完整 `activity`：最新的 job，以及最新一个带 `activity` 的 job（通常是刚结束的那个，用于「结束后回看」）。旧任务的 `activity` 不返回，控制列表/轮询负载在 ≤2 个 job × 300 事件以内。无额外懒加载接口。

### 8. 测试

新增 `test/activity.test.mjs`：

- `claudeActivityEvents`：thinking/text/tool_use/tool_result 完整事件映射；`stream_event` 增量与随后完整块去重（reducer 层面）；`input_json_delta` 被忽略。
- `codex-app-server.ts`（实测/协议）：`initialize`/`thread/start`/`turn/start` 流程与 `item/started`、`item/completed`、`agentMessage/delta`、`reasoning/summaryTextDelta`、`commandExecution/outputDelta`、`turn/completed` 的状态机（用假 stdio 或可注入的 `run` 测通知转换，不发真实模型请求）；`recoverCodexResume` 对 `isCodexWriterConflict` 的行为保留。
- 注意：本机实测 Claude 当前 DeepSeek 模型只输出 text 块，没有 thinking 块；映射仍按 Anthropic 协议支持 `thinking`/`thinking_delta`，并加一条用模拟 `thinking_delta` 的测试。
- `mergeActivity`：tool 开始与完成按 id 合并、不重复；流式文本后完整块替换；thinking 在工具前关闭；`finished` 关闭尾部步骤；孤立失败 toolDone 生成失败行。
- `compactActivity`：只裁剪最近 20 个工具之外的 input/output；超最大条数插入省略提示；保持顺序；不重复插入省略提示。
- sink（`activity-store.ts`）：连续增量合并为一条（不随 token 数增长）；`thinkingStart`/`tool` 打断合并；节流 `persist` 在 `finish()` 时 flush；`finish()` 追加 `agentDone`；新 sink 清空旧 `activity` 与 `activityRev`；`activityRev` 递增。
- Claude 失败 `result`/`api_retry` 映射为 `error`/`status`；`trimJobs` 只保留最新与最新带 activity 的 job 的 `activity`。
- `traceBlocks`/`activityGroupSummary`/`activityTarget`/`toolFileChanges`/`thoughtLine`：分组、中文动词、basename、命令首行、diff 行数统计；`toolOutput` 追加输出并截断。
- 现有测试不能被破坏（尤其 `test/adapters.test.mjs` 对 Claude 参数的断言，如有需同步）。

## 待实现方决定

- 图标 SVG 具体路径与样式细节。
- 轮次折叠的默认展开状态（活动轮次展开、已完成折叠）。
- `input`/`output` 截断后的 UI 占位文案。
