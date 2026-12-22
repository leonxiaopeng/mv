# MV 创作执行层收敛设计

日期：2026-12-21
状态：待确认的架构设计
实施范围：现有 MV 仓库的增量改造。

## 一、产品边界及设计决定

MV 是本地 AI 视频创作工具集、创作工作台、工程脚手架和资产管理平台。用户提供任务目标、素材以及可选的创作方法和参考。AI 决定具体内容、研究方法、脚本、视觉设计、动画实现、工具选择及制作顺序。平台承担执行、预览、资源、权限、版本、审批及交付。

创作、续作、对话修改和审片返修使用同一个创作执行器。Skill、拆片、参考视频、风格、组件和历史案例是独立的可选输入。它们的组合不产生新的流程类型。保留已选 Skill 的专业方法、原生工具及用户所选创作模式。

本轮经用户委托工程判断，建议新项目默认设方案与成片两次平台审核。用户选择有明确首镜确认要求的 Skill 或共同创作模式时，沿用其确认节点并映射到已有人工交互和审核能力。现有项目依据历史审批及原预设的流程继续。此决定需要在实施时同步修改 AGENTS.md 对默认 flow 的定义，方案批准之前的演示、短样片、探索性初稿允许作为方案证据，正式制作仍须由用户明确批准方案，高清交付仍须由用户明确批准成片。不可由 Agent 或重试自动批准。

工程改造沿用 Node/TypeScript、SQLite、React、现有 Registry、Workflow、Job Worker、真实 Agent、Remotion/NMT/OneTake/FFmpeg。继续使用项目的共享工作目录。避免引入新的工作流引擎、事件总线、Agent 编排框架、插件市场、专用案例数据库或新的渲染引擎。不为同一目标保留并行执行入口，也不新增阶段/预设特判；统一机制必须替换旧实现，不能在旧层旁边再加一层。

本设计仅针对实施后的架构。下列拟改动以及真实视频回归均留待方案确认后执行。

## 二、当前执行链的源码与运行证据

### 2.1 入口及分叉

1. `apps/web/src/pages/CreateProject.tsx` 按 preset 控制选择框、参考资料、Skill、风格和渲染目标；提交 `config.plan/keyframes/storyboard/production`。
2. `apps/server/src/routes/create-project.ts#createProjectInput` 验证素材、冻结拆片快照与风格，选择创建模式。`workflow/project-ops.ts#create` 归一化预设、逐阶段配置及画幅，内置预设清空 skill 并将 renderTarget 强制为 nmt。
3. `project-ops.ts#start` 根据 isMaterialPreset 直接入队 plan 或 analysis。非素材项目的 `stage-handlers.ts#runAnalysisStage` 分析素材并排队 plan。
4. `jobs/worker.ts` 驱动 `machine.ts#Workflow.tick`，委托 `job-runner.ts#runJob` 取队列任务、准备目录、复制素材、分派、处理异常与清理。
5. `workflow/creative-stage.ts#runCreativeStage` 在首行按预设分叉。原生路径反复准备能力报告、上下文、动效注册表、参考资料、共享工具，调用 skill.prepareTask/prepareResumeTask 和 agent.execute，再按阶段收尾。keyframes 完成后自动 enqueue storyboard，即使不需要单独审批关键帧，也启动下一轮。
6. 素材路径 `material/stage.ts#runMaterialStage` 分派 `draft.ts#runMaterialPlanStage`、`update.ts#runMaterialDraftUpdate`、`production.ts#runMaterialProduction`。后者与原生路径分别构建任务书、管理会话、收集工程、处理检查和审核。
7. `stage-handlers.ts#runConversationStage`、`review-repair.ts#runReviewRepair`、`workbench-apply.ts#runWorkbenchApply`、`material/audio-review.ts` 再各自组装 Agent 上下文和调用。对话只 ingestStageScript/ingestStagePlan，未统一收集被修改的动画工程。
8. `project-ops.ts#approve` 根据 flowFor/nextStage 排队下一阶段。交付通过后排 export；`stage-handlers.ts#runExportStage` 校验 approvedHash 和 fingerprint，再直接调用 renderer。

当前有一个统一的队列和执行器接口，但创作调用及完成条件有多处实现。上层尽量复用这些接口，即可完成收敛。

### 2.2 历史运行基线（只读）

从 `data/studio.db` jobs 表读取历史 createdAt/finishedAt 与日志。早期任务未保存 startedAt，以下为排队至结束的时间，包含等待、工具和渲染时间，不能直接解释为模型时间。

| 项目 / 阶段 | 历时与结果 | 日志 / 产物佐证 |
|---|---|---|
| 070202fa… 测试多Agent协作 / table-sop-complete / keyframes，2026-12-18 | 53m46s，失败 | Claude result 为 API 502，日志出现 25 turns；不能把网关故障算成纯创作策略问题。 |
| 同项目 keyframes 重试 | 41m47s，完成 | 15 镜、43 张 SVG、重新栅格化全部关键帧、五张联系表；失败重试和静态产物工作量均应纳入基准。 |
| 同项目 storyboard 三次 | 约 1s 失败、30m02s 失败、40m59s 完成 | 首次缺 @remotion/bundler；第二次超时/进程退出；完成轮日志显示模型结果在任务终止前约 5 分钟返回。 |
| 80ad5c61… 测试项目 / chaipian-remake / video-003-2 首次 plan | 3m03s，失败 | Agent 将 9 镜方案、21 段脚本写在 skills_producer/context/，根目录未收集，错误为方案缺少镜头草案。 |
| 同项目 plan 重试 | 8m36s，记录为 completed | agentDurationMs=436648（约 7m17s）；日志显示 NMT 截图到 s02 第 43/331 帧时取消，仍进入方案审核。两次 plan 的 sessionId 相同。 |

历史两项目 jobs 的 usage/renderDurationMs 字段均缺失。Claude 历史 result 日志还保留部分模型网关 usage，例如完成的关键帧轮 model_usage_since_last_result 报 inputTokens=180130、outputTokens=33478、cacheReadInputTokens=5687040；完成的首镜轮报告 inputTokens=223172、outputTokens=245721、cacheReadInputTokens=15451136。这里是网关报告口径和该结果事件内的计数，不代表完整项目的可比 token 总量。测试时应同时留存结构化原始 usage 和 Agent 调用次数，避免把 cacheReadInputTokens 当成未缓存输入或者重复相加。

video-003-2 工作区在初次检查时约 207 MiB（du 分配空间）：public 42 MiB、ai_runtime 67 MiB、Agent 自行生成的 preview 97 MiB、skills_producer 176 KiB，另有 HTML 九镜源码 44 KiB、根目录 JSON、player、缓存。preview/draft.mp4 已存在，平台 previews/ 和 output/ 为空，.studio/draft-report.json 将九镜登记为失败；当时的 studio-artifacts.json 未登记 Agent 的 draft.mp4。资源和会话并非都可删，影片依赖的 skills_producer/context/keyframes/a_054388d41fd3-2.jpg 已被 s03 声明引用，需保护。日志中的取消与 completed 不一致是实际故障。后续再次尝试 ffprobe 核验时发现整个 video-003-2 目录已不在 projects/，数据库记录仍在；本轮未操作项目产物目录。上述是初次检查的文件事实，MP4 的真实可解码性未核验。实施时若未恢复原工程，应从相同素材重新生成等价样本，不能声称复用原 MP4 测试成功。

video-001 / video-003 保存原始配音、逐字与逐句时序、图片、视频等素材；video-002 保存原生 Remotion 工程、SHOTBOOK、语义、anchors、beats、QA 静帧等。原生文档和检查记录存在真实 Skill 用途，按实际引用保留。.studio/native-integration、timeline-integration、smoke 下已有合成测试工程和真实渲染测试输出，属于测试数据；不作为正式 AI 创作效率证据。

