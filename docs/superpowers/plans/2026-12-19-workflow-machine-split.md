# Workflow 控制器拆分实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把 `apps/server/src/workflow/machine.ts`（2186 行）按职责拆成 `apps/server/src/workflow/` 下的独立模块，`Workflow` 保留为门面，外部行为零变化。

**Architecture:** 每个模块导出纯函数或接收 `ctx: Workflow` 的异步函数；`Workflow` 类上的公开方法保留原名和签名，改为一行委托。`tick()` 委托给 `runJob(ctx)`，按 stage 分派到 handler。各模块不 import `machine.ts`（避免循环），只依赖 `ctx` 的字段与方法。

**Tech Stack:** Node 22 直接运行 TypeScript（`.ts` 扩展名 import）、node:test、tsc `--noEmit` 类型检查、esbuild/vite 仅用于 web 构建。

**Spec:** `docs/superpowers/specs/2026-12-19-workflow-machine-split-design.md`

## Global Constraints

- 所有公开方法名与参数签名保持不变；路由 (`apps/server/src/routes/*.ts`) 与测试 (`test/*.test.mjs`) 不修改。
- 不改变任何提示词、日志、错误消息的文案或字符（可逐字对比）。
- 不改变业务逻辑、状态更新顺序、文件写入顺序。
- 每一步都必须通过 `npm test`（基线 221/221）与 `npm run typecheck`；最终通过 `npm run build`。
- 不引入新依赖；不修改 `tsconfig.json`；不修改 `apps/server/src/database/store.ts`。
- 新模块只接收 `ctx: Workflow`（或更窄的接口）作为第一个参数，不 import `machine.ts`。
- 行为不变；不顺手修既有 bug。
- 拆分过程中保持 git 工作区干净提交，每个 Task 一次 commit。

## Review Focus

以下为拆分中最容易出错的边界：每一条都在对应 Task 的验证步骤中用检查命令或测试钉住。

1. `machine.ts` 与子模块之间出现循环 import（子模块误 import `machine.ts`）。
2. `this` 上下文丢失：模块函数内出现 `this` 而非 `ctx`。
3. `tick()` 中 `onLog` 闭包捕获的 `job` 与 `log` 变量在拆出后未正确闭包，日志截断/写回行为变化。
4. 提示词常量在搬运中出现空白字符、模板插值或换行的细微变化。
5. `Workflow` 上被路由/测试调用的方法（`refreshAssetManifestFile`、`reviewPipeline`、`syncWorkSpace` 等）遗漏未委托。

---

### Task 1: 抽取纯函数与提示词常量 (`agent-view.ts`, `prompts.ts`)

**Files:**
- Create: `apps/server/src/workflow/agent-view.ts`
- Create: `apps/server/src/workflow/prompts.ts`
- Modify: `apps/server/src/workflow/machine.ts:44-155`（删除被移动的常量/函数，改为 import）

**Interfaces:**
- Produces (from `agent-view.ts`):
  - `compactAgentText(value:any,max:number):string`
  - `compactAgentAsset(asset:any,keyframes:string[]):any`
  - `compactAgentManifest(manifest:any):any`
  - `compactMessages(messages:any[],limit?:number,maxChars?:number):any[]`
  - `interactionAnswerLabels(item:any,answer:any):string[]`
  - `normalizeInteractionQuestions(input:any):any[]`
  - `isInteractionAnswered(item:any,answer:any):boolean`
  - `findParagraphIndex(script:any,target:any):number`
  - `scopeScriptParagraph(previous:any,incoming:any,target:any):any`
  - `presetNeedsMotion(presetId:string):boolean`
  - `customReport(skill:any):any`
  - `_stylePromptMeta(style:any,context:{rules?:boolean;poster?:boolean}|null):any`
  - `reviewAgentLabels`, `reviewAgentLabel(agentId:string):string`
  - 路径常量：`qaHelperPath`，以及 `assetFinderPath`、`pageCapturePath`、`sfxSourcePath(skillRoot:string)`
- Produces (from `prompts.ts`):
  - `outputDiscipline:string`、`workspaceGovernance:string`
  - `creativeStages` 保留在 `machine.ts` 或从 `prompts.ts` 导出（二选一，推荐留在 `machine.ts` 顶层 const；实际无跨模块需求则留原位即可）

