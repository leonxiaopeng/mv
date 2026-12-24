# 内置创作流程节点化（自由创作 / 素材创作）· 设计

日期：2026-12-24

## 意图与为什么

`自由创作`（`custom` 预设且未选外部 Skill）和 `素材创作`（`chaipian-remake`，`builtin: true`）目前只有阶段级任务书：`skills_producer/context/task.json` 加 `creative-context.ts` 拼出来的一段提示词。任务书不区分“先读风格、看素材、定方案、写作品、自查、渲染”，平台也没有节点级的输入与产出定义，agent 做了什么、做到哪一步只能从日志猜。

OpenTake Standard 的写法值得借：填单 → 平台写一页 `BRIEF.md` → 制作按固定节点推进，每个节点有明确的输入、动作和产出 → 平台渲染与机检 → 交付。它把探索步（读风格、看素材）做成不阻塞的进度，把决策和验收步（方案、作品入口、自查报告）做成可检查的产出。

本次只把这两个内置链路改成这种节点化结构，且采用“混合强度”：探索步保持软步骤（只记进度，不阻塞），决策和验收步做硬步骤（必须有落盘产出并通过平台校验）。审批节点、渲染边界和外部 Skill 的原生流程都不动。

## 目标

1. 平台为这两条内置链路生成确定性的 `BRIEF.md`（一页任务单：创作要求、画幅、风格、素材清单、口播/字幕事实、声音策略、平台工具与节点产出要求），agent 每轮先读它。
2. 两个预设共用一套节点定义与进度模型：
   - 软节点：`read-style`、`read-input`。只记录进度，缺证据标“未执行”，不阻塞、不编造完成时间。
   - 硬节点：`plan`、`keyframes`（自由创作既有检查点）、`code`、`self-check`。必须有落盘产出且通过平台校验；缺失或校验失败给一次定向补轮，仍不满足则该 job 失败并说明原因。
   - 平台节点：`render`、`review`、`deliver`。由平台执行，agent 不负责渲染。
3. 新增平台 `studio check` 命令：同一份校验实现既供 agent 自查并写出 `check-report.json`，也由平台在收集产物、发布预览、导出前独立复跑；报告必须绑定当前工程源码摘要，过期报告视为未执行。
4. 任务进度对用户可见：当前 job 的节点状态（等待/进行/完成/跳过/失败）进入 job 记录，`ProjectProgress` 对这两个预设展示节点列表。
5. 保留现有审批与边界：方案审核、关键帧确认（仅自由创作）、成片审核、批准哈希、返修失效审批、高清导出闸门、平台渲染器与现有产物格式（`nmt` / `timeline` / `comp` / `native`）全部不变。

## 非目标与反目标

- 不引入 OpenTake 的 HyperFrames 引擎、页面格式或渲染器；继续用现有渲染器与产物契约。
- 不删除、不弱化任何人工审批节点；不把渲染或调响度交给 agent。
- 不改变其他预设（Talkcraft、Shotcraft、Table-VideoSOP、onetake）和“自由创作选了外部 Skill”的流程。
- 不把 LLM 的内部动作硬编成平台流程引擎（不引入 loopforge/通用 DAG）；软节点不是流程闸门。
- 不新建字段去抄 OpenTake：不新增创建页表单字段（画幅已有；时长仍按内容定，用户要求在创作要求里写），不新增 `REPORT.md`（沿用现有 agent 总结消息），不复制原始 `STYLE.md`（风格库许可不允许）。
- 不把 `studio check` 的 warning 全部升级为硬失败；现有“可降级为审核警告”的问题仍按现有规则处理，硬失败只针对结构性/契约性错误。
- 不声称合成测试等于真实 AI 验收；真实 Agent 出片仍需单独验证并如实报告。

## 约束与已核实事实

