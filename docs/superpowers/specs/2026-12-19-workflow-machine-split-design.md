# Workflow 控制器拆分设计

日期：2026-12-19
范围：`apps/server/src/workflow/machine.ts`（2186 行）

## 背景与意图

`machine.ts` 里的 `Workflow` 类同时承担五类职责：纯工具与提示词常量、项目创建/审批/返修与脚本编辑、审片台（意见、版本、单镜重渲）、两个 IO 型长任务（工作台应用、审片返修）、以及最多约 620 行的 `tick()` 调度与各阶段产出处理。

这导致：
- 改一个 stage 的行为需要在 600 多行的 `tick()` 里定位与穿插理解；
- 审片台逻辑（约 500 行）与生产调度逻辑同处一个文件，边界对阅读者和 AI 生成任务都不清晰；
- 顶部大段提示词字符串与逻辑混杂，难以单独审阅；
- 没有单元级边界，行为只能通过整条 `Workflow` 集成测试验证。

目标：在不改变任何外部行为、不改变公开方法名和签名的前提下，按职责把代码拆到 `apps/server/src/workflow/` 下的独立模块，`Workflow` 保留为门面（facade），让单文件只承载一类可理解、可测试的逻辑。

## 目标与非目标

目标：
- `machine.ts` 只保留 `Workflow` 实例状态（store、root、agents、skills、…）和对各模块函数的委托，目标 ≤ 350 行。
- 按职责拆出的模块各自有清晰输入输出，可在不启动完整工作流的情况下被直接测试。
- `tick()` 拆成 `runJob`（调度、日志、异常、清理）+ 各 stage 的 handler，每个 handler ≤ 约 120 行。
- 行为零变化：所有现有测试不改一行也必须通过；`npm test`、`npm run build`、`npm run typecheck` 全部通过。
- 路由与测试的调用方式（`workflow.create(...)`、`workflow.tick()` 等）保持不变。

非目标：
- 不改成组合式 service 类，不改路由、不改数据库 store 接口、不改 Skill/Agent 适配器协议。
- 不顺手修改业务逻辑、不修既有未报告 bug、不改提示词文案（只做搬家与格式化拆分）。
- 不引入新依赖，不引入 DI 框架。
- 不为纯搬迁写大量新测试，但抽出后对纯函数模块补充少量直接单元测试（见验证）。

反目标（做了即失败）：
- 任何测试因方法名、返回形状、调用顺序变化而失败；
- 任何提示词字符变化（Agent 提示词影响真实生成质量，必须逐字一致）；
- 为通过类型检查而放宽 tsconfig 或改 `any` 策略。

## 约束

- 现有测试直接 `new Workflow(...)` 并调用 `w.tick()`、`w.approve`、`w.createReviewNote`、`w.dispatchReviewNote` 等公开方法；路由通过 `workflow.<method>` 访问。这些方法必须保留在 `Workflow` 上，名字与参数不变。
- 模块内函数需要访问 `Workflow` 实例上的：`store`、`root`、`uploadsRoot`、`agents`、`skills`、`editors`、`renderer`、`artifacts`、`prepareWorkspace`、`defaults`、`providers`、`library`、`abort`、`current`、`liveWorkbenches`，以及 `projectDirFor`、`syncWorkspace`、`fingerprint`、`openCheckpoint`、`initReview`、`reviewCodeFiles`、`editorFor` 等少量方法。约定模块函数显式接收所需的 `Workflow` 上下文对象（或 `this` 作为 `ctx`），而不是隐式闭包全局，便于单测。
- 项目约定：TypeScript 直接运行（`.ts` import 带扩展名），`strict:false`；构建（`npm run build`）只打包前端，服务端由 Node 直接执行；类型检查为 `npm run typecheck`。
- 现有 `workflow/` 目录已有 `domain.ts`、`guards.ts`、`transitions.ts` 等小模块，新模块沿用同样的命名风格（kebab-case 文件、具名导出函数）。
- 代码风格现状是紧凑单行风格（部分行很长）；搬迁时不强制全量重排，但新模块边界处以可读为优先；不改变逻辑。