- [ ] **Step 1: 新建 `agent-view.ts` 搬入纯函数**
  把 `machine.ts:45-134` 的纯函数与 `reviewAgentLabels`/`reviewAgentLabel`、`compactAgentText`、`compactAgentAsset`、`compactAgentManifest`、`compactMessages`、`qaHelperPath`、`assetFinderPath`、`pageCapturePath`、`sfxSourcePath`、`interactionAnswerLabels`、`normalizeInteractionQuestions`、`isInteractionAnswered`、`findParagraphIndex`、`scopeScriptParagraph`、`presetNeedsMotion`、`customReport` 原样剪切到 `agent-view.ts`，加 `export`。保留其 import：`assert` (contracts)、`path`、`fileURLToPath`、`assertPreset` (presets)。
- [ ] **Step 2: 新建 `prompts.ts` 搬入 `outputDiscipline` / `workspaceGovernance`**
  把 `machine.ts:135-151` 两个模板字符串原样剪切并 `export`。注意不要改动任何字符（包括换行、全角标点）。`_stylePromptMeta` 保留在 `prompts.ts` 或 `agent-view.ts`，统一放 `prompts.ts`。
- [ ] **Step 3: `machine.ts` 顶部改为 import**
  从 `./agent-view.ts`、`./prompts.ts` 导入所有用到的符号，删除原定义。未在 `machine.ts` 内直接使用但需要给其它模块用的按需导入。
- [ ] **Step 4: 验证**
  - 运行 `npm run typecheck`，预期无错误。
  - 运行 `npm test`，预期 `# pass 221` / `# fail 0`。
  - 检查无循环：`rg "from '.*machine" apps/server/src/workflow/agent-view.ts apps/server/src/workflow/prompts.ts` 无输出。
  - 文案比对：`git diff` 中移动的字符串行应与原文件一致（可用脚本比较）。
- [ ] **Step 5: Commit**
  ```bash
  git add apps/server/src/workflow/agent-view.ts apps/server/src/workflow/prompts.ts apps/server/src/workflow/machine.ts
  git commit -m "refactor(workflow): extract pure agent-view helpers and prompt constants"
  ```

---

### Task 2: 抽取任务调度骨架 (`job-runner.ts`) 与非 creative stage handlers

**Files:**
- Create: `apps/server/src/workflow/job-runner.ts`
- Create: `apps/server/src/workflow/stage-handlers.ts`
- Modify: `apps/server/src/workflow/machine.ts`（`tick()` 改为一行委托）
- 依赖：Task 1（`agent-view.ts`）

**Interfaces:**
- Consumes: `Workflow` 字段 `store, root, uploadsRoot, agents, skills, editors, renderer, artifacts, prepareWorkspace, defaults, providers, library, abort, current, busy, liveWorkbenches`；方法 `projectDirFor, syncWorkspace, fingerprint, openCheckpoint, initReview, reviewCodeFiles, editorFor, ingestStageScript, writeAgentManifest, refreshAssetManifest, refreshAssetManifestFile, requireCheckpoint, enqueue, watchLiveWorkbench, pauseForInteraction, normalizeAgentInteraction, storyboardFilePath, readPlanFile`。
- Produces:
  - `job-runner.ts`: `export async function runJob(ctx:any): Promise<void>`（等价于原 `tick()` 整体）
  - `job-runner.ts`: `export async function runJsonStage(ctx:any, job:any, project:any, projectDir:string, cwd:string, metaDir:string, onLog:(text:string)=>void): Promise<boolean>`（返回 true 表示该 stage 已处理并提前 return）
  - 或者把各 stage handler 独立导出：`runAnalysisStage`、`runPreviewRefreshStage`、`runWorkbenchPreviewStage`、`runEditorPreviewStage`、`runExportStage`、`runConversationStage`。由实现者按实际耦合决定，保持 handler 各自 ≤ 120 行且共享参数显式传入。
- [ ] **Step 1: 移动 `tick()` 主体到 `job-runner.ts` 的 `runJob(ctx)`**
  把 `machine.ts` 1460–2064 行 `tick()` 的 body 整体搬到 `runJob(ctx)`；所有 `this.` 替换为 `ctx.`（注意 `this.store`, `this.abort` 等）。保留 `onLog` 闭包捕获 `log` 和 `job` 的原始写法。把 `machine.ts` 的 `async tick(){ return runJob(this) }` 作为委托。