- 流程定义在 `apps/server/src/workflow/flow.ts`：`flowForNewProject` 对 `config.creation` 的新项目冻结 `conversationFlow = ['plan','keyframes','production']`（自由创作）；`chaipian-remake` 预设 `flow: ['plan','production']`。历史项目 flow 不回写。
- 审批闸门在 `apps/server/src/workflow/production.ts`：进入生产前要求 `plan` 已批准且哈希等于当前版本，若前一个检查点不是 `plan`（如 `keyframes`）也要批准。成片审核与导出在 `stage-handlers.ts:runExportStage` 校验 `verifyRevision`。
- 创作阶段入口在 `apps/server/src/workflow/creative-stage.ts:runCreativeStage`；上下文与提示词在 `apps/server/src/workflow/creative-context.ts`（`prepareCreativeContext`、`writeTaskContext`、`buildCreativePrompt`）。现有 `task.json` 已带 `brief`、`aspect`、`assets`、`assetManifest`、`template`、`styleGuidance`、`approvedPlan`、`script` 等字段。
- 创建页字段在 `apps/web/src/pages/CreateProject.tsx`：标题、创作要求、画幅（16:9 / 9:16 / 1:1）、素材文件夹、风格库（Lemo-Opuscar）、预设、Skill（可选）、参考、渲染目标。**没有时长字段**。
- 风格摘要由 `apps/server/src/styles/library.ts` / `injectStyleContext` 写入 `skills_producer/context/style/`；原始 `STYLE.md` 明确不复制进项目（CC BY-NC）。
- 素材清单由 `assetManifestFor` 生成，含类型、时长、画幅、帧率、来源与授权等；`creative-context.ts` 已有 `compactAgentManifest` 与 `content-facts.json`、`user-decisions.json`、`approved-plan.json`、`creative-script.json` 等上下文文件。
- 产物收集在 `apps/server/src/artifacts/collector.ts:collectArtifact`（`creative-stage.ts` 调用），支持显式 `studio-artifacts.json` 与自动发现；`timeline.ts:buildTimelineProject` 已有编译校验与 `reviewWarnings`、`placeholderScenes`；动效卡来自注册表。
- 渲染与 QA：`apps/renderer`（timeline / nmt / comp / native）与 `apps/server/src/qa/visual.ts`（黑帧、冻结、重复镜头、时长、画幅、平均音量）、`apps/server/src/material/qa.ts`（素材创作质检）。预览发布与首播证据由 `artifacts/live-preview.ts` 负责。
- 助手脚本当前以小文件复制进 `skills_producer/context/`（`asset-finder.mjs`、`page-capture.mjs`）；agent 环境已有 `STUDIO_RUNTIME_MODULES`、`NODE_PATH`、`CHROME_PATH`。`skills/shared-tools.ts` 提供交互协议与共享工具说明。
- `AGENTS.md`：新自由创作默认 flow 为「讨论导演脚本 → 确认关键帧 → 制作与审片 → 高清导出」；方案审核后才能正式制作，成片审核绑定实际源码/媒体指纹后才能高清导出；返修失效审批；变更须跑 `npm test`、`npm run build`、`npm run typecheck`。
- 2026-12-24 已确认方向：方案选 C（探索步软、决策/验收步硬、平台渲染与检查）；保留审批节点；只改两条内置链路。

## 方案对比（已选 C）

- **A. 软内步（照 OpenTake 原样）**：`read-style / read-input / plan / code / self-check` 只做进度投影，平台只卡最终产物与机检。实现最轻，但“明确输入产出”只停在提示词，缺文件不阻塞。
- **B. 硬节点**：每一步落盘可校验产出（风格笔记、素材笔记、方案、入口、自查报告），缺了就停。可审计但流程重，素材复杂或换模型容易卡，轮次和 token 上升。
- **C. 混合（选定）**：探索步软（只记进度）；决策与验收步硬（`plan` 可审方案文件、`keyframes` 关键帧、`code` 工程入口、`self-check` 真实 check 报告）；渲染、QA、交付由平台执行并记录。保留一轮做完的速度，同时关键节点有可检查产出。

## 适用范围

- 创建时冻结标记 `project.recipe = 'builtin-nodes'`：
  - `自由创作`：`preset` 为 `custom`（或缺省）且 `config.creation` 存在且未选任何外部 Skill（`effectiveCreationConfig(project).skillIds` 为空）；
  - `素材创作`：`preset === 'chaipian-remake'` 且未选任何外部 Skill（`skillIds` 为空）。创建页在素材创作下选择任何 Skill 会把预设切到 `custom`；通过 API 直接传 `chaipian-remake` + `skillIds` 的项目在 `flowForNewProject` 里可能得到 `plan/storyboard/production`，这类项目**不**套节点骨架，保持现有 Skill 行为（本次不新增 `storyboard` 节点）。