### 2.3 提示词冲突和性能归因

- `skills/task-prompt.ts#stageContract/skillTaskPrompt` 叠加阶段契约，`creative-stage.ts` 再叠加预设 guidance、sharedToolsNote、interactionProtocol、参考、风格以及平台边界。Skill 自己已有阶段、素材和 QA 规则，平台再指定阶段的读取和输出造成重复。
- `material/prompt.ts#materialCreatePrompt` 要求根目录多份完整 JSON 与固定 NMT 镜头结构，并给复制 scaffold。`runMaterialPlanStage` 缺两个索引文件时强制追加一次 Agent 执行，即使 Agent 已正确完成其选定方式的作品。素材支路忽略显式 Skill 选择，且无 Skill 时仍默认制造大量上下文文件。
- `finishMaterialDraft` 依次收集、checkMaterialDraft、validateHtmlDraft、声音同步、renderDraftPreview、问题合并和保存；`runMaterialProduction` 再次检查、收集、渲染、混音和 QA；`runMaterialDraftUpdate` 在包含声音同步的 finish 后再同步声音。原生支路的 `ensureStoryboardKeyframes`、`preparePlanStyleFrames`、`runVisualQa` 也附在审核路径上。
- `IndexedArtifactAdapter#discover` 遍历大部分工作区并哈希每个文件，索引之外的 QA、Agent 生成的 preview、临时合成器等可能进入审批哈希；`verify` 再读取哈希。纯辅助文件的增加会造成无谓收集和导出失败。`normalize` 虽支持 native/timeline/comp/nmt，但无分镜 JSON 的原生工程和 MP4 仍不能直接收集。
- `apps/renderer/src/nmt.ts#renderHtml` 创建 player 后仍逐镜逐帧 seek、两次 animation frame 等待、截图、编码、串接、混音。取消在 draft.ts 被当作普通失败返回，saveMaterialPlanRevision 仍开启审核。NMT 分支先于 `reuseSkillPreview`，导致可复用 MP4 被跳过。
- `artifacts/renderer.ts#renderTimeline`、`renderer/src/legacy/renderer.ts#render` 把 Player 构建放在视频渲染内部。`index.ts` 的 /player 与 /media 依赖 findRevision，导出前才知道已登记版本；前端 CreativeAnalysis 与 ReviewWorkbench 又有 MP4/审批阶段的展示条件。实时预览能力存在，但未成为独立的交付通道。
- 原生路径已有 project.agentSession、Codex app-server thread resume、Claude --resume、失败保持 sessionId、comp 帧恢复、按镜 NMT 缓存等。重复推理的根因不是缺少记忆模块；是人为增加跨阶段轮次、重复上下文、以及未将已有作品作为终止条件。实际 token、API 等待、Skill 原生操作时间的贡献必须用受控回归再量化。

### 2.4 已安装 Skill 原生行为

注册由 config/adapters.json 和 config/registry.ts#loadRegistry 完成。skills/native.ts#NativeSkillAdapter 通过候选目录/环境变量定位 SKILL.md，describe/detect 计算版本、资源、工具与能力。各专用 adapter 只需提供真实能力及接入方法。

| 能力 | 原生要求与长期接入边界 |
|---|---|
| video-talkcraft | SKILL.md ④ SHOTBOOK、⑤-1 首镜先确认、⑤-2 Workbench、⑥⑦ 验收；使用其原生配音时序、动效卡和 Remotion 运行时，首镜确认映射真实人工交互一次。 |
| video-shotcraft | template/free/guided/单镜模式；free 模式原生不中途等待，guided 按产品简报、视觉方向、镜头映射等用户决策暂停。已有平台 interaction 支持通用问答，无须为每一种模式再建固定 Stage。 |
| table-video | SKILL.md 已有 S01–S06 / S07–S10 交接、state/HANDOFF、DESIGN 与静态确认；针对孤立动画明确无需初始化整个状态和 QA。MV 不重复其状态表和阶段产物；用真实交互映射设计确认和样片。table-sop-talkcraft-motion 可继续用选定动效卡资源。 |
| onetake | 原生参考研究、三个概念选择、节拍/连续承接、comp.html 的 __seek/__ready、原生 render.py、声音和交付检查。概念及节拍属于方案审核的原生内容；保留 4K60 final 与非商业许可信息。 |
| chaipian | 仓库 skills/chaipian/SKILL.md 与脚本提供原片、逐字稿、切点、截帧、镜头表、统计和总结；独立服务保留。引用已有拆片时读取其快照；没有拆片时直接创作，参考视频可按需分析。 |

特别要区分用户选择 Skill 之后由其自身引入的必要确认，与平台复制相同步骤的开销。省略 Skill 自己要求的首镜、设计确认或高质量验收会改变所选方法，其明确要求仍在适用范围中，由 Agent 执行并基于用户已授权范围消化。若用户追求完全自主或最快首版，可选择无 Skill 或自主模式。

## 三、方案比较

| 方案 | 实际改动 | 评价 |
|---|---|---|
| A. 在两条现有生产支路上持续松绑 | 精简 stageContract、materialCreatePrompt；调低采样；增加当前阶段的预览 | 可快速局部修补，仍有两套上下文和任务完成语义。过去 thin-platform、material 等设计已经多次走类似路线，material 支路最终又形成了新的固定产物与规则。 |
| B. 收敛现有创作入口，按作品类型接入 | 重写 runCreativeStage 作为唯一创作执行入口，合并已有提取/会话/预览/修复逻辑；保留已有 renderer/collector、审批、复用库 | 推荐。逐项复用现有模块，改动集中，能够消除阶段/上下文重复、允许任意输入组合；需处理历史审批、源文件哈希及早期预览的安全边界。 |
| C. 通用 Agent 终端 + 随意文件浏览 | 删除 controller 中大部分收集、审核和编排，由 Agent 自行运行 Skill/导出 | 对自由创作最省平台代码，代价为局部返修、可验证导出、渲染缓存、历史版本与资产复用的工程能力难以保持。 |

采用 B。A 的局部修复可作为第一阶段止血和对照实验，不能成为长期保留的双执行入口；C 的自由交互思想由统一执行器承接。

## 四、目标执行链及数据边界

保留 Workflow 门面、runJob、Store、JobWorker、AgentAdapter.execute 及 ArtifactAdapter/RendererAdapter。复用已有 Stage 字符串承载用户审核和历史数据，不另建创作工作流；新任务的 plan、production、用户主动修订和问答均派给同一个函数。现有 storyboard 阶段用于确有必要的首镜审批；keyframes 对历史项目兼容，不再由新项目自动产生。

```mermaid
flowchart TD
 U[用户需求、素材、可选 Skill / 参考 / 组件 / 案例] --> J[现有项目与 Job 队列]
 J --> E[统一 runCreativeStage]
 E --> A[注册的真实 Agent / 连续会话]
 A --> W[共享项目工作目录]
 W --> P[识别实际可播放产物]
 P --> V[实时预览、原生 Player 或已有视频]
 A --> X[摘要、必要人工交互或本轮结束]
 X --> C[收集实际作品和客观检查]
 C --> G[已有方案/必要首镜/成片审批]
 G -->|继续或返修| J
 G -->|批准成片并导出| R[已有渲染器与 FFmpeg]
 R --> D[output/final.mp4]
 C -. 按需或交付后 .-> L[已有资产、动效和案例库]
```

### 4.1 项目配置与上下文