- [ ] **Step 2: 抽出非 creative stage 分支到 `stage-handlers.ts`**
  将 `review-repair`、`preview-refresh`、`workbench-preview`、`analysis`、`editor-apply`、`editor-preview`、`export`、`conversation` 各分支封装为函数并从 `runJob` 调用。每处必须保留原有 `return` 语义与控制顺序；`review-repair` 调用 `ctx.runReviewRepair(project,job,onLog,projectDir)`，`editor-apply` 调用 `ctx.runWorkbenchApply(project,job,projectDir,onLog)`（此两方法仍留在 `Workflow` 上直到 Task 4）。
- [ ] **Step 3: 保留失败归档与 finally 清理在 `runJob` 内**
  `catch`/`finally` 块保持在 `runJob` 内不变，包括 `cleanupJobTempDirs`、`auditWorkspace`、释放 `ctx.busy`、末端排队消息 `conversation` 入队。
- [ ] **Step 4: 验证**
  - `npm run typecheck` 无错误。
  - `npm test` 221/221。
  - `rg -n "this\." apps/server/src/workflow/job-runner.ts apps/server/src/workflow/stage-handlers.ts` 无输出（应全部是 `ctx.`）。
  - 检查 `machine.ts` 行数显著下降（约 1450 行以下）。
- [ ] **Step 5: Commit**
  ```bash
  git add apps/server/src/workflow/job-runner.ts apps/server/src/workflow/stage-handlers.ts apps/server/src/workflow/machine.ts
  git commit -m "refactor(workflow): extract job runner and non-creative stage handlers"
  ```

---

### Task 3: 抽取 creative 阶段处理 (`creative-stage.ts`)

**Files:**
- Create: `apps/server/src/workflow/creative-stage.ts`
- Modify: `apps/server/src/workflow/job-runner.ts`（creative 分支改为调用 `runCreativeStage`）
- Modify: `apps/server/src/workflow/machine.ts`（删除已迁入 `creative-stage.ts` 的方法体，保留委托）

**Interfaces:**
- Consumes: `runJob` 中传入 `ctx, project, job, projectDir, cwd, metaDir, onLog`。
- Produces:
  - `export async function runCreativeStage(ctx:any, project:any, job:any, projectDir:string, cwd:string, metaDir:string, onLog:(text:string)=>void): Promise<void>`（包含原 `// —— creative stages ——` 之后直到 `this.store.save(project);job.status='completed';` 的完整逻辑）
  - 内部拆分为：准备函数（参数校验、配置/能力检查、workspace/资产/上下文/工具/motion registry/library 索引、任务对象构建、提示词拼接）、agent 执行函数、三个收尾函数（plan / keyframes / storyboard+production）。
  - 提示词拼接函数可放 `prompts.ts` 或 `creative-stage.ts` 内部；保持拼出的最终字符串逐字一致。
- [ ] **Step 1: 搬入 creative 阶段主体**
  从 `job-runner.ts` 把 creative 分支（原 `machine.ts:1640-2019` 左右）搬到 `creative-stage.ts`；`this.` → `ctx.`。
- [ ] **Step 2: 按现有结构拆函数**
  按注释/`if(job.stage===...)` 边界拆为准备、执行、`finalizePlanStage`、`finalizeKeyframesStage`、`finalizeArtifactStage`。函数间共享数据用参数显式传递（可传一个局部 `state` 对象避免超长参数列表，但保持赋值顺序一致）。
- [ ] **Step 3: 验证**
  - `npm run typecheck`；`npm test` 221/221。
  - `rg -n "this\." apps/server/src/workflow/creative-stage.ts` 无输出。
  - `wc -l apps/server/src/workflow/creative-stage.ts` 确认在 400–500 行内（若更长需继续拆）。
- [ ] **Step 4: Commit**
  ```bash
  git add apps/server/src/workflow/creative-stage.ts apps/server/src/workflow/job-runner.ts apps/server/src/workflow/machine.ts
  git commit -m "refactor(workflow): extract creative stage orchestration"
  ```

---

### Task 4: 抽取审片台、审片返修与工作台应用 (`review-notes.ts`, `review-repair.ts`, `workbench-apply.ts`)