- 未带该标记的历史项目、其他预设、选了外部 Skill 的自由创作：代码路径与行为保持不变。
- 冻结的 flow 不变：自由创作仍是 `plan → keyframes → production`；素材创作仍是 `plan → production`。

## 节点模型

统一节点 id（括号内为该 job 阶段）：

| 节点 | 强度 | 输入 | agent / 平台动作 | 产出与证据 | 未满足时 |
| --- | --- | --- | --- | --- | --- |
| `read-style` | 软（plan / production） | `BRIEF.md`、风格摘要目录 | 读风格规则；`studio progress read-style` | `progress.json` 记录；无产物要求 | 标“未执行/跳过”，不阻塞 |
| `read-input` | 软（plan / keyframes / production） | `BRIEF.md`、`asset-manifest.json`、真实素材 | 用 ffprobe/ffmpeg/抽帧看素材；`studio progress read-input` | 同上 | 同上 |
| `plan` | 硬（plan） | `BRIEF.md`、风格摘要、素材、用户消息、已有脚本 | 产出可审方案；`studio progress plan` | `creative-plan.json`（且通过 `validateCreativePlan`）或 `creative-script.json`（自由创作脚本先行）；真实文件、非仅回复摘要 | 一次定向补轮（把缺失/校验错误告诉 agent）；补轮后仍无文件时按本轮说明生成可审核方案并记录警告，不把用户卡在格式上 |
| `keyframes` | 硬（keyframes，仅自由创作） | 已批准方案/脚本 | 现有 `collectKeyframes` | `keyframes.json` 与真实帧文件 | 沿用现有失败/重试语义 |
| `code` | 硬（production 及返修类） | 已批准方案/脚本、`BRIEF.md`、产物收集契约 | 写作品工程并登记真实入口 | `collectArtifact` 成功且入口为真实文件；接受现有收集器识别的全部产物（nmt / timeline / comp / native / html 预览 / preview 既成视频） | 沿用现有一次 continuation 修复轮，但两条链路都生效；第二次仍失败则 job 失败 |
| `self-check` | 硬（production 及返修类；仅源码工程） | 当前工程、`studio check` 命令、`check-input.json` | 运行 `studio check`，修复到零 error，写出 `check-report.json`；`studio progress self-check` | 平台独立复跑同一校验，并要求报告 `sourceDigest` 等于平台按当前工程算出的摘要。纯 `html` 预览 / 既成视频不要求报告，标 skipped 并记平台证据 | 平台复跑有 error：最多两轮定向补轮，仍 error 才阻断；仅报告缺失/过期/ok=false 而平台复跑为 0 error：最多两轮补轮后由平台生成 `check-report.json`（`generatedBy: platform`）并继续，不把用户卡死 |
| `render` | 平台（production） | 已通过 `studio check` 的工程 | 现有渲染器出预览/实时预览并发布 loopback | 预览 MP4 / live preview、首播证据 | 沿用现有渲染/恢复逻辑；平台错误不假装成功 |
| `review` | 平台（production） | 预览与产物 | 现有 `runVisualQa` / `runMaterialQa` 等 | 质检结果写入 revision 与审核界面 | 沿用现有硬/软分级 |
| `deliver` | 平台 + 人工（production） | 通过校验的版本 | 现有 `ensureReviewable` + `saveWorkRevision`，打开成片审核检查点 | revision 哈希、成片审核 | 用户批准后才可高清导出 |

节点顺序只作进度呈现，不强迫 agent 按表逐条调用工具；软节点靠 `studio progress` 自报（平台可另从已有日志/活动补充推断，但不得把推断写成已验证）。硬节点只由平台在阶段收尾时校验文件与摘要，不校验模型内部动作顺序。

不同 job 阶段启用的节点：

- `plan`：`read-style`（软）、`read-input`（软）、`plan`（硬）。
- `keyframes`（自由创作）：`read-input`（软）、`keyframes`（硬）。
- `production`：`read-style`（软）、`read-input`（软）、`code`（硬）、`self-check`（硬）、`render`、`review`、`deliver`。
- `review-repair`、`editor-apply`、修改作品的 `conversation`、`audio-review`：`code`（硬）、`self-check`（硬）→ 现有处理与 `render`、`review`、`deliver`。
- `draft-update`、`plan-update`：`plan`（硬）及既有处理。
- `conversation`（纯对话不改作品）：无节点。