- `workflow/project-ops.ts#create` 把新项目的有效配置收敛到一个 config.creation（agent、model、artifact、skillIds 可空数组、可选 renderTarget），保留 preset 为创建时的便捷组合标签。继续读取历史 config.plan 等并归一化为当前 job 配置；已有分阶段显式覆盖的历史任务按原覆盖读取。未知执行器/产物 adapter 属于配置错误，选择的 Skill 不可用时提示并允许用户移除或替换，未选择 Skill 时可直接运行。
- 首要 Skill 为方法来源，其余明确选择的 Skill 作为可读工具或参考能力。不同 Skill 的完整流程不自动叠加；用户请求同时适用方法时由 Agent 根据任务决定适用范围。保留主 Skill 的版本、fingerprint、许可证、mode 与参考快照。现成配方兼容性提示只影响该配方可用性。
- `routes/create-project.ts#createProjectInput` 与 `CreateProject.tsx` 取消参考选择受 preset 控制；字段继续复用 referenceBreakdownId/referenceVideoId，已提供拆片冻结为快照。允许没有参考、没有 Skill、没有风格、没有预设方法；保留已选组合的历史 ID 兼容。
- 将 `creative-stage.ts` 与 `material/agent.ts#runMaterialAgent` 的共同上下文准备合并至 creative-stage 内的一个函数（拟名 prepareCreativeContext）。读取用户 brief、实际素材路径、当前文件/最后有效版本、已批准的决定、传入的最新反馈及回答、所选 Skill 入口和资源、可选样片/拆片/风格、动效和音效库的共享索引路径、可用工具。完整可选清单存在时只引用实际路径，避免将其序列化到每条提示中。
- `assets/analyzer.ts#analyzeAssets` 保留客观元信息。改为按素材指纹缓存/增量；快速登记文件及已有时间戳，媒体探测和有用截帧按需执行。非必要扫描失败不阻塞模型启动；对用户明确提供或作品实际引用的关键文件确认可读。用现有 prepareAgentAssets 只复制变更素材一次，删除 job-runner 和素材 Agent 重复调用。
- `breakdown/study.ts#prepareProjectReference/runReferenceStudy` 改成按 referenceSource 指纹缓存结果。完整 Whisper、cuts、frames、sheet 按请求与需要执行，避免每轮创作同步重复等待。已有 breakdown 快照直接注入，无参考不预创建 reference 目录；用户要求借鉴结构/节奏且资料未完成时，将原始参考及可用部分交给 Agent，必要时由其调用工具完成。独立拆片服务继续由原本接口执行。
- `context.ts` 继续解析旧 context/runtime 路径。新任务沿用当前任务上下文的一个 task.json（字段引用真实路径），无实际读者的空 JSON/示例不生成。共享工具在仓库脚本/已配置 Skill 的真实只读路径直接使用；若某 Skill/脚本依赖项目相对路径，按需保持兼容副本。避免为了改目录而迁移所有历史项目。

### 4.2 执行器

`runJob` 负责单任务领取、取消、日志、恢复和生命周期。`runCreativeStage(ctx,project,job,projectDir,cwd,metaDir,onLog)` 作为统一执行函数，目标调用顺序如下。

1. 按 job 当前用户授权范围校验真实审批，只有 plan/探索性样例可在方案审批前进行，正式 production/已有作品修改依相应审批规则；重试同一授权范围。确定选择的 Agent/Skill、当前版本、用户请求。
2. prepareCreativeContext 准备一次统一上下文。收到新反馈只追加本轮反馈和变化信息；Agent session 按 project + agent + model + 方法配置（Skill IDs / 版本）复用；同一方法且工程可续接时继续原 session，切换模型/方法或 session 不可恢复时用当前工作区 + 已确认决定启动新 session。兼容现存 project.agentSession 的 skill 字段。默认一次 Agent 执行完成当前授权目标，用户交互是自然暂停点。
3. 启动现有 watchLiveWorkbench，并在 Agent 进行过程中探测、验证、发布当前可播放作品（§五）。观察失败仅影响该候选，保留最后可播版本。
4. 调用一个共用调用块（拟名 executeCreativeAgent，放 creative-stage 内，现有 AgentAdapter 不加新强制接口）负责 task/prompt、agent.execute、onSession、activity、usage、错误续跑、取消和消息收录。fresh prompt 与 resume prompt 使用相同事实边界，resume 只附新增信息与上下文路径。
5. 结果优先收集实际可用产物，然后 ingest 可选脚本、方案、反馈、素材。按当前授权保存计划摘要、可播放候选或正式成片 revision，写数据库中真实的审批和质量状态。Agent 的 summary 或返回成功本身不证明作品可用。Agent 需要真实用户决定时走原 pauseForInteraction / answerInteraction；只在确有必要时停止。
6. 对没有有效作品且本轮目标要求作品的情况，提供针对实际错误的最多一次自动续接（非取消、非待用户授权、同 session、未超资源预算）。保存错误和最后有效作品后进入失败/可重试状态，不以缺少可选 JSON 为理由重跑。已有有效作品且只有非关键缺口时交给用户，没有脱离实际输出的自审循环。

方案任务的终点是用户可审核的真实决定；用户批准后继续相同 session，若原生方法需要样片确认通过后再做其他镜头；无条件继续执行完当前授权。若方案已有符合全部用户要求的探索性作品，正式制作任务只完成客观验收及版本登记即可，必要修改才调用 Agent。正式完成的条件是设计内容和实现符合已批准范围、各实际引用可解析且有可用完整预览或视频，不能以凑齐所有计划文件作完成判断。

`workflow/prompts.ts` 保留简短事实来源与任务写边界，改成适用于无 Skill 的通用表述。`skills/shared-tools.ts#sharedToolsNote` 与 `materialToolsNote` 合并，只列实际已提供的资源。保留 interactionProtocol。提示词按固定三类信息组成，包括用户目标和本轮授权、实际可用资源与 Skill 入口、完成后可播放作品的登记方式及技术边界。删除平台逐镜规划步骤、固定脚本格式、重复视觉风格/参考约束；只有选择了具体 NMT/timeline/comp/native 渲染目标时附对应最小真实运行协议。真实配音原文/时间由平台保证用户未授权的修改不改变源数据，未提供配音不强制 TTS、声音事件表或 audio-review。

### 4.3 审批、修订和任务状态