## 考虑过的方案

### 方案 1：按职责拆模块，`Workflow` 留作门面（选定）

把逻辑搬到 `apps/server/src/workflow/` 下的模块，每个方法变成一行委托：
```ts
create(input){ return createProject(this, input); }
```
`tick()` 委托给 `runJob(this, job)`，内部按 stage 分派到 handler。

- 优点：路由/测试零改动；每一步都可独立提交、独立跑全量测试；边界清晰。
- 缺点：`Workflow` 上仍有一批一行委托方法，但总行数从 2186 降到约 300。
- 风险：`this` 绑定的方法在模块间需要显式传 ctx；搬迁过程中容易漏传或误改 state 顺序（需逐段对照）。

### 方案 2：拆成组合服务类（不选）

`Workflow` 组合 `ProjectService`/`ReviewService`/`JobRunner`，路由改为 `workflow.projects.create(...)`。

- 优点：边界最彻底，各 service 可独立构造。
- 缺点：路由与测试都要改，`dispatchReviewNote` 等跨模块状态（store、current job、live workbench）需要重新设计；对“zero behavior change”风险高，收益与方案 1 接近。
- 结论：改动面大于收益，不选。

### 方案 3：只拆 `tick()`（不选）

只把 620 行 `tick()` 拆成 `job-runner.ts` + 各 stage handler，其余留在 `machine.ts`。

- 优点：改动最小，直接解决最重的调度函数。
- 缺点：类文件仍有约 1500 行，审片台与项目操作仍混在一起，后续维护问题只解决一半。
- 结论：作为方案 1 的第一个里程碑吸收，不单独采用。

## 选定方案的模块划分

```
apps/server/src/workflow/
  machine.ts            # Workflow 类：状态 + 委托（约 300 行，含 constructor、projectDirFor、少量单行转发）
  agent-view.ts         # compactAgentText/Asset/Manifest、compactMessages、interactionAnswerLabels、
                        # normalizeInteractionQuestions、isInteractionAnswered、findParagraphIndex、scopeScriptParagraph、
                        # presetNeedsMotion、customReport、_stylePromptMeta（纯函数）
  prompts.ts            # outputDiscipline、workspaceGovernance 以及阶段提示词构建函数（纯常量 + 模板函数）
  project-ops.ts        # create、start、enqueue、approve、revise、replan、invalidate、retry、
                        # postMessage、postScriptParagraph、answerInteraction、saveEditor、cancel、remove、
                        # migrateProjectDirectories、prepareAgentAssets、addStyleReference
  script-ops.ts         # scriptFor、scriptState、writePlanFiles、persistScript、editScript、ingestStageScript
  review-notes.ts       # initReview、sanitizeReviewShapes、createReviewNote、dispatchReviewNote、respondReviewNote、
                        # setReviewShotStatus、refreshPreview、rollbackReviewVersion、setReviewVersion、syncWorkbench、
                        # reviewMutableFiles、saveVersionChanges、restoreSceneVersionFiles、reviewCodeFiles、reviewPipeline
  workbench-apply.ts    # runWorkbenchApply、watchLiveWorkbench
  review-repair.ts      # runReviewRepair（含提示词拼装与版本落盘）
  job-runner.ts         # tick 的骨架：取 job、busy/abort、onLog、try/catch 失败归档、finally 清理与排队消息衔接
  stage-handlers.ts     # 非 creative 阶段：analysis、preview-refresh、workbench-preview、editor-preview、export、conversation
  creative-stage.ts     # creative 阶段（plan/keyframes/storyboard/production）：前置校验、工作区准备、任务构建、
                        # agent 执行、found assets/脚本收录、plan / keyframes / 产物收尾三段处理
  interaction.ts        # normalizeAgentInteraction、pauseForInteraction、pauseForPlatformInteraction、
                        # openCheckpoint、requireCheckpoint、refreshAssetManifest(File)、writeAgentManifest、fingerprint、
                        # storyboardFilePath、readPlanFile
  context-files.ts      # 内部工具：contextPath/runtimePath 相关写入、prepareAgentAssets 等（如与 ctx 绑定过紧可并入 job 模块）
```