### 判定边界与平台跳过

- 硬节点验收只在 job 真正收尾、准备进入交付路径时执行。以下情况不触发硬验收，也不触发定向补轮：
  - agent 以 `pauseForInteraction` 结束本轮（澄清问题、请求批准、素材缺口询问等），等用户回答后的下一轮再验收；
  - `production` 命中已批准草稿完整复用（`acceptedDraft`）或渲染恢复（`recoveredManifest`）：这是平台路径，不调用 AI，节点按平台证据标 done 或 skipped 并写 evidence，不要求本 job 生成新报告；
  - 纯对话且作品未变化（`conversation`）。
- `plan` 硬产出：`creative-plan.json` / `plan.json`（现有 `readOptionalPlan` 搜索路径，含 `skills_producer/context/creative-plan.json`）之一通过 `validateCreativePlan`，或 `creative-script.json` 存在且有真实内容（两者二选一，不按脚本先行强制文件名）；并且满足其一：(a) 文件摘要与 job 开始时平台记录的基线不同（说明本 job 改写过）；(b) 本 job 的 agent 通过交互协议显式请求方案批准并引用该文件（现有 `explicitPlanApproval` 路径）。平台预写的 `creative-plan.json` / `creative-script.json` 只满足 (b) 的引用对象，不单独算产出。不满足时一次定向补轮；补轮后仍无文件时退回 `planObjectFromContext` 按本轮说明生成方案并记录警告（用户仍能进入审核），不再因格式直接失败。
- `code` 硬产出：`collectArtifact` 成功且索引或自动发现指向真实入口。**不**要求产物相对 job 开始发生变化——素材创作的方案阶段可能已产出完整初稿，production 复用该初稿是合法路径；平台记录 job 开始时的清单摘要只用于诊断与进度展示。
- `self-check` 硬产出：仅当产物是需渲染的源码工程（`nmt` / `timeline` / `comp` / `native`）时要求 `check-report.json`。`html` 纯网页预览与 `preview` / 既成视频没有可供结构检查的源码，不要求报告；`self-check` 标 skipped 并记平台证据，由 `review` 与成片审核把关（纯网页演示仍需用户明确选择，规则不变）。报告问题（缺失/过期/ok=false）在平台复跑零 error 时最多两轮补轮后由平台补写报告并继续，revision 的 `quality.checkReport` 记录 `generatedBy: platform`；只有平台复跑本身有 error 才阻断。
- 返修、校准、工作台：
  - `review-repair`、`editor-apply`、改作品的 `conversation`：执行 `code` 与 `self-check`（全项目摘要，报告必须对应当前整工程，不按单镜缩范围，避免摘要规则分叉）；平台在各自保存版本或更新检查点前复跑校验，失败则 job 失败并列出错误（这两类 job 本次不加自动补轮）；`render`、`review`、`deliver` 沿用各自现有后处理（单镜重渲、版本记录、审批失效），由平台标 done。
  - `audio-review`：只在源文件被改动时要求 `self-check`；仅混音/响度变化时 `self-check` 标 skipped，声音结论以实际混音文件与 `audio/sound-review.json` 为准（现有规则）。

## BRIEF.md

位置：`skills_producer/context/BRIEF.md`（与现有上下文文件同级）。在 `prepareCreativeContext` 末尾、agent 启动前由平台确定性生成（无 LLM），`task.json` 增加 `briefFile: 'skills_producer/context/BRIEF.md'`，提示词第一段要求先读它。每次 plan / production / 返修类 job 都按当前项目状态重写；`job.briefHash` 记录摘要便于追溯，**不**作为审批对象。

内容（按项目实际存在项输出，缺项不编造）：