- `workflow/flow.ts#flowFor` 优先读取创建时固化的 project.flow；无该字段的旧项目按旧 preset 默认流或历史 checkpoints 还原。新项目默认 ['plan','production']；明确必要首镜项目 ['plan','storyboard','production']。原有 keyframes 不作为新项目固定步骤。Skill 额外决策走 interaction，不能将普通 interaction 回答冒充平台方案或成片审批。
- 原生 Skill 确认和平台审核的合并以同一份对象、相同范围、同一 revisionHash 为条件。若 Agent 的 interaction 明确要求用户审核当前完整方案或首镜，并且相应决定或样片已被收集为可审核版本，`pauseForInteraction` 登记 checkpoint 对应的 interactionId 和 expectedHash，前端只展示一个确认动作。原 `approve` 在同一次事务中绑定哈希、写真实用户答复、关闭该 interaction 与旧 waiting job，再入队下一授权范围的原 session，带回用户答案；拒绝/返修保留同一范围。普通风格选择、OneTake 三个概念选择时尚未完成的节拍表、未完成的设计确认等只属于原生 interaction；后续完整方案仍需要一次审批。Agent 单方面报告「用户确认」不算审批。
- `project-ops.ts#start/approve/revise/replan/retry/postMessage/postScriptParagraph/submitDraftFeedback/answerInteraction` 始终使用统一创作执行函数处理创作意图。保持原 API 路径和审批字面 ID，start 直接 enqueue plan，无强制 analysis job；approve 按固化 flow 推进；用户主动素材分析、拆片、音频校准、预览刷新、导出仍可独立运行。局部修订传 sceneId、指令、附件、作用范围、目标版本，而不是按不同预设排不同 Agent 流程。
- `workflow/production.ts#assertProductionGate`、`interaction.ts#openCheckpoint/requireCheckpoint`、`domain.ts#invalidateApprovals` 与 `project-ops.ts#invalidate` 收敛为一套审批事实。checkpoint 只绑定用户实际批准的 revision 和哈希。计划哈希绑定 brief、已确认素材/参考和 Skill 版本、已确认的计划决定/脚本；预览是否存在本身不改变方案决定。成片 hash 绑定实际实现和渲染输入（§六）。审批和 revision 晋升放同一 Store 事务，拒绝 stale expectedHash、运行中的变更及待验证版本。对没有可导出路径的普通 HTML 给用户早期演示；视频创作任务不能将它晋升为可审批的正式成片。最终交付必须有可验证导出能力（实际引擎输入/声明导出方法）或满足目标规格的现成媒体；若用户明确只要求网页动画演示，可标记预览交付完成且不排高清 export。成片审查前的客观检查和 UI 均体现这一区别。
- 方向、已确认需求、素材、真实已批准台词/时序变化则使 plan 及下游审批失效。仅修改既定方向内的动画实现或声音，本次修改前失效受影响成片审批（首镜基线变更则连同首镜及下游失效），保存旧预览为历史；批准过的方案仍可作为约束。边界不清或内容变化影响方案时回 PLAN_REVIEW。去掉素材路径一律失效 plan 的特殊逻辑。恢复旧版本也要重新验证并重新审查受影响内容。
- 运行中或用户取消：关闭 watcher 和渲染进程，记录 cancelled，保留最后有效候选和以前的审核版本。失败：保留工作区、session 及已有版本，区分未产生可用产物与预览/渲染失败。job-runner 和 Store 启动恢复负责已有队列条目，在写入/恢复前确认项目当前任务与版本仍匹配；不得误标 completed、自动通过或从取消继续排下游。
- 修复 `routes/projects.ts` plan/approve 转发确认参数的遗漏（旧初稿 confirmRenderIssues）；新方案审批对未完成整片预览仅展示真实状态，客观不可用候选不能作为正式成片通过。素材缺口仍可被用户明确知悉，不凭系统猜测作假。

## 五、独立预览是首要工程改动

预览与正式版本不同步是当前核心阻塞。复用现有 player/媒体接口、项目变化 SSE（routes/projects.ts）、liveWorkbench 和 Workbench Player；增加可选 job.livePreview 元数据（kind、入口、内容指纹、实际时长/可播区间、覆盖范围、验证状态、发布时间）。不增加数据库表。浏览器播放的 process 中或局部候选独立于 revision，审批仍仅针对 revision；job 完成时可把候选晋升为对应的审核版本。

### 5.1 预览发现与发布

将 `watchLiveWorkbench` 的原有生命周期与现有 QA watcher 的观察方式复用，在 creative-stage 中启动 `artifacts/workspace.ts#watchCreativePreview`（拟新增，旧 QA 图片 watcher 不被作为预览前置）。对显式索引、原生已知入口、已生成的视频候选做节流检测，优先使用 Agent 明确登记的入口；普通 HTML/MP4 候选存在歧义时由 Agent 一次明确入口，不根据文件名将素材或模板视为作品。运行时只在依赖稳定/文件写完并客观探测通过后登记。失败保持上一有效版本；不要每次保存就扫描所有大文件或启动整段渲染。首个入口或最小可播片段出现时即可打开发现机制。任务结束后再执行一次最终探测。

| 产物 | 首次可播路径 | 完整导出路径 |
|---|---|---|
| 普通 HTML/CSS/JS | 安全工作区 Web 入口直接播放，遵循作品原生播放/暂停方式；无寻址 API 时可作为实时样例 | 若已存在合规 MP4，按视频导出；否则正式交付需要可复现的 engine-specific seek 或原生导出方法/工程，由 Agent 选择并提供实际作品 |
| NMT HTML | 从 renderHtml 中分离 buildHtmlPlayer；正常 seek 一次检查 ready、renderAt、页面错误，支持直接播放已就绪片段，保留原生音频或单独混音 | renderHtml、镜头缓存、音轨合成与分段重渲。普通预览不需要全帧截图；真正导出按用户质量配置选择采样 |
| OneTake comp | 用同类 HTML 播放壳调用 __ready、__seek；原生 mix WAV 独立播放。必要时低成本单采样短 MP4，已有 Skill 预览可接入 | 原样复用 renderComp + 原生 render.py 的 final 参数及 comp-resume；高成本模糊采样只影响明确请求的渲染 |
| 原生 Remotion | 从 legacy/renderer.ts#render 提取现有 Player 构建块，有 componentModule 则 esbuild Player；已有原生 Workbench 直接预览；必要时实际 Remotion 合成短片或已有 MP4 | 原生 renderer render，真实 composition metadata。无组件入口时可实际选择已登记 composition；不可播放时报告真实错误 |
| 共享 timeline | 直接 buildTimelinePlayer，复用共享 bundle 和实际 timeline 数据；仅分镜导出的占位模型不算影片 | renderTimeline、真实时间轴及组件注册表 |
| 已有 MP4/WebM | 先 safeFile、ffprobe、少量解码，复用媒体 Range 服务；包含内容指纹和实际覆盖区间 | 如果视频满足用户导出规格，基于批准的源文件复用/封装；低清视频缺高清源时明确无法高清导出，不伪造高清 |

NMT 的 buildHtmlPlayer 现在固定 player/audio.m4a（由完整渲染后提取）。预览先独立使用实际 narration/audioTracks、compAudio 或现有混音，FFmpeg 音频合成按需续做，不等待视觉逐帧；处理静音和多轨，标记音轨未就绪。保持 renderAt 的局部/全局时间原点与实际 fps 一致，播放器的帧间寻址需要验证，不从旧 mixed 文件误播声音。OneTake 实测 template 定义 __ready/__seek，调用它们即可做浏览器实时展示；切勿将其连续合成伪造成多个独立镜头进行局部重渲。

`artifacts/renderer.ts#render` 中把已生成 MP4 的可复用性判断移到引擎分支之前（包括 NMT）。`reuseSkillPreview` 用本次源码/素材清单、预览登记关联指纹、mtime、媒体参数与实际时长检查；仅有文件名不足以宣称匹配。早期未关联的视频可视为候选；要晋升成正式的同源审核版本，需一致性核验。已有低清预览可直接展示，高清渲染按需使用真实源。

### 5.2 安全与历史版本

当前 /player 依赖 findRevision，NMT 以工作区为文件根；同源 iframe 具有 allow-scripts/allow-same-origin，代码可尝试访问平台 API，同时当前路径范围理论上可触及 ai_runtime 等目录。改造必须继续限制 Agent 不可写审批及 DB，并保护展示服务：