**Files:**
- Create: `apps/server/src/workflow/review-notes.ts`
- Create: `apps/server/src/workflow/review-repair.ts`
- Create: `apps/server/src/workflow/workbench-apply.ts`
- Modify: `apps/server/src/workflow/machine.ts`（这些方法改为委托）

**Interfaces:**
- `review-notes.ts`: 导出 `initReview`, `sanitizeReviewShapes`, `createReviewNote`, `dispatchReviewNote`, `respondReviewNote`, `setReviewShotStatus`, `refreshPreview`, `rollbackReviewVersion`, `setReviewVersion`, `syncWorkbench`, `reviewMutableFiles`, `saveVersionChanges`, `restoreSceneVersionFiles`, `reviewCodeFiles`, `reviewPipeline`；每个函数第一参数 `ctx:any`，其余参数与原方法一致，返回值一致。
- `review-repair.ts`: `export async function runReviewRepair(ctx:any, project:any, job:any, onLog:(text:string)=>void, projectDir:string): Promise<void>`
- `workbench-apply.ts`: `export async function runWorkbenchApply(ctx:any, project:any, job:any, projectDir:string, onLog:(text:string)=>void): Promise<void>` 与 `export async function watchLiveWorkbench(ctx:any, project:any, cwd:string, onLog:(text:string)=>void): Promise<{close():void} | null>`（或返回原对象形状）
- `machine.ts` 各方法保持原签名，体改为 `return xxx(this, ...)`；`reviewPipeline` 等同步返回需保持同步（不要无谓改 async）。

- [ ] **Step 1: 搬 `review-notes.ts`**
  将 647–1149 行相关方法逐个移到 `review-notes.ts`，`this.` → `ctx.`。`close` 等方法间的相互调用改为模块内直接调用或 `ctx.` 调用（保持行为）。
- [ ] **Step 2: 搬 `review-repair.ts` 与 `workbench-apply.ts`**
  将 `runReviewRepair` (1217–1449) 与 `runWorkbenchApply` (1154–1216)、`watchLiveWorkbench` (497–525) 搬出。`this.` → `ctx.`。
- [ ] **Step 3: `machine.ts` 委托**
  每个原方法保留一行委托，例如：
  ```ts
  createReviewNote(id:string,input:any={}){return createReviewNote(this,id,input)}
  ```
  `Workflow` 上被测试直接调用的方法（见 Global Constraints）必须仍可调用且签名一致。
- [ ] **Step 4: 验证**
  - `npm run typecheck`；`npm test` 221/221（重点确认 `test/review-repair.test.mjs` 全通过）。
  - `rg -n "this\." apps/server/src/workflow/review-notes.ts apps/server/src/workflow/review-repair.ts apps/server/src/workflow/workbench-apply.ts` 仅允许出现在 `ctx` 对象创建处，无裸 `this.`。
- [ ] **Step 5: Commit**
  ```bash
  git add apps/server/src/workflow/review-notes.ts apps/server/src/workflow/review-repair.ts apps/server/src/workflow/workbench-apply.ts apps/server/src/workflow/machine.ts
  git commit -m "refactor(workflow): extract review bench, review repair and workbench apply"
  ```

---

### Task 5: 抽取项目操作、脚本与交互/检查点辅助 (`project-ops.ts`, `script-ops.ts`, `interaction.ts`)

**Files:**
- Create: `apps/server/src/workflow/project-ops.ts`
- Create: `apps/server/src/workflow/script-ops.ts`
- Create: `apps/server/src/workflow/interaction.ts`
- Modify: `apps/server/src/workflow/machine.ts`

