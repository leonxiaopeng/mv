# Workflow 控制器模块划分

`apps/server/src/workflow/` 目录按职责拆分，`machine.ts` 的 `Workflow` 只保留实例状态、少量访问器和对模块函数的委托（约 140 行）。所有模块函数以 `ctx: any`（`Workflow` 实例）作为第一个参数，不反向 import `machine.ts`。

| 文件 | 职责 |
|---|---|
| `machine.ts` | `Workflow` 门面：构造、`projectDirFor`、`editorFor`、`liveWorkbenchFor`、`syncWorkspace`，其余公开方法一行委托；外部调用方（路由、测试）无需变化 |
| `job-runner.ts` | `runJob(ctx)`：取下一条 job、`busy`/`abort`/日志闭包生命周期、按 stage 分派、失败归档、临时目录清理、释放 busy 与排队消息衔接 |
| `stage-handlers.ts` | 非 creative 阶段：`review-repair`、`preview-refresh`、`workbench-preview`、`analysis`、`editor-apply`、`editor-preview`、`export`、`conversation` |
| `creative-stage.ts` | creative 阶段（plan / keyframes / storyboard / production）：前置闸门、能力检查、工作区准备、任务构建与提示词、Agent 执行、found assets 与脚本收录、plan/keyframes/产物三段收尾 |
| `review-notes.ts` | 审片台：意见创建/派发/响应、镜头状态、版本切换与回滚、单镜重渲版本、审片代码文件发现、审片流水线状态；含纯函数 `sanitizeReviewShapes` |
| `review-repair.ts` | `runReviewRepair`：按审片意见修改工程、收集校验、重渲单镜并保存版本 |
| `workbench-apply.ts` | `runWorkbenchApply`、`watchLiveWorkbench`：原生工作台操作应用与实时多轨看板托管 |
| `project-ops.ts` | 项目操作：`create`、`enqueue`、`start`、`approve`、`revise`、`replan`、`invalidate`、`retry`、`postMessage`、`postScriptParagraph`、`answerInteraction`、`saveEditor`、`cancel`、`remove`、`addStyleReference`、目录迁移与素材准备 |
| `script-ops.ts` | 动态创作脚本：`scriptFor`、`scriptState`、`writePlanFiles`、`persistScript`、`editScript`、`ingestStageScript` |
| `interaction.ts` | 交互协议（`normalizeAgentInteraction`、`pauseForInteraction`、`pauseForPlatformInteraction`）、检查点开闭、素材清单同步、`storyboardFilePath`/`readPlanFile` |
| `agent-view.ts` | 任务书用的纯函数：压缩素材/消息、交互问题归一化、脚本段落范围锁定等 |
| `prompts.ts` | 工作区权限与事实来源边界 |
| `flow.ts` | 预设审核流程：`defaultFlow`、`flowFor`、`nextStage`、`prevStage` |
| `phase-status.ts` | 按预设 flow 推导 Skill manifest 每个 phase 的展示状态（跳过关键帧/首镜的阶段不会卡在 pending） |
| `production.ts` | 制作/导出闸门：按 flow 校验方案与其后一个检查点 |
| `domain.ts` / `guards.ts` / `transitions.ts` / `materials.ts` | 审批哈希与失效、guard 校验、状态映射、上传素材校验 |
| `material-strategy.ts` | 方案批准后的素材策略确认弹窗 |
| `motion-cards.ts` | 动效库/配方卡解析 |
| `native-public.ts` | 原生 Remotion 工程的 `public/assets` 软链 |
| `found-assets.ts` | 检索/补充素材的收录 |
| `cleanup.ts` / `hygiene.ts` | 任务临时目录清理、手动目录诊断（制作流程不执行目录白名单审计） |
| `context.ts` | `skills_producer/context/` 上下文路径工具 |
| `lifecycle.ts` / `runtime-workspace.ts` / `script.ts` / `revisions.ts` / `delivery.ts` | 生命周期、运行时工作区、脚本/版本/交付辅助 |

## 调用约定

- 模块函数签名 `fn(ctx, ...args)`；`ctx` 只读取所需的 `Workflow` 字段（`store`、`agents`、`skills`、`renderer`、`artifacts`、`abort` 等）与方法（`projectDirFor`、`fingerprint`、`openCheckpoint`、`invalidate`、`enqueue` 等）。
- 同步方法（`create`、`approve`、`revise`、`enqueue` 等）保持同步并在 `store.transaction` 内执行；异步方法保持原有 `await` 顺序。
- 不出现循环 import：只有 `machine.ts` 与 `index.ts` 引用各模块；`project-ops.ts` 对 `Workflow` 仅类型引用。