- 在 `index.ts` / `renderer/src/nmt.ts#serveHtmlProject` 复用本地 HTTP 文件服务，为 Agent HTML/脚本提供独立于控制 API 的 loopback origin。复用原 player 壳及 postMessage 的有限播放指令，壳与项目 iframe 可在同一隔离预览 origin 工作，工作台跨源只接收声明的播放状态。实施时限制预览网页访问控制端口的跨源请求，包括拒绝修改类接口的非工作台 Origin、隔离 iframe 的导航/弹窗能力。预览只服务规范化的作品源及其本地素材/依赖，safeFile 检查穿越和真实符号链接目标，排除 auth、DB、日志、审批与工具运行目录，避免将未信任脚本在工作台 origin 直接运行。
- 实时预览与版本使用同一 /player 与 /media API 的业务语义，在入口分流到隔离的播放器地址；视频仍可走现有 Range 服务。routes/projects.ts#publicProject 与 SSE revision token 增加当前 job 的可播放状态，历史版本只能读取历史真实可用媒体或可恢复的源码。
- 工作区持续写入时的候选属于 live，不能宣称是不可变的审定版本。发布候选的识别指纹、ID 与路径绑定本 job。对只有源码的候选，以已验证的渲染输入清单为范围冻结必要依赖的实际内容（含生成素材、相对路径和真实入口），保留最新一份可回播的源预览在现有 player/版本缓存目录，可按内容指纹复用未改变的文件；只有新候选验证完成才替换旧候选引用。无需每次文件变化全量复制工程。审批版本在任务结束后校验真实完整依赖，并留存可复现批准作品的输入快照或已经核验的成片媒体；正在修改时老版本为历史，旧已生成 MP4 保持不可变。复用 reviewMutableFiles/saveVersionChanges/restoreSceneVersionFiles 保存源码差异与媒体版本，历史实时播放器在源码未恢复时不可显示成旧版；历史版本确实缺失文件时明确提示。
- 不将 runtime 状态、共享库缓存、调试目录开放给浏览器。Agent 的隔离工作目录、写限、controller 访问限制继续由 agents/sandbox.ts 执行；对原生 Remotion 构建执行的工程配置/代码沿用任务级沙箱运行工具，进程可取消。新增预览进程随项目/任务生命周期关闭，已完成的作品可按需重开。保留一个最后有效的预览版本，即使新任务停止或失败。

## 六、产物契约和验收做减法

### 6.1 按实际引擎确定必要信息

沿用 `studio-artifacts.json` 作为必要时的轻量入口索引，沿用现有 native/comp/nmt/timeline 字段和 legacy artifact.json。能确定唯一真实入口时由平台生成标准化内存 manifest，写入数据库 revision；Agent 不用额外复制相同信息。无法可靠识别时仅提供入口、引擎所需参数和依赖引用，字段按实际产物需要。支持 preview-only video，保持同样的 collector/renderer 两个接口。普通实时 HTML 的预览类型可独立于 engine，无最终渲染协议时标示当前只能预览。

修改 `IndexedArtifactAdapter#discover/normalize/collect/verify`：

- 优先读显式索引，再识别经验证的标准原生入口、真实 timeline、明确 Agent 提供的媒体；无需 story-only 工程就自动生成结构占位。对确实需要镜头映射的用户界面，可由 composition metadata / MP4 ffprobe / 明确实现参数生成内存中的单一场景或分镜索引，标注来源。无镜头表时保留整片时间范围，不能虚构叙事或把视频拆成任意镜头。
- 分镜对使用共享时间轴/每镜缓存/多镜头编辑者仍具有实际工程意义，能从原生 shots/timeline 读取时复用，不要求再造 storyboard；NMT 可仅有单入口且全局时间，逐镜入口和显式依赖作为可选优化。输出时间、画幅、帧率由实际实现或用户配置明确取得，容忍元数据提示但真实运行无效时不能通过。
- 把 `Discover` 的全工作区扫描换成按入口和实际渲染依赖收集，保留 native 目录中的必要源码/配置及素材和传递依赖，重用 NMT 请求实际资源记录、timeline 直接引用、原生工程构建依赖。保守收集无法精确解析的源目录而非猜测；检查实际引用越界，校验文件内容变化。排除日志、缓存、没被引用的截图证据等，不按名称删除可能被引用的文件。
- source/inputs digest 与 playable preview digest 分别记录在现有 revision/manifest 元数据；批准成片哈希绑定源、使用的素材、引擎及执行参数（含依赖版本）、已审媒体/可复现播放入口。导出前重新核验当前实际依赖及已审内容；若只复用现成视频则绑定其 sha256 与真实规格。更新预览 cache 不改变已批准输入的哈希，实际画面或音频变化必须重新审批。新 revision 登记 hashVersion，既有无此字段的批准版本使用原哈希算法和原 manifest 验证（例如 Workflow.fingerprint 的 hash({a:artifact,files:manifest.artifacts})），Workbench 独立旧哈希也保持原逻辑；当前旧批准版本的 hash/approvedHash 保持原值，实际缺失或变更才要求重新审核。只有新审核 revision 使用新算法。不可在启动迁移中重算或覆盖真实已有审批。

### 6.2 文件清单

| 文件/目录 | 现有真实消费者 | 改造决定 |
|---|---|---|
| public/assets/ | prepareAgentAssets、原生 Skill、renderer、项目素材 | 保留有用的用户/已确认素材，按变化复制；不得擅删或修改原上传。 |
| creative-plan.json / .studio/creative-plan.full.json / context/creative-plan.json | readPlanFile、writePlanFiles、计划 UI、审批、重复 task 注入 | 计划决定存 revision.plan；可来自真实 Agent 摘要或原生计划。用户/Skill 需要时生成或读取原生文件，取消三份默认镜像。方案审批需要可理解的决定及真 hash，非强制逐镜 JSON。|
| creative-script.json | script-ops、段落编辑、真实口播 | 可选，仅有脚本或用户编辑时保存；保留 mergeLockedNarration 和旧格式。 |
| storyboard.json / context/approved-storyboard.json | collector、review desk、timeline、按镜渲染 | 按引擎/能力采用，旧版兼容；取消为展示审批而强制再写。 |
| studio-artifacts.json / artifact.json / timeline.json | collector / 实际共享渲染 | 保留必要索引或实际时间轴，识别明确入口时不用人为 sidecar。 |
| sound-plan.json、audio/sfx-index.json、audio/sfx/ | material/sfx、sound-events、audio-mix | 仅实际使用音效或需要 cue 时存在，保留来源、授权与去重。已有音轨可直接使用。 |
| audio/mix.wav、mix-manifest.json、sound-review.json | material/production、audio-review | 用户选择声音校准或实际复用混音时生成，音轨存在和通用质量由 ffprobe 快速检查。 |
| draft-issues.json / draft-qa.json / qa-report.json、.studio/draft-report.json、draft-update-report.json | material/draft、qa、审核页 | 可选辅助记录，必要错误/警告在 revision 内保存；取消作为固定创作交付的要求，不重复磁盘副本。旧报告仍可读。 |
| .studio/manifest.json、render-manifest.json、storyboard.json | runner、审核/恢复元数据 | 新任务以 Store revision 和 job.renderCheckpoint 为事实来源，实际恢复需要再写检查点。既有文件保持兼容。 |
| skills_producer/context/task.json | Agent 上下文 | 保留一份精简真实任务说明，按本轮更新。非纯复制上下文不作为作品交付或验收。 |
| context/{asset-manifest,motion-registry,library-index,sound-library,sound-tools,asset-finder}.json | Agent 查找资源、UI/资源工具 | 必要的清单按需求生成、共享只读索引按路径访问。取消空注册表和反复复制；兼容真正引用它们的旧工程。 |
| context/{asset-finder.mjs,page-capture.mjs,check-material-draft.mjs,sfx-source.py,scaffold/} | Agent 可执行帮助工具 | 提供真实只读入口，按需调用。scaffold 留在仓库供主动选用；取消自动复制演示。检查工具复用实际 collector/renderer 协议。 |
| context/keyframes/、reference/、reference-breakdown/、style/ | 素材选择与研究，可能被影片直接引用 | 按需、指纹缓存，保护依赖。已引用的数据逐步迁入项目真实素材目录需重写引用并重新核验，禁止批量删除。 |
| SHOTBOOK、DESIGN、HANDOFF、state、beats、anchors、shots、原生 QA/QA 静帧 | 对应 Skill 原生实现和续接 | 用户选择该 Skill 后按其原生需求保留，无 Skill 任务不默认生成。 |
| ai_runtime/agent-transcript.log、codex-state、claude-state、isolation.sb | Agent 会话恢复/运行隔离 | 保留必要 CLI 状态并隔离展示。认证配置只在运行期间供 CLI 使用；任务结束处理 per-run 认证副本（续跑按需重新种入）；按保留策略清理可再生缓存，禁止删除仍需续接的 session。日志避免大二进制数据。 |
| .runtime/nmt、ai_runtime/comp-render、player、.studio-render/.studio-tmp/.studio-home/.studio-cache | 缓存、恢复、播放器和渲染 scratch | 保留最近有效/活动缓存和所需恢复帧；job 结束回收无用临时目录，预览以可重建或发布版本缓存为准。 |
| preview/、previews/、review/versions/、output/final.mp4 | Agent 预览、平台审核、版本、导出 | 先识别并复用真实可用媒体，再按引用清理重复中间视频；批准或历史版本、最后有效作品保留。只将批准后的正式产物登记为 final。 |