1. 标题、模式（自由创作 / 素材创作）、创作要求（`project.brief`）、用户补充要求与已答复交互要点（已有文件）。
2. 画幅（`project.aspect`，含像素尺寸）、帧率（平台默认，如 30）、时长：未指定写“按内容定（由方案记录并说明）”；用户创作要求中写了时长则如实引用。
3. 风格：选了风格库时写风格名/分类/摘要与 `skills_producer/context/style/` 内的摘要文件位置，注明“不复制原 STYLE.md”；未选写“未指定风格（不用风格）”。
4. 素材清单：来自 `assetManifest` 的客观字段（文件名、类型、时长、分辨率、帧率、有无音轨、来源/授权）；只读素材路径说明。
5. 已有口播/字幕事实：引用现有 `hasRecordedNarration` 规则——真实录音与字幕保持原文与真实时间；不得把拟写口播称为逐字稿。
6. 参考材料（如有）：`referencePolicy` 结论（借鉴做法与节奏，不进入成片）。
7. 外部 Skill 入口（如有）：`skillManifest` 中的 `SKILL.md` 路径（素材创作可选 Skill；自由创作默认无）。
8. 平台工具与命令：`studio progress <节点> [说明]`、`studio check`（说明检查对象、`check-input.json` 快照与 `check-report.json` 位置、`sourceDigest` 的含义）、素材探测命令/路径（沿用现有共享工具说明）。
9. 节点与产出要求：按当前 job 阶段列出启用节点、强度与产出（方案文件、工程入口、自查报告）；明确“不负责渲染，平台会渲染”“审批由用户完成”。
10. 交付口径：沿用现有 agent 总结消息（不新增 REPORT.md）。

## `studio check` 与检查报告

- 校验实现集中在共享模块（例如 `packages/shared/src/studio-check.ts` 或 `apps/server/src/workflow/studio-check.ts`，CLI 可引用），导出 `runStudioCheck({cwd, input, artifact?})` 与 `studioSourceDigest(cwd)`，CLI 与平台共用同一份实现：
  - CLI 不读数据库、不调用 Skill 适配器。平台在 agent 启动前把检查所需最小输入写成 `skills_producer/context/check-input.json`：`stage`、画幅、渲染目标、允许的动效组件 ID（来自既有 `motion-registry.json`）、素材清单摘录、是否脚本先行、允许的产物引擎、模板/风格标识；平台侧传同一份对象。CLI 只读工作目录和这份快照，因此两端结论一致。
  - 把校验实现作为 `studio` 助手命令暴露给 agent（复制薄启动器进 `skills_producer/context/`，同现有 `asset-finder.mjs` 模式；由 Node 共享运行时执行，路径写进 `task.json.tools` 与 BRIEF）。命令子项至少 `studio check` 与 `studio progress`。
  - 平台侧在收集产物后、保存最终审核版本前、高清导出前调用同一实现，不信任 agent 报告本身。
- `sourceDigest` 定义（**区别于** `revision-hash.ts` 的 `sourceDigestOf(manifest)`，后者只用于审批哈希，不改）：`studioSourceDigest(cwd)` 递归列出工作目录文件，排除 `.runtime/`、`.studio-*`、`node_modules/`、`previews/`、`look/`、`.tmp/`、`skills_producer/context/`（平台写入的上下文不算作品源码）；文本类源码（`.html .css .js .mjs .cjs .ts .tsx .json .md .svg`）计入相对路径与内容 SHA-256，媒体、字体等二进制文件只计入相对路径与字节大小（避免每次读大素材）；按相对路径排序后整体取哈希。CLI 与平台调用同一函数，保证同一工程摘要一致。
- 初始检查项分级（复用现有逻辑，不重造，也不改变现有编译降级规则）：
  - **error**：产物索引/清单结构无效；索引路径缺失、越出工作目录或指向不存在的文件；`timeline.json` / `storyboard.json` 结构校验失败（接入或新增 schema）；动效组件 ID 不在注册表（沿用现有硬错误）；源码工程入口缺失或页面脚本错误到无法加载（沿用现有 renderer/preflight 判定）。
  - **warning**：缺素材图层被跳过、占位镜头、未知动效卡被剔除、字幕 cue 越界/过短或与口播不一致、时长/画幅与分镜不一致、音效 cue 越界——沿用现有 `reviewWarnings`、`qa/visual.ts`、`media/quality.ts` 中属 warning 的项。
  - `self-check` 通过 = 报告存在、摘要与当前工程一致、0 个 error；warning 原样进入审核界面，不阻止进入渲染。