**Interfaces:**
- `project-ops.ts`: `create`, `enqueue`, `start`, `approve`, `revise`, `replan`, `invalidate`, `retry`, `postMessage`, `postScriptParagraph`, `answerInteraction`, `saveEditor`, `cancel`, `remove`, `migrateProjectDirectories`, `prepareAgentAssets`, `addStyleReference`（每个 `(ctx, ...原参数)`）
- `script-ops.ts`: `scriptFor`, `scriptState`, `writePlanFiles`, `persistScript`, `editScript`, `ingestStageScript`（`(ctx, ...原参数)`）
- `interaction.ts`: `normalizeAgentInteraction`, `pauseForInteraction`, `pauseForPlatformInteraction`, `openCheckpoint`, `requireCheckpoint`, `refreshAssetManifest`, `refreshAssetManifestFile`, `writeAgentManifest`, `storyboardFilePath`, `readPlanFile`, `fingerprint`（`(ctx, ...原参数)`）
- `Workflow` 保留：`constructor`、`projectDirFor`、`editorFor`、`liveWorkbenchFor`、`syncWorkspace` 以及所有公开方法的委托；`private`/内部方法通过委托或模块直接调用。
- [ ] **Step 1: 拆 `project-ops.ts`**
  搬 174–215、216–647 行内除去 `script-*`/`watchLiveWorkbench`/`editorFor`/`liveWorkbenchFor` 的公开方法。同步方法保持同步（例如 `create`、`approve`、`revise`、`enqueue`、`invalidate`、`retry`、`postMessage`、`cancel`）；`transaction` 包装不变。
- [ ] **Step 2: 拆 `script-ops.ts`**
  搬脚本相关 580–645 行方法；注意 `persistScript` 调 `writePlanFiles`，模块内改为直接调用。
- [ ] **Step 3: 拆 `interaction.ts`**
  搬 2067–2185 行内的方法（不含 `addStyleReference`）及 `refreshAssetManifest*`、`writeAgentManifest`、`fingerprint`、`storyboardFilePath`、`readPlanFile`、`openCheckpoint`、`requireCheckpoint`。
- [ ] **Step 4: 精简 `machine.ts`**
  确认 `machine.ts` ≤ 350 行；保留必要的状态字段类型；无未使用的 import（`tsc` 不报未使用变量但需人工检查）。
- [ ] **Step 5: 验证**
  - `npm run typecheck`；`npm test` 221/221。
  - `rg -n "this\." apps/server/src/workflow/{project-ops,script-ops,interaction}.ts` 无裸 `this.`。
- [ ] **Step 6: Commit**
  ```bash
  git add apps/server/src/workflow/project-ops.ts apps/server/src/workflow/script-ops.ts apps/server/src/workflow/interaction.ts apps/server/src/workflow/machine.ts
  git commit -m "refactor(workflow): extract project ops, script ops and interaction helpers"
  ```

---

### Task 6: 收尾、补纯函数单测与文档

**Files:**
- Modify: `docs/lifecycle.md` 或 Create: `docs/workflow-modules.md`
- Modify: `test/`（新增少量纯函数测试；不修改既有测试）
- Modify: `apps/server/src/workflow/machine.ts`（若遗留未完委托）

**Interfaces:**
- 新增测试文件 `test/workflow-modules.test.mjs`：
  - `normalizeInteractionQuestions` 的 choice/multi/question 归一化
  - `scopeScriptParagraph` 段落锁定
  - `sanitizeReviewShapes` 边界裁剪
  （这些函数已从 `machine.ts` 导出到 `agent-view.ts`/`review-notes.ts`，测试直接 import 新模块。）

- [ ] **Step 1: 写模块单测**
  创建 `test/workflow-modules.test.mjs`，用 `node:test` 断言上述 3 个纯函数行为（取现有 `machine.ts` 行为作为期望，例如 `sanitizeReviewShapes` 过滤非法 shape、截断 200 个/4000 点、坐标 clamp 到 [0,1]）。
- [ ] **Step 2: 运行测试**
  `npm test`，预期新增用例通过且总数 ≥ 221 + 新增数，无 fail。
- [ ] **Step 3: 文档**
  在 `docs/lifecycle.md` 末尾或新建 `docs/workflow-modules.md` 加一节“控制器模块划分”，列出 `workflow/` 下每个文件的职责（一段一句）。
- [ ] **Step 4: 全量验证**
  - `npm test`（全通过）
  - `npm run typecheck`
  - `npm run build`
  - `wc -l apps/server/src/workflow/machine.ts`（≤ 350）
  - `rg -n "from '.*machine" apps/server/src/workflow/*.ts` 仅 `index.ts` 可 import `machine.ts`，其它模块无输出。
- [ ] **Step 5: Commit**
  ```bash
  git add test/workflow-modules.test.mjs docs/ apps/server/src/workflow/
  git commit -m "test(workflow): add module unit tests and document workflow module layout"
  ```