### 6.3 客观检查与视觉检查

保留 `safeFile`、实际引擎运行/构建探测、`validateVideo`、`validateMediaPlan` 的路径和客观媒体参数、真实音轨/源素材引用、内容哈希。兼容已有 validateCreativePlan/validateScript 等校验在用户编辑这些数据时有效。

将 `material/check.ts#checkMaterialDraft` 改成根据实际 manifest 分支的诊断或移除重复代码，把仍需的真实 HTML API 检查交给 renderer；纯正则判定 renderAt（可能定义在 shared.js）只可作为提示。缺少脚本、素材规划草案、辅助问题清单、设计图、声音事件表不能单独阻止可用作品发布。

`runVisualQa` 是 FFprobe/FFmpeg 抽帧、冻结和黑场检测，并非 AI 视觉审查。保留为按需诊断，正式交付的基础检查聚焦真实参数与可解码性，允许在不阻碍首播的后台进行可选检查。取消 `watchQaImages` 的默认全目录轮询和原图原地缩小行为，必要时生成独立缩略图并保留引用的真实源图。Skill 自带检查继续在明确适用任务执行，避免平台重复同套检查。AI 视觉检查由 Agent 或用户按需触发，约定有限检查范围和返回可播放作品的退出点。平台不因「模型说全部通过」认定完成。日志明确未执行、告警、失败与实际通过。

## 七、模块级改造与保留

路径均相对仓库根目录。新方法的命名可在实施时调整，不新增多层 service。