- 时机：`studio check` 是**渲染前**静态检查。渲染后的黑帧、冻结、重复镜头、音轨等仍由现有 `runVisualQa` / `runMaterialQa`（`review` 节点）产出，不挪进 `self-check`。
- 门禁位置：只卡**最终审核预览**（`ensureReviewable` / 保存版本前）与**高清导出**（`runExportStage` 的 `verifyRevision` 旁）。agent 运行中 `watchCreativePreview` 的实时预览**不**过闸门，保留“预览就绪即发布、可边做边预览”的现有行为。
- 报告格式 `skills_producer/context/check-report.json`：
  ```json
  {"ok": true, "sourceDigest": "<studioSourceDigest(cwd)>", "checkedAt": "...", "items": [{"rule": "...", "severity": "error|warning|info", "sceneId": "可选", "message": "...", "fix": "可选"}]}
  ```
  CLI 有 error 时退出码非零。平台复跑时以自身结果为准，并检查 agent 报告 `sourceDigest` 是否等于当前摘要；不一致按“未执行自查”处理。
- 不改现有 QA 结论语义；`revision.quality.checkReport` 记报告摘要与文件，审核界面可显示。

## 进度与界面

- `Job` 记录新增 `recipe?: { id:'builtin-nodes'; steps: { id; label; state:'waiting'|'running'|'done'|'skipped'|'failed'; startedAt?; endedAt?; detail?; evidence? }[] }`；服务端按 job 阶段初始化节点列表，读取 `skills_producer/context/progress.json`（`studio progress` 写入）推进软节点；硬节点与平台节点在平台校验/渲染/交付时推进。规则同 OpenTake：只向前推进；没有证据的节点在 job 结束时标 `skipped`，不编造完成时间。
- `progress.json` 只写当前 job 目录/上下文，不清空历史；每次 job 开始由平台记录起点或写入 job 起始时间用于区分旧进度（避免读到上一轮进度当本轮完成）。
- `apps/web/src/components/ProjectProgress.tsx`：对带 recipe 标记的项目（或当前 job 带 `recipe`），在现有阶段列表中展示节点子列表与状态；非 recipe 项目渲染不变。SSE/任务接口沿用现有推送机制，把 job.recipe 的变化带给前端。

## 代码落点

| 文件 | 改动 |
| --- | --- |
| `apps/server/src/workflow/recipe.ts`（新） | 识别两条内置链路与冻结标记；导出节点定义、按 job 阶段节点集、`buildBrief()`、节点状态推进与收尾校验（硬产出验收） |
| `apps/server/src/workflow/studio-check.ts`（新；摘要与校验纯函数可放 `packages/shared/src/studio-check.ts`） | `runStudioCheck({cwd, input, artifact?})`、`studioSourceDigest(cwd)`、报告读写；供平台与 CLI 共用；输入快照 `check-input.json` 的生成与读取 |
| `apps/server/src/workflow/creative-context.ts` | 生成并写入 `BRIEF.md` 与 `check-input.json`；`task.json` 加 `briefFile`/`tools`；`buildCreativePrompt` 对 recipe 项目改为先读 BRIEF 并注入节点/工具说明（保留现有授权、交互协议、事实来源纪律） |
| `apps/server/src/workflow/creative-stage.ts` | job 开始初始化 `job.recipe` 并记录 plan 基线；软节点进度轮询/收尾；`plan`、`code`、`self-check` 硬验收（含一次定向补轮）；`render`/`review`/`deliver` 平台节点推进；暂停交互、`acceptedDraft`、`recoveredManifest` 路径不触发硬验收；保存最终审核版本前复跑 `studio check` |
| `apps/server/src/workflow/stage-handlers.ts` | 导出前对 recipe 项目复跑校验（与现有 `verifyRevision` 并列或接入其中）；`review-repair`/`editor-apply`/`audio-review` 的收尾按“判定边界”挂校验与节点状态；不改审批语义 |
| `apps/server/src/workflow/project-ops.ts` / 项目创建路由 | 新项目按上文规则写入 `project.recipe` 冻结标记；历史项目不补写 |
| `packages/shared/src/types.ts` / 契约 | `recipe` 与 `job.recipe` 类型；如加 timeline sidecar schema 校验则放 `packages/timeline-engine` 并复用 |
| `apps/web/src/components/ProjectProgress.tsx` | recipe 项目/当前 job 渲染节点步骤与状态 |
| `test/*.test.mjs` | 见验证 |