文件数量可以按实际耦合度合并（例如 `interaction.ts` 与 `context-files.ts` 可并入 `job-runner.ts` 或 `creative-stage.ts`），原则是每个文件只讲一件事，且不出现循环依赖：`machine.ts` 只 import 各模块，各模块只接收 `Workflow` 作为 `ctx` 参数，不反向 import `machine.ts`。

### `tick()` 拆分细节

`runJob(workflow, onLog)` 保留现有的：
- `busy` 守卫、`store.next()`、`this.current`/`this.abort` 设置；
- `try { ... } catch { 失败状态归档 } finally { 清理临时目录 + 审计 + 释放 busy + 衔接排队消息 }`；
- 按 `job.stage` 顺序分派：
  - 立即返回的短阶段：`review-repair`、`preview-refresh`、`workbench-preview`、`analysis`、`editor-apply`、`editor-preview`、`export`、`conversation`；
  - 其余进入 creative 阶段处理（`runCreativeStage`）。

`creative-stage.ts` 内部按现有结构拆为几个函数：
- `prepareCreativeJob`：参数/配置/能力检查/渲染器检查/资产刷新/旧产物复制/上下文注入/工具复制/motion registry/library 索引/构建 `task`；
- `executeStageAgent`：提示词拼接 + agent 执行 + watcher 关闭 + 消息回写 + transcript；
- `finalizePlanStage`、`finalizeKeyframesStage`、`finalizeArtifactStage`：对应现有的 plan / keyframes / storyboard+production 三段收尾逻辑。

所有函数保持现有语句顺序与调用顺序，不改变读写 state 的时机。

## 实施步骤（按提交粒度）

每一步完成后跑 `npm test`（必须 221/221 通过）、`npm run typecheck`；最后一步再跑 `npm run build`。

1. **抽取纯函数与提示词**：`agent-view.ts`、`prompts.ts`。零行为改动，最简单、最低风险，先做。
2. **抽取 `job-runner.ts` + 非 creative stage handlers**：把 `tick()` 中外层调度和 `analysis`/`export`/`conversation`/`editor-*`/`preview-refresh`/`workbench-preview`/`review-repair` 分派搬出。`machine.ts` 的 `tick()` 变一行转发。
3. **抽取 `creative-stage.ts`**：把 creative 阶段准备、执行、plan/keyframes/产物收尾拆成函数；`tick()` 只剩分派。
4. **抽取 `review-notes.ts`、`review-repair.ts`、`workbench-apply.ts`**：审片台与两个长任务离开 `machine.ts`。
5. **抽取 `project-ops.ts`、`script-ops.ts`、`interaction.ts`**：剩余项目操作与交互/检查点辅助函数。
6. **收尾**：`machine.ts` 只保留 constructor、少量状态访问器（`projectDirFor`、`editorFor`、`liveWorkbenchFor`、`syncWorkspace`、`fingerprint`）和委托方法；补充纯函数单元测试（`normalizeInteractionQuestions`、`scopeScriptParagraph`、`sanitizeReviewShapes` 等现有逻辑仅被集成测试覆盖的少量点）；`docs/lifecycle.md` 或新增 `docs/workflow-modules.md` 简述模块职责。

每一步都是纯搬迁，必要时在 commit 信息中标注对应行号范围，便于 review diff 时对照原文件确认没有语义改动。

## 验证

- 每一步：`npm test` 全量 221 项通过；`npm run typecheck` 通过。
- 最终：`npm run build` 通过；diff 检查 `machine.ts` 行数降到约 300；检查提示词常量与拆前逐字一致（可用脚本对比拆前/拆后的字符串常量）；用独立 subagent 审阅拆分后的模块边界与是否存在隐式 `this` 依赖遗漏。
- 确认无 `machine.ts` 与子模块的循环 import，无路由/测试文件被修改。