| 文件/函数 | 行动 |
|---|---|
| apps/server/src/workflow/machine.ts#Workflow | 保留门面与依赖注入；editorFor 按实际选择的 Skill/已登记编辑器定位，兼容旧 config.production.skill；fingerprint 按 revision.hashVersion 验证，保留旧验证路径。删除已合并的临时委托，保留路由方法与版本功能。 |
| workflow/job-runner.ts#runJob、jobs/worker.ts、database/store.ts | 保留队列/Store/取消/恢复，修复取消吞掉、等待恢复、状态写入；准备素材和观察器一次；新 project.config.creation/job.livePreview 是 JSON 字段，无 SQL 表迁移。 |
| workflow/creative-stage.ts#runCreativeStage | 从现有两条创作支路归并统一 Agent 调用和结果处理，调用 prepareCreativeContext、executeCreativeAgent、统一收集与预览。替换阶段专属提示、固定 keyframes→storyboard 和强制渲染逻辑。 |
| workflow/project-ops.ts、flow.ts、domain.ts、production.ts、interaction.ts、transitions.ts、phase-status.ts | 按 §4 审批和配置迁移。删除 isMaterialPreset 分支与 keyframes 自动入队；合并 invalidate 逻辑；旧 job/flow 兼容映射，无新项目长期走旧执行器。 |
| material/agent.ts、prompt.ts、stage.ts、draft.ts、production.ts、update.ts | 提取可复用部分后删除 stage/agent/prompt/update 的平行执行实现及 finishMaterialDraft/runMaterialProduction 固定阶段收尾。保留 autoNarrationTrack、readDraftIssues 兼容读取、每镜变化检测、音轨同步等实际能力，迁入对应现有 artifacts/sound/workflow 模块；删除无实际引用函数后再删除空文件。与统一入口同批删除（§九第 2 批），不单独留到后续批次。 |
| material/check.ts、quality.ts、qa.ts、sfx.ts、audio-review.ts、routes/material-sfx.ts | check/quality 由实际引擎决定；保留工具 CLI 兼容适配、音效池、混音以及用户显式音频校准。audio-review 如需 Agent 调用共用 executeCreativeAgent；QA/问题清单按需，不创建固定文件。projectMaterialSfxRoutes 的 cue/replace 去掉 isMaterialPreset 特判，按实际受影响作品版本失效审批、标记需更新混音及预览；沿用确认共享音效替换影响范围。 |
| workflow/stage-handlers.ts#runConversationStage | 由统一创作函数处理对话、脚本、作品改动及反馈；去掉独立 prompt/session/ingest 后直接 completed 的路径，保持普通对话不要求重新制作。 |
| workflow/review-repair.ts#runReviewRepair；review-notes.ts；revisions.ts | 保留审片意见、圈注、素材/卡片选择、版本记录与回滚；返修前后由统一执行、收集与变化检测处理。saveVersionChanges/restoreSceneVersionFiles 继续用于局部源码版本；修改真正影响的镜头，默认不再全片重渲；全局共享文件变化保守扩大受影响范围；comp 整体更新。 |
| workflow/workbench-apply.ts、editors/talkcraft.ts、editors/shotcraft.ts、editors/workbench-manifest.ts | 保留原生实时编辑器及回传，对需要 Agent 应用 override 的任务复用共用执行函数并带真实编辑差异；保存版本/重新审核，直接 editor-preview 任务仍是工程操作。runWorkbenchApply 与 runEditorPreviewStage 现有 isApproved(project,'storyboard') 改由项目固化 flow 判断是否需要该闸。 |
| workflow/script-ops.ts / script.ts / guards.ts / delivery.ts | 保留真实配音锁定、可选脚本编辑、审核与版本校验；去掉缺脚本、计划镜头数、阅读证据作为必交付条件；准确区分变更实际影响。 |
| workflow/context.ts、runtime-workspace.ts、cleanup.ts、hygiene.ts、lifecycle.ts | 路径统一、按需生成、生命周期回收；保护已引用素材、审核历史和可续会话。清理脚本只做可再生且无引用对象；迁移旧路径不批量删工程。 |
| skills/presets.ts、capability-planner.ts、native.ts、registry.ts、detect.ts、modes.ts、task-prompt.ts、shared-tools.ts | preset 变成选择组合及可选审批配置；保留 SKILL.md 真实定位和 manifest/version/capability/modes，能力检测改为按需和缓存；删除 MV 重复阶段指导及 fixed NMT；prepareTask/prepareResumeTask 收敛至真实 Skill 入口及适用模式、统一提示。 |
| skills/{talkcraft,shotcraft,table-video,onetake}.ts、config/adapters.json、config/registry.ts | 保留 adapter、原生工具、工作台、配方、compRenderer 和授权信息；专有 prepareTask 中的 MV 重复流程删除，复用通用协议；新通用入口不引用专有 Skill 名称，仅查询能力注册。 |
| agents/{codex-runner,codex-session,codex-app-server,claude-runner,process,sandbox,activity-store,final-json,reads}.ts | 保留真实 CLI/app-server、计量、隔离、续接和工具解析；资源模式只由显式上下文/用户选择决定，不按内置预设裁掉插件；启动准备同一 session 时只更新变化配置。Codex/Claude 各自保护会话，移除重复能力探测；统一记录每次调用、原始 usage、时间和取消。 |
| assets/analyzer.ts、assets/providers/*、workflow/materials.ts、found-assets.ts、material-strategy.ts | 保留素材源、事实与许可、用户补充素材、可选检索；按指纹准备并让策略成为可选用户决定，不增加固定弹窗。 |
| breakdown/{service,study,reference}.ts、routes/breakdowns.ts、skills/chaipian | 独立拆片保持；统一创作引用上下文且按需处理原片，既有快照内容与来源保持。 |
| artifacts/{collector,renderer,timeline,nmt-cache,comp-resume,audio-mix,workspace,style-frames,style-options,qa-images}.ts | 按 §五、六修改收集、首播和缓存；保留原生兼容、时轴编译、按镜哈希、comp 续渲、音频合成。样式图与图片证据工具改按需。 |
| apps/renderer/src/{nmt,engine,legacy/renderer,legacy/player-entry,TimelineVideo,index}.ts(x) | 复用即时 Player 与真实渲染；分离 build player/实际截图，补 OneTake seek 预览，NMT 缓存 key 绑定质量和真实依赖。普通预览低成本，最终渲染保持现有引擎。 |
| packages/shared/src/{types,contracts,skills,assets,activity,sound,timeline}.ts | 保留协议兼容；VideoTask 带可选 skillIds，AgentResult 保留真实 usage；manifest 允许可选分镜与 native 元数据/preview-only media，RenderManifest 补实际作品数据/覆盖范围。避免用假字段满足 validateArtifact。 |
| apps/server/src/index.ts、routes/{projects,create-project}.ts | 保留现有 API、SSE 及媒体服务；接入统一 config、livePreview、隔离预览、审批哈希/版本；不加每个 Skill 独立 API。 |
| apps/web/src/pages/{CreateProject,CreativeAnalysis,ProjectReview}.tsx、components/{ProjectProgress,ReviewWorkbench,AgentActivity,AgentConversation,CreativeScript,AssetNeeds,CapabilityPanel}.tsx、main.tsx、api/client.ts | 可选输入组合与阶段无关；项目页先展示最新可播候选（包括正在运行、待审核、失败及历史）、真进度与审批状态；可选计划/脚本/分镜/检查记录在存在时显示，保留时间轴、圈注、返修和版本操作。已有工程可直接继续修改。避免把 Skill 未执行内部 phase 自动显示 done。 |
| packages/{motion-library,timeline-engine,themes,media-utils}、schemas/timeline.schema.json | 保留现有组件、参数和共享渲染协议，不重写抽象；按现有入口复用，新增组件通过测试后以参数和名称公开。 |
| library/{manager,cache,copy}.ts、routes/library.ts、styles/library.ts、workflow/motion-cards.ts、artifacts/motion-registry.ts、web/pages/{Library,Assets,Breakdown}.tsx | 保留素材管理、来源、去重、动效、案例、风格；按 §八修改经验沉淀时机和引用方式。 |
| AGENTS.md、README.md、docs/workflow-modules.md、docs/render-engine.md | 更新默认审核约定、统一入口、预览及精简契约。旧设计文档保留为历史，指明本设计取代的范围。 |

## 八、创作经验复用

既有能力已有足够基础：`LibraryManager#ingestFile/indexEntries/update/ingestWorkspace` 支持内容去重、来源、候选/已批准/拒绝状态及标签，`library/cache.ts#absorbStageIntoLibrary` 可收录素材、字体和媒体衍生项，`styles/library.ts` 提供整片风格库，`breakdown/reference.ts` 提供快照，`motion-cards.ts#motionLibraryFor`、`motion-registry.ts#motionRegistry` 以及 packages/motion-library 已实现可复用组件/配方查找。

1. 取消创作每一阶段终止前的全库刷新、栅格化、缩略图和自动收录，先登记真实作品。将已有 ingest/refresh 作为明确的入库操作或项目已交审后的后台维护复用已有队列（单一工程任务，可取消，任何失败只记录）；缓存共享 index，不每次复制。
2. 用户确认有用的镜头、最终作品、视觉案例、素材或动画后，通过现有 LibraryManager 导入素材或保存可复用案例引用，使用其 status/source/tags/metadata，关联 projectId、revisionHash、实际预览、必要的源码/原生路径、参数以及使用许可。适合跨项目复用的组件参数和配方需要能在目标引擎真实运行。案例中的实际源/媒体指纹变化后提示更新，不把失效文件当成可用。
3. 项目现有 feedback/messages/review.notes/version 记录足以归纳偏好，选择用户明确认可的修改作为可选参考。新建项目可选取已认可案例，传真实条目与用户选择的偏好，避免将某项目一次修改自动推广成全局创作规范。允许 Agent 参考过去作品，默认不全量注入历史日志。
4. 遵循项目规范，优先查本地组件/配方注册表，已有适配组件使用名称和参数。确实缺合适组件时 Agent 可在当前工作区实现新动效；用户视频先引用该实现完成创作，新组件成为候选。经独立测试、许可核验及入库确认后，由授权的工程维护者加入公共组件库与注册表。AI 创作任务本身仅写工作区，不能修改平台库代码或数据库。公共组件与原生 Skill 卡片区分引擎，不能把其他不兼容引擎的 ID 伪称已使用。

## 九、按风险递增的实施顺序

每批在工作区现有改动基础上增量完成，保留未提交的用户工作；各步骤不修改历史真实审批。准备隔离对照工作区和输入快照，记录原始基线与测试配置。

**体量约束：** 以当前工作树为基线（`apps/server/src` 约 12,500 行 / 110 文件，`apps/web/src` 约 4,000 行，`apps/renderer` 与 `packages` 约 2,550 行，`test/` 约 7,150 行 / 54 文件）。每批开始前列出本批拟修改、删除、新增的文件与行数，结束时报实际值。统一机制上线后，同一批次内必须删除它替换的旧入口与特判，不允许「先加新层、旧层下批删」；只允许为跨批兼容保留薄适配，不允许保留可独立运行的并行链路。每批结束后服务端源码行数不得因新增并行入口而净增；新增行需在批次说明中对应删除或改造的旧实现。

1. **先恢复真实首播和正确取消。** 从 NMT 和 native 的渲染中拆 Player，修复 /player 发布、可播版本状态和音轨，处理已有低清 MP4 的复用（NMT 分支提前）、隔离预览 HTTP。若 video-003-2 恢复可用，优先用其真实源码和 MP4 测试直接播放；否则使用现有 renderer 测试夹具进行软件回归，再从原始素材做真实创作复测。修复 material/draft 吞取消、job-runner/retry 的状态，确保已有工程仍可继续。该批不依赖新创作入口，可独立验证。
2. **建立唯一 Agent 调用入口，同批删除 material 平行入口。** 在 creative-stage 内合并 material/agent 与 native 调用，保留原始 route/adapter。统一 context、readDirs、会话恢复、activity/usage。普通对话、返修、Workbench agent-override 与可选音频 Agent 检查共用调用块。取消重复预检、复制、capability 检测；用真实资源指纹缓存。把 autoNarrationTrack、readDraftIssues、每镜变化检测、音轨同步迁入现有模块后，**同批删除** material 的 stage/agent/prompt/update 平行实现及 `isMaterialPreset` 分叉；历史 job 值只保留数据兼容读取，不再执行旧链路。对应 material 测试同步改为验证统一入口，不保留旧链路测试。
3. **实际产物先于阶段表。** collector 支持已登记 HTML/MP4、原生 composition 和 timeline；probe/Player 早期发布、内存标准化模型、可选脚本/分镜、客观校验、sourceDigest、previewDigest。将计划、成片 revision 保存聚合到统一函数。删除固定 NMT 产物和自动 plan-update；不以结构占位或缺文档作为完成条件。
4. **调整输入、审批、返修和界面。** new project 固化 flow、config.creation，默认双审核。使用 registry 的原生确认映射，历史 flow/版本不重置。失效逻辑依真实范围；单镜缓存依赖、声音同步只做一次。UI 无 Skill/可选参考/可选风格、统一预览、活动、Approval、导出按钮；已有审片功能逐项验证。
5. **移除剩余旧分支和重复产物。** 先通过新旧基准再删除残留的预设特判、重复 task-prompt/阶段收尾、固定 stage 分派、不再被引用的预设/阶段常量。必要的历史 job 值/API 仅做数据兼容适配，不执行旧链路。更新 AGENTS.md/README/docs 和相关测试，按依赖检查清理未用文件/缓存，新增项目实际产物数及磁盘占用测量。
6. **经验单独沉淀；真实视频回归。** 启用可选入库与案例参考，保留组件参数复用；所有矩阵走统一入口，并按下列验收完成可播放视频及记录。

各步骤约束：不得因暂时选择的引擎或参考缺失而为其另建创作入口；可缓解短板的最小改动优先归并现有代码；安装依赖等真实阻塞经现有 runtime 和 Skill 真实说明处理；无 AI 模拟器冒充真实验证。

## 十、回归验收与可比较指标

### 10.1 自动测试

在实际修改后运行 npm test、npm run build、npm run typecheck 并如实列出失败。更新语义变化处的既有测试，保留已有断言中的安全/真实性要求。首播及取消需要针对当前已知回归补覆盖。

- workflow.test.mjs、flow.test.mjs、workflow-modules.test.mjs、plan-clarify.test.mjs、need-supply.test.mjs：默认双审核、必要首镜、历史 flow 兼容、审批哈希/返修失效、等待/用户反馈、自主创作入口。
- material*.test.mjs、remake.test.mjs、creative-script.test.mjs、artifacts.test.mjs、runtime-workspace.test.mjs、shared-workdir.test.mjs：真实输入/可选 sidecar、实际索引和脚本锁定、兼容旧格式、不能越界、运行目录不入审批、取消不能 completed、不二次 Agent 只为缺辅助 JSON。
- nmt-render.test.mjs、onetake-render.test.mjs、comp-recovery.test.mjs、renderer-composition.test.mjs、timeline.test.mjs、render-progress.test.mjs、review-repair.test.mjs：无需逐帧即可首播、原生预览复用、局部/完整及音频、版本回滚、真实媒体参数、未授权导出被拒绝、缓存/取消恢复。
- registry.test.mjs、adapters.test.mjs、capabilities.test.mjs、session-resume.test.mjs、codex-recovery.test.mjs、agent-timeout.test.mjs、activity.test.mjs、evidence.test.mjs、library*.test.mjs、cleanup.test.mjs：真实 Skill 版本能力、同上下文会话续接、跨模型对照、路径保护、输入/输出 token 指标、共享资源和生命周期。安全测试覆盖恶意预览 HTML、越界/符号链接、控制 API、runtime 认证文件无法通过预览读取。

### 10.2 真实基准与矩阵

以 070202fa… 的历史项目为超过 40 分钟的主要比较，冻结与原项目相同的素材/brief、模型、Skill 版本、创作模式、工具环境、目标时长、画幅、输出规格。只读 DB 查询确认其 sourceFolder=video-001、workspaceFolder=video-001-2、agent=claude、skill=table-video；该工作区初次检查即不在 projects/，依据历史 DB/任务日志以及上传目录恢复输入快照，在隔离测试项目运行。video-003-2 为 60 秒 HTML 工程与取消回归的补充样本，不将该旧样本的数据当成 >40 分钟基线。

同模型和 Skill 使用三个实验组：现有旧执行链（冻结工作区版本，独立 DB/缓存）、改造后唯一执行入口、直接 Codex 创作（工作目录、素材、所选 Skill、模型、实际用户约束一致；用户确认点一致）。历史 070202fa… 日志来自特定 Claude 模型，若该模型无法被 Codex 调用，明确报告无法做严格三组同模型比较；另选共同可用模型做同口径三组实验，并将旧历史记录另列，禁止混为一个速度比值。控制冷/热缓存、网络失败、用户审核等待时间；不向旧项目数据库写测试审批。

| 场景 | 输入与输出验收 |
|---|---|
| 素材 + 描述 | 无 Skill、无参考、不需要脚本和分镜文件也能生成真实可播放作品；审批后导出 MP4。 |
| 素材 + Skill | 至少验证 Table-Video 与 OneTake 或 Talkcraft 原生入口；有真实原生用户确认时暂停并续原会话。无重复 MV 分镜/设计步骤。 |
| 素材 + 拆片参考 | 冻结已有拆片，参考内容不作为未经用户授权的成片素材；没有额外拆片任务才能制作的门槛。 |
| 素材 + 拆片 + Skill | 同一个 create/job runner/executeCreativeAgent，原生方法可读取快照，输出可播放作品和来源可查。 |
| 已有作品局部修改 | 对 video-003-2 或上述真实新作添加明确镜头反馈；保存旧版，验证受影响镜头和其他镜头指纹，声音同步只在必要范围。完整连续 comp 修改用整体规则。 |

以用户可以点击播放并看到目标内容的时刻为首次预览，记录到 job.firstPlayableAt（含 preview kind、已实现时长、覆盖范围；不能把空模板、黑屏、Player 壳或单张静帧算成首播）。基准测试用浏览器自动加载候选、验证一次播放/多时刻或实际视频可解码，另记录页面实际成功播放时刻；用户实际何时观看及确认作为独立指标。记录首个完整可播、用户批准成片、最终导出时刻。job 中记录每次实际 Agent 调用开始结束/是否 resume/失败原因/usage；Codex 按 thread/tokenUsage、Claude 按 result.usage 的原始口径累计，区分输入、输出、缓存、推理 tokens，缺数据标记缺失；同一恢复尝试防止重复统计。

测量执行 Metrics：排队至首播、实际开始至首播、首个完整可播/成片耗时、创作 Agent 调用次数、使用模型和 token、重复读 Skill/重复分析/重复渲染次数、预览/正式渲染耗时和缓存命中、生成文件数及占用。评估作品可用性，检查真实内容、音画与用户要求是否符合，使用实际观看和客观测量；不将完成状态或「AI 已检查」当作质量证明。预期目标为首播显著提前、无重复步骤、避免全帧预览阻塞和可选产物数量下降，具体速度目标由旧链路测量后的共同口径给出。

最终交付各场景可正常播放的作品、实际改动、运行数据与未执行项；高清成片需真实用户审核，用户未审核则交付可播放审核版本并记录导出待审核。自动测试或 synthetic skill/agent 仅用于工程验证，不能替代真实 AI 视频创作。

## 十一、当前方案阶段的验证范围

本设计基于本地仓库当前工作树（包含已有未提交修改），AGENTS.md、README、历史设计和实现文档、主要控制器与共享协议、执行器、渲染器、前端、库及拆片代码、安装 Skill 入口与原生规则，以及 SQLite 历史任务与四个本地项目的产物路径和代表性文件。源码地图和关键执行链已核对。26,276 行左右源文件及测试含大量 UI、组件和测试细节，本轮按相关调用链和真实消费者审查，未逐行验证所有独立组件及测试案例，也未进行实际播放或重新运行模型做性能测量。当前历史证据可支持架构决策，性能改进值需实施后实测。

为避免把初稿行为、现有已提交版本与工作树混淆，后续测试开始前统一记录 git HEAD、工作树差异和各 Skill fingerprint。保留现有项目与数据库，本轮仅新增设计文档。