## 兼容与边界

- 无 `project.recipe` 的旧项目与所有非目标预设：走原代码路径，行为不变（测试需覆盖）。
- 审批：`assertProductionGate`、检查点哈希、返修失效、导出前 `verifyRevision` 不改。硬节点失败发生在阶段收尾，不会代用户批准，也不会把失败写成通过。
- 沙盒与权限：`studio` 命令与现有助手脚本一样只读平台代码、只写项目工作目录；不开放新网络能力。
- 渲染与产物格式：不改渲染器；recipe 只决定任务书、节点进度与平台校验闸门。
- 失败语义：硬节点一次补轮沿用现有 `executeCreativeAgent` 纠正轮思路（带具体校验错误，不重新跑整个流程、不重复扣审批）；仍失败则 job 失败并写清缺失项。

## 验证

- 单元测试（`node --test test/*.test.mjs` 现有约定）：
  - recipe 识别：自由创作无 Skill、素材创作、自由创作选了 Skill、历史项目；
  - `buildBrief`：文案/素材/风格/口播字幕/画幅/无时长/有 Skill 等组合，含“不复制 STYLE.md”；
  - 节点初始化与推进：各 job 阶段节点集、只向前推进、无证据标 skipped、不编造时间；
  - 硬节点验收：缺 plan 文件、plan 文件与基线相同且没有显式批准请求、缺工程入口、缺/过期 `studio check` 报告、报告有 error、报告 `sourceDigest` 与当前摘要不一致 → 一次补轮后仍失败；全部满足才进入渲染；
  - 边界：`pauseForInteraction` 暂停不触发硬验收与补轮；`acceptedDraft`/`recoveredManifest` 平台路径不要求新报告并按证据标节点；`plan-update`/`conversation` 中预写的方案文件不算产出；production 复用方案阶段初稿（`code` 无变化）合法；纯 `html` 预览/既成视频不要求 `self-check` 报告；`audio-review` 仅混音变化时 `self-check` 为 skipped；运行中实时预览不被 `studio check` 阻断；
  - `studioSourceDigest`：同一工程由 CLI 与平台算出相同摘要；上下文目录与排除目录的变化不影响摘要；文本源码改动或媒体文件增删会改变摘要；
  - 平台复跑 check 不信任 agent 报告；
  - 非 recipe 项目行为回归（原有流程测试不改断言或保持通过）。
- 集成：用合成项目跑 plan → 批准 → production → preview → 成片审核 → 导出，确认节点记录、`check-report.json`、审批哈希与导出闸门；明确标注为合成测试，不当作真实 AI 验证。
- 按 `AGENTS.md` 执行 `npm test`、`npm run build`、`npm run typecheck`；报告阻塞与缺失项。

## 留给实现者的决定

- `studio check` 的具体分发方式（复制启动器脚本到上下文，或给绝对路径入口）以能同时在 Codex/Claude 沙盒运行且不新增可写路径为准。
- 软节点推断是否额外读取现有日志/活动记录：可以先只认 `progress.json`（更诚实），后续再加推断。
- `revision.quality` 中 `checkReport` 字段的具体形态与审核页展示位置。
- 是否顺手补 `timeline.json` 的 JSON Schema 校验并纳入 `studio check`（不改变现有编译降级规则）——可作为本次首个硬规则，也可单独提交。
- `plan` 基线摘要的存储位置（job 字段或 workspace 快照）与 `plan` 文件搜索路径的先后顺序，按现有 `readOptionalPlan` 习惯实现。

---

## 2026-12-24 调整：自由创作并入素材创作

创建页不再提供独立的「自由创作」入口，默认使用「素材创作」。未选择外部 Skill 的新建项目即使从 API 以 `custom` 创建也会归一为 `chaipian-remake`，统一 flow 为 `plan → production`（不再有独立的关键帧确认步骤）；外部 Skill 按其声明流程运行；历史项目继续使用已冻结的 flow（含 `plan → keyframes → production`）。内置 recipe 只对 `chaipian-remake` 生效，`custom` 仅保留给外部 Skill 组合与历史项目。
