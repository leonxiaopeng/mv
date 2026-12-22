# Conversation-led Creation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox syntax for tracking.

**Goal:** 自由创作从讨论脚本、确认关键帧进入制作审片，并提供可核查的工程保障。

**Architecture:** 复用既有 Workflow、Job Worker、Agent 调用、产物收集、脚本与审片台。创作由 LLM 决定，平台管理授权、文件事实、媒体校验、按镜缓存和版本。

**Tech Stack:** Node/TypeScript、SQLite、React、现有渲染器和 ffprobe。

**Spec:** docs/superpowers/specs/2026-12-22-conversation-led-creation-design.md

## Global Constraints

- 仅新建自由创作使用 plan → keyframes → production，历史 flow 和快捷配置继续有效。
- 所有 AI 创作沿用统一调用入口；任务资料按文件引用，避免重复全量注入。
- 关键帧必须真实存在且可解码；占位和缺失不计成功。
- 不硬编码创作方法、模型、镜头数量或时长。确定性校验按可用证据输出通过、失败或未检查。
- 素材/组件按已登记内容复用；公共库收录仍需用户明确操作。
- 保留当前工作区已授权改动。用户已要求执行，本会话原地实现，不重复请求执行方式。

## Review Focus

- 已有无 keyframes 的项目读取后不能被迁移或新增确认。
- 只有图片的关键帧结果能确认，不强制生成视频或假分镜时长。
- 用户在脚本/关键帧讨论中修改已确认内容，下游审批必须失效。
- 字幕缺失、文案改写及共享依赖变化必须准确呈现，不能虚报一致或缓存成功。
- 取消/重试不能丢失已完成镜头、会话、确认和修改版本。

### Task 1: 关键帧授权链与讨论阶段

Files: workflow/{flow,production,creative-stage,interaction,project-ops}.ts、artifacts/collector.ts、shared/types.ts、AGENTS.md。
Interface: flowForNewProject 返回自由创作三阶段；既有 checkpoint/revision 绑定 hash；图片产物通过 collectArtifact 进入 keyframes revision。

- [x] 新增回归，断言新自由创作 flow、历史 flow、脚本确认后关键帧待审核且未排制作、图片缺失失败。
- [x] 运行对应测试，观察新增行为失败。
- [x] 实现流程判定、真实图片收集与审批校验；删除新流程自动排 storyboard 和兜底帧晋升。
- [x] 复跑 flow、keyframes、authorization、session、workflow 测试。

### Task 2: 常驻对话、导演脚本与关键帧界面

Files: web/components/{AgentConversation,CreativeScript}.tsx、pages/{ProjectReview,CreativeAnalysis,CreateProject}.tsx、web/style.css、shared/types.ts、workflow/script-ops.ts。
Interface: 沿用 conversation API；导演脚本兼容 paragraphs，增加可选 visualAction、rhythm；关键帧沿用 keyframes revision 和 approve API。

- [x] 用现有工作流测试覆盖导演脚本字段往返、局部修改及原始口播保留。
- [x] 将讨论入口改为常驻面板，复用问题/审批，不保留另一套抽屉逻辑。
- [x] 展示导演脚本列、关键帧与来源，确认按钮对应实际授权；制作完成沿用审片台。
- [x] 浏览器验证讨论、确认与小屏布局，运行脚本及 UI 构建检查。

### Task 3: 字幕校验与按镜恢复的工程保障

Files: media/quality.ts、renderer/nmt.ts、artifacts/{nmt-cache,renderer}.ts、workflow/{creative-context,creative-stage,job-runner}.ts、web/components/ProjectProgress.tsx。
Interface: 在既有 quality 下记录确定性字幕对齐和镜头证据；复用 sceneContentHashes、renderCheckpoint、agentCalls 和 revisionHistory。

- [x] 增加字幕相同/不同/缺失、失败镜头重试复用成功镜头、共享依赖变化导致相关缓存失效的测试。
- [x] 字幕对齐只比较明确关联的脚本与字幕，保留原始逐字稿；没有证据时标记未检查。
- [x] 镜头完成以真实渲染和可读媒体、源输入指纹为准；失败保留已完成镜头并走既有重试。
- [x] 展示调用次数、累计输入/输出和缓存用量；历史缺失不补造；保存每次修改版本。
- [x] 核对任务文件没有全量对话、工具输出和审片管理历史；工具路径按需读取。

### Task 4: 集成验证与审阅

- [x] 运行 npm test、npm run build、npm run typecheck。
- [x] 用可控执行器测试完整链路，不把测试替身描述为真实 LLM 创作。
- [x] 用浏览器验证新建、脚本讨论、关键帧确认、成片审片及返回修改。
- [x] 独立审阅变更，修复重要问题并复测；报告真实转录/模型/渲染验证的缺失。

## Execution ledger

- 2026-12-22 已复核 thin-platform 与 unified-creation 规范。避免新增工作流引擎、平行执行器及冗余上下文。
- Ruling 复用 keyframes stage，以已冻结的新自由创作 flow 识别；兼容旧流程，避免增加全局状态。
- Ruling 工程保障与对话流程同批集成，真实工具不可用则明确未检查，不能强制 LLM 调用某个工具。


### Execution results

- Native 执行已完成授权链、图片关键帧、常驻对话、导演脚本、字幕核对和按镜媒体证据。对话实时动态已与消息合并，原进度/等待页面的重复动态入口已删除。
- Ruling 图像版本保留到 .studio/keyframes/<job>/<digest>，审核图片从该快照读取并验证哈希；Agent 修改当前图片会失效关键帧及下游确认，历史版本保留。
- Ruling 对自由创作的确定性产物错误直接报告失败，由用户重试，避免额外自动 LLM 修复轮次。NMT 重试复用真实输入指纹有效的片段，comp 保留原来的帧恢复校验。
- Regression evidence 新增测试已先观察失败再通过，覆盖图片篡改、脚本画面修改失效、关键帧历史字节、字幕一致/不一致/无证据、失败镜头复用。
- Browser 可控数据验证消息发送、实时动态只在对话区出现、脚本确认、画面确认、窄屏切换与无横向溢出。未调用真实模型制作整片。
- Environment 本机未检测到 Whisper，真实录音转录与真实 LLM 全片制作未验证。现有实际浏览器渲染与媒体解码测试独立于创意验证。
- Independent review 指出获批画面的聊天修改和历史图片读取两项问题，已补回归并修复。完成后运行全量测试、构建与类型检查，结果见本次交付说明。

- Final verification npm test 411 项，410 通过、1 项缺少本机 OneTake/Playwright 依赖跳过；npm run build 与 npm run typecheck 通过。浏览器确认实时动态位于聊天区、外部无重复、手机作品切换无溢出。
