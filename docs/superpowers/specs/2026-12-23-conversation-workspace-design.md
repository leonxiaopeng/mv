# 对话工作台：移植 Tencent/LoopForge 的会话界面

## 意图

`apps/web` 里的创作对话目前是一个自带弹窗、协作条和简陋执行日志的面板，
和 Agent 的对话体验不成体系。用户要求直接按
[Tencent/LoopForge](https://github.com/Tencent/LoopForge) 的 `chatbot` 工作台
（MIT）重做，并尽量把它的功能搬过来。

参考实现已克隆到 `/tmp/loopforge-ref`（仅作对照，不入库）。

## 目标

- 对话成为工作台主界面：居中消息列 + 底部 composer，消息流内直接回答问题，
  不再全屏弹窗。
- 复制 LoopForge 的会话结构：用户右侧气泡、回复耗时标题、可展开的执行过程
  （分组、步骤、耗时、详情、失败标记）、回合目录、排队消息托盘、
  待回答/待审批卡片、回到最新消息的跟随滚动、显示更早消息。
- 保持现有后端协议不变：`GET /conversation`、`POST conversation/message`、
  `POST conversation/answer`、`POST cancel`、`project.jobs[].activity`。
- 视觉沿用本仓库深色玻璃主题，几何、间距、层级按 LoopForge 移植。

## 非目标

- 不嵌入 LoopForge 应用、不引入它的会话服务或 `useChat` 数据层。
- 不引入新的 npm 依赖（没有 `react-markdown`）；消息正文用自带的轻量
  Markdown 渲染（段落、标题、列表、引用、代码块、行内代码、粗体、斜体、链接、图片）。
- 不做附件上传、编辑消息、从消息分叉、审批模式选择：这些在现有后端没有对应
  语义，硬搬会造出假控件。
- 不改后端行为。排队消息只读展示（后端会在当前任务结束后发送）。

## 数据映射

- `messages`：`role: user|agent`。`status:'queued'` 的消息不进消息流，进排队托盘。
- 每个 `agent` 消息若带 `taskId`，归到对应 job 的回复块：先执行过程，再正文。
- 没有对应消息的 `queued/running/waiting/failed/cancelled` job 单独成块；
  已结束、无消息、无执行记录的 job 不显示。
- 每轮对话 = 一条 user 消息 + 其后到下一次 user 之前的助手块；首条 user 之前
  的助手块作为开场回合。
- 待回答交互（`interactions` 中 `status=pending` 且无 `checkpointId`）渲染在
  所属 job 块内；带 `checkpointId` 的请求提示去作品审核页处理。

## 文件

```
apps/web/src/components/AgentConversation.tsx        入口，渲染 ConversationWorkspace
apps/web/src/components/conversation/
  ConversationWorkspace.tsx   状态、加载轮询、发送/回答/取消
  MessageHistory.tsx          滚动区、分页、跟随、回合目录
  TurnNavigator.tsx           左侧目录轨道与浮层
  ReplyTrace.tsx              LoopForge ActivityTrace 的移植
  InteractionCard.tsx         待回答/待审批卡片
  Composer.tsx                输入框、工具栏、停止/排队发送
  RichText.tsx                轻量 Markdown 渲染
  icons.tsx                   内联图标
  helpers.ts                  时间/耗时/文本格式化
  markdown.ts                 块级 Markdown 解析（可测试）
  questions.ts                交互问题归一化与回答载荷（可测试）
  turns.ts                    消息/job 归并成回合（可测试）
  conversation.css            作用域样式
  NOTICE.md                   LoopForge MIT 归属说明
```

`AgentActivity.tsx` 保留：新代码复用其中的旧日志解析器。

## 交互决定

- 运行中发送消息：提交到后端排队，按钮标题「当前回复结束后自动发送」，托盘
  显示「已排队」，不发「立即发送」（后端不支持打断当前 Agent）。
- 停止任务：composer 圆形停止按钮，沿用 `cancel`。
- 待回答卡片可以被「稍后处理」收起，composer 上方出现「还有 N 个问题待回答」
  的恢复条。
- composer 工具栏显示执行器/模型，提供思考强度下拉（调用
  `creation/settings`，任务运行时禁用）。
- 失败/取消回复保留执行过程，标注「回复失败 / 回复已停止」。

## 验证

- 新增 `test/conversation-workspace.test.mjs`，覆盖回合归并、问题归一化、
  回答载荷、时间/耗时格式与 Markdown 块解析。
- `npm test`、`npm run build`、`npm run typecheck`。

## 归属

界面结构、交互与几何移植自 LoopForge `chatbot/src`（MIT，Copyright (C) 2026
Tencent），按本仓库的主题与协议适配；具体清单见 `conversation/NOTICE.md`。
