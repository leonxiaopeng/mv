# 素材需求支持文字/链接补充 · 设计

日期：2026-12-19

## 背景与意图

方案阶段的 `assets.needs` 现在是“素材缺口清单”，但审核页只能用 provider 检索文件或上传文件来闭环；对“安装命令、终端输出、仓库地址、原文引用”这类不以文件形式存在的依据，用户没有地方填，后续阶段也没有稳定来源，只能靠 Agent 自己猜或用户写进创作要求。

问题出在**渠道**和**来源纪律**，不在“该不该问什么”——那是 Skill 的创作判断，平台不规定。

## 目标

1. 任何 `assets.needs` 缺口，除了上传文件，用户可以在方案审核页直接补充**文字**或**链接**，并与会话/方案一起留痕。
2. 用户补充的内容写入任务工作目录 `skills_producer/context/content-facts.json`，所有后续阶段都能读取，并要求原样使用。
3. 平台公共提示只约束“不得把编造的具体命令/日志/数据/链接当作真实证据”，不规定 Skill 必须列出哪些内容类型。
4. Skill 没有声明缺口时，流程和界面不新增任何必填项或额外步骤。

## 非目标

- 不新增 `contentNeeds` 之类平台强制的清单字段，不要求 Agent 每镜必须询问命令/日志。
- 不修改任何 Skill 的提示词、预设 `guidance` 或 Skill 目录。
- 不做文本内容的自动检索或 AI 生成；只保存用户自己填写的内容。
- 不改变现有 provider 检索/上传链路。

## 设计

### 1. 数据模型

`packages/shared/src/types.ts`：

```ts
export interface NeedSupply {
  text?: string;      // 用户填写的正文（命令、日志、原文等）
  urls?: string[];    // 相关公开链接
  note?: string;      // 可选的来源/说明
  at: string;
}
// AssetNeed 增加
status: 'existing' | 'to_retrieve' | 'to_generate' | 'to_animate' | 'unavailable' | 'supplied';
supplied?: NeedSupply;
```

`packages/shared/src/contracts.ts` `validateCreativePlan`：状态枚举加入 `supplied`；若 `supplied` 存在，需为对象且 `text`/`urls`/`note` 类型合法、`urls` 只接受 http/https，`at` 为字符串。

项目级记录 `project.assetSupplies: NeedSupplyRecord[]`：

```ts
{ id, needId, needDescription, scenes: string[], text?, urls?, note?, at }
```

保留记录而不是只挂在 need 上，原因是 `replan` 会重新生成方案、need ID 可能变化；补充内容不随方案重写丢失。

### 2. 服务端接口与操作

`apps/server/src/workflow/project-ops.ts` 新增 `supplyNeed(ctx, id, input)`：

- 输入 `{needId, text?, urls?, note?}`；`text` 与 `urls` 至少一项非空；校验 URL 只允许公开 http/https（复用 `isAllowedDownloadUrl`）。
- 断言无 `queued/running/waiting` 任务；项目存在 `revisions.plan` 或 `project.assetNeeds`。
- 找到对应 need（`project.assetNeeds` 与当前方案 `plan.assets.needs`），写入 `supplied` 并置 `status='supplied'`；更新 `plan.assets.needs` 保持一致。
- 追加/更新 `project.assetSupplies`（同一 `needId` 覆盖）。
- 清空操作：`text/urls/note` 全空时移除 `supplied`，状态回退为 `to_retrieve`（或 `to_generate`，记录原状态在记录的 `previousStatus`）。
- 若方案已存在且不在计划重跑中，调用 `workflow.replan(id, '用户补充了素材需求 <needId> 的内容：…请重新核对方案并在分镜/制作中沿用')`，沿用现有“素材/需求变更即失效审批并重新规划”的行为。

路由 `apps/server/src/routes/projects.ts` 新增 `case 'needs/supply': result=workflow.supplyNeed(id,input); break;`。现有 `case 'assets/needs'` 保持不动。

### 3. 上下文注入

`apps/server/src/workflow/creative-stage.ts`：当 `project.assetSupplies?.length` 时，写 `skills_producer/context/content-facts.json`（数组：`{id, needId, needDescription, scenes, text, urls, note, at}`），并在 task/prompt 加入只读上下文说明。`prompts.ts` 的 `workspaceGovernance` 第 5 条补充该文件名。

### 4. 公共提示：事实来源纪律

`apps/server/src/workflow/prompts.ts` 新增 `sourceDiscipline`，追加到所有 creative stage 的 prompt 末尾（与 `outputDiscipline` / `workspaceGovernance` 并列）：

> 【事实来源纪律】画面中要呈现的具体命令、日志输出、代码片段、数据、原文引用或外部链接，如果既不能从项目真实素材（asset-manifest / found-assets）验证，也不能通过检索工具查到，必须在方案 `assets.needs` 中声明缺口，或通过统一交互协议请用户提供，不得自行编造后当作真实证据呈现。用户在 `skills_producer/context/content-facts.json` 中补充的内容属于已确认事实，画面中涉及这些内容时必须原样使用，并在摘要中说明用在哪一镜。

`apps/server/src/skills/native.ts` 与 `onetake.ts` 的计划/分镜规则不需要新增内容类型要求；仅在 `planRules` 中说明 need 被用户以文字/链接补充后状态为 `supplied`，不要重复询问。Skill 适配器仍可自行决定是否在方案里声明缺口。

### 5. 审核页 UI

`apps/web/src/components/AssetNeeds.tsx`：

- `statusLabels` 增加 `supplied: '已补充内容'`。
- 每个非 `existing` 的 need 行增加「补充文字/链接」表单（可折叠）：多行文本、一行或多行链接、可选说明；提交调用 `POST /api/projects/:id/needs/supply`；已 `supplied` 时展示内容并可编辑/清空。
- 保留原有“为该需求检索素材”。

`apps/web/src/pages/CreativeAnalysis.tsx`：`statusGroups` 增加 `supplied` 分组；侧栏计数自动包含。

`apps/server/src/workflow/material-strategy.ts`：`openNeeds` 过滤不含 `supplied`，避免已补充内容的需求仍被当作待检索缺口弹窗。

### 6. 测试

- `test/workflow.test.mjs` 或新增 `test/need-supply.test.mjs`：
  - `supplyNeed` 把 need 标为 `supplied`、记录 `project.assetSupplies`、方案 need 同步。
  - 清空后状态回退；非法 URL 被拒绝。
  - 方案已存在时触发 `replan`，审批失效，下一轮 plan 任务 prompt 包含 `content-facts` 说明且工作目录写入 `content-facts.json` 内容。
  - `validateCreativePlan` 接受 `supplied` 状态和合法 `supplied` 字段，拒绝非法 URL。
  - `materialStrategyConfirmation` 不把 `supplied` 当待检索缺口。

### 7. 验证

变更后运行 `npm test`、`npm run build`、`npm run typecheck`。
