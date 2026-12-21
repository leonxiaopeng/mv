# 素材创作（内置 AI 初稿流程）· 设计

日期：2026-12-21

## 意图与为什么

现有「素材创作 · 可参考拆片」（预设 id `chaipian-remake`）把任务交给了 `video-talkcraft`：走 Talkcraft 的 SHOTBOOK / Remotion 流程，并在方案、关键帧、分镜、首镜多处停下来等用户确认；还必须先在拆片页手动拆片才能选参考。它做的是「复刻」，不是用户要的「素材创作」。

用户要的是：上传参考视频（可选）、已有素材和文字需求后，AI 依据自身能力主动生成完整初稿——脚本、分镜、HTML 动效工程、音效和可播放预览一次做好，不停下来逐步确认；用户集中审稿，提出修改后只更新受影响的部分；审稿通过后正式渲染、质检、导出 MP4。

这个功能叫「素材创作」，不一定是复刻：参考视频或已有拆片只是可选的借鉴来源，可以完全不用。

## 目标

1. 平台内置一条不依赖外部 Skill 规范的素材创作流程，靠 LLM 自己完成脚本、分镜、HTML 工程、音效与问题清单。
2. 首轮自动产出完整初稿（脚本、分镜、HTML、预览、音效、问题清单），中途没有确认停点。
3. 用户只在一个地方集中审稿；修改时定位受影响内容并局部更新：只重渲变化镜头，只更新变化镜头的音效，不动其他镜头。
4. 脚本持续可改，不锁死；改脚本自动识别受影响的分镜、字幕、动效、音效。
5. 改造现有 HTML/NMT 渲染器为本预设的唯一渲染路径，满足：
   - 默认每帧只截图一次（不启用运动模糊多采样）；
   - 每个镜头独立入口、独立缓存；
   - 修改某镜只重渲该镜，其余复用缓存片段，FFmpeg 合成；
   - 浏览器可实时预览、跳转镜头与指定时间检查画面；
   - 最终由 FFmpeg 合成 MP4。
6. 音效优先复用缓存：相同音效不重复生成；支持已有音效试听与选择；多个镜头可引用同一音效；区分共享音效资源与镜头实例；记录来源与授权；不复制第三方 Skill 的完整音效库。
7. 保留审批边界：方案审核后才能正式制作，成片审核后才能高清导出；返修失效相应审批；不把未执行的检查写成通过。

## 非目标与反目标

- 不沿用 `video-talkcraft` 等外部 Skill 的流程规范、目录结构、SHOTBOOK 或 Remotion 模板；本预设不读取任何外部 SKILL.md。
- 不强制用户填写大量专业参数（不暴露渲染采样、分轨、节点等技术参数）。
- 不为流程增加复杂数据模型：沿用现有 `project` / `revision` / `script` / 素材库 / NMT 索引，只加最少的字段与文件。
- 不把「素材创作」强制做成逐镜复刻参考片；不要求填写参考镜对齐表。
- 不重做已有拆片页、素材库、审片台的整体交互，能复用就复用。
- 不把 OneTake 的运动模糊方式引入 NMT，也不默认提高截图次数。
- 不复制第三方音效 Skill 的完整音效库进项目；只复用/生成实际用到的单个音效。

## 约束与已核实事实

- 预设由 `apps/server/src/skills/presets.ts` 声明；`flow` 决定审核节点。现有 `chaipian-remake` 的 `skillId` 是 `video-talkcraft`，无自定义 flow，因此走 `plan → keyframes → storyboard → production`。
- `config/adapters.json` 注册的 Skill 只有 talkcraft / shotcraft / table-video / onetake；工作流通过预设的 `skillId` 查适配器（`prepareTask`、`validatePlan`、`validateOutput`、`describe`、`readDirs`）。
- `AGENTS.md` 要求：任何预设都必须经方案审核才能制作、经成片审核才能高清导出；返修必须失效相应审批。
- 现有 NMT 渲染器（`apps/renderer/src/nmt.ts`）已具备：页面协议 `ready` / `renderAt(t)` / `CUES`；每镜独立入口 `nmt.scenes[id].entry`；按入口与依赖文件内容哈希的镜头级缓存；每镜默认 1 次截图（`motionBlurSamples ?? 1`）；FFmpeg 拼接与 `muxAudio` 混音；`buildHtmlPlayer` 生成可播放、拖动、选镜头的浏览器预览；`/player/<project>/<revision>/index.html` 路由；`renderer.renderScene` 单镜重渲。
- NMT 当前缓存键包含 `quality`（preview / final），如果草稿与正式导出用不同 quality，会丢弃镜头缓存重新截图。
- 现有声音基础：`config/sound-tools.json` 注册 physical（Lumina）/ motion（守拙）/ review（earshot）三类工具；`prepareSoundTools` 写 `sound-tools.json`、`sound-library.json`；`prepareSoundEvents` / `resolveSoundEvents` 按 `sceneId` 解析事件并允许仅更新指定镜头；`muxAudio` 用 FFmpeg 混音；素材库（`LibraryManager`）已按内容 sha 去重、支持音频类型 `sfx` 与试听接口。
- 现有拆片（`BreakdownService` + `skills/chaipian/scripts`）能确定性做转写、切点、截帧、总览、校验、统计；拆片记录在 `data/breakdowns/<id>`。现有项目创建页只能从已完成的拆片里选，不能直接上传参考视频自动分析。
- 现有创作脚本（`creative-script.json`）、`editScript`、`postScriptParagraph`、`ingestStageScript`、`hasRecordedNarration` 已存在；脚本段落带 `sceneId`，可关联镜头。
- 现有修改入口是多个阶段：`replan` 会重新跑 plan，`conversation` 只改脚本/方案不重渲，`review-repair` 针对审片意见。内置流程需要一个统一的「局部更新」入口。
- 现有 `validateReferenceShifts` 会把「方案镜头缺少 referenceShift」列为提示；这对素材创作不是必需。
- 现有 `creative-stage.ts` 在 plan 阶段不渲染预览；正式预览在 storyboard/production 阶段渲染。本预设需要在方案审核阶段就展示可播放初稿。

## 方案对比

- **A. 平台内置的素材创作流程（选定）**：不引入任何 Skill（用户明确要求素材创作不用 Skill，只用 LLM 本身能力 + 平台能力）；平台在 `apps/server/src/material/` 内直接生成任务书并处理阶段；LLM 在一个连续会话里完成分析、脚本、分镜、HTML、音效，平台负责确定性预处理、NMT 按镜缓存渲染、预览、缓存与质检。用户只审稿一次（方案+初稿），批准后正式渲染再走成片审核。
- **B. 把分析、脚本、分镜、制作、音效拆成自动串联的多个内部子阶段**：每步一个 Agent job，中间不停顿。缺点是多次重灌上下文、状态与重试复杂，不利于「脚本持续演进」和局部更新；Part 与 A 相比没有明显收益。
- 结论：选 A。改动集中在预设、一个内置适配器、一个局部更新阶段、NMT 渲染接入、声音缓存和 UI；不引入新的通用流程引擎。

## 设计总览

```
上传素材 + 文字需求 + 可选参考视频/已有拆片
        │
        ▼  analysis（平台）
素材分析（已有）＋ 若上传参考视频：确定性预处理（元数据/切点/截帧/字幕或转写）
        │
        ▼  plan（内置 LLM，一个连续会话，不停顿）
① AI 分析参考视频（读截帧/逐字稿 → 参考分析摘要）
② AI 生成复刻/创作方案：脚本 + 分镜 + 素材匹配与缺口 + 画面设计 + 声音设计
③ AI 生成 HTML/CSS/JS 工程（每镜独立入口，字幕/动效在镜内）
④ 自动调用声音工具生成/复用音效并接入 cue
⑤ 平台收集产物 → 校验 → NMT 按镜渲染预览 → 汇总问题清单
        │
        ▼  PLAN_REVIEW（初稿集中审稿：脚本 / 分镜 / 预览 / 浏览器播放器 / 声音 / 问题清单）
用户提出修改（脚本段落、整体或单镜意见、审片意见）
        │
        ▼  draft-update（内置 LLM 同一会话，局部修改）
平台比较变更镜头 → 仅重渲变化镜头（NMT 缓存复用其余）→ 仅更新变化镜头音效
        │
        ▼（循环审稿直到满意） 用户批准方案与初稿
        │
        ▼  production（正式渲染 + 最终质检）
NMT 同质量缓存渲染（复用已渲镜头）＋ 平台确定性检查 ＋ earshot 音效/同步检查
        │
        ▼  DELIVERY_REVIEW（成片审核）→ 批准
        │
        ▼  export：哈希校验 → FFmpeg 复用/补齐缓存 → 导出 output/final.mp4
```

审核节点只有两个：`plan`（方案与初稿）与 `production`（成片）。`flow = ['plan','production']`，与 `onetake` 的流程形态一致，符合 `AGENTS.md`。

## 预设与内置适配器

- 预设 id 保留 `chaipian-remake`（兼容已有引用），展示标题改为「素材创作」，说明不再提「复刻」，明确参考视频/拆片可选、允许直接按素材与描述创作。
- `PresetDefinition` 增加两个可选字段（只影响声明，不造新框架）：
  - `builtin?: true`：平台内置流程，不依赖外部 Skill。
  - `renderTarget?: 'nmt'`：创建项目时固定渲染目标为 NMT HTML，创建页不展示「渲染方式」选择。
- 预设声明：`skillId: null`、`flow: ['plan','production']`、`nativeEditor: 'generic'`、`referenceMode: true`、`requiresReference: false`、`builtin: true`、`renderTarget: 'nmt'`。
- 平台内置提示与处理（`apps/server/src/material/prompt.ts` 等）：任务书只写阶段边界、目录/文件契约、HTML/NMT 页面协议、问题清单与交互协议；不写 Skill 创作方法，不要求读任何外部 SKILL.md，也不注册 Skill 适配器。创建项目时内置预设不带 stage.skill，workflow 对 builtin 预设不要求 Skill 存在。
- 能力规划：`planCapabilities` 对 `builtin` 预设不查 Skill，只检查本机平台工具（ffmpeg/ffprobe/python3/浏览器）可用，缺项作为提示继续（与现有降级原则一致）。

## 阶段设计

### analysis

沿用现有素材分析（`analyzeAsset` / `asset-manifest.json`）。本预设新增：当项目带有直接上传的参考视频时，在进入 plan 前由平台做一次确定性预处理，不调用 AI：

- 复用/抽取现有拆片脚本的能力：时长/分辨率/帧率（ffprobe）、切点候选、每镜前后截帧、可选 SRT 或本地 Whisper 转写；产物写到任务的只读上下文 `skills_producer/context/reference/`（含 `meta.json`、`cuts.json`、`frames/`、`transcript.json` 或空）。
- 原参考视频存放在拆片区（`data/breakdowns/<id>` 或等价项目外目录），不进入项目最终产物、不被素材分析当作可用素材、不进入成片。
- 参考预处理失败（缺 Whisper、无切点等）记录提示，继续创作，不阻塞。

### plan（首轮自动完整初稿）

一个连续 Agent 任务，内置任务书要求一次完成以下内容，**不输出交互暂停、不逐步确认**：

1. **参考分析**（有参考时）：
   - 直接上传的参考视频：打开 `context/reference/frames/` 截帧，结合逐字稿，写出 `reference-analysis.json`（口播/字幕摘要、分镜/镜头时间与画面、动效与节奏、视觉风格、可借鉴点）。写进方案/上下文供审稿查看。不要求套用 `chaipian` 的字段规范。
   - 选中已有拆片：注入现有拆片只读快照（镜头表/统计/总结），按同样方式在方案里概述参考要点；可选记录借鉴点，不强制逐镜对齐（不因缺 `referenceShift` 报警）。
   - 无参考：跳过。
   - 参考内容只借鉴结构/节奏/做法，原片画面、文字、声音不进入成片。
2. **脚本 + 方案**：`creative-script.json`（沿用现有脚本结构，按段落带 `sceneId`、时间、画面提示、素材引用）与 `creative-plan.json`（沿用 schema v2：理解、风格、素材匹配与缺口 `assets.needs`、逐镜草案、声音设计意图）。素材优先匹配用户已有素材；缺失项如实列入 needs/问题清单。
3. **HTML 动效工程**：生成确定性 HTML/CSS/JS 工程，每镜独立入口，遵守 NMT 页面协议（`ready` Promise、`renderAt(t)` 可乱序重复、`CUES`、固定随机种子、禁用真实时钟/`setInterval`、不依赖未固定外链）。字幕与镜内动效属于该镜入口/依赖；`studio-artifacts.json` 写 `engine: 'nmt'` 并声明 `nmt.scenes[sceneId].entry` 与依赖。`storyboard.json` 同步场景 id/起止/时长/口播/设计/素材。
4. **音效**：按 `sound-tools.json` 注册表自动准备：先查项目与共享音效缓存/素材库，有合适候选直接复用；没有合适候选时调用可用工具生成（Lumina 场景拟音 / 守拙 动画音效；earshot 用于检查与补充）。写入 `sound-plan.json`、cue 文件与 `audio/sound-review.json`；工具缺失或未运行如实记录，不阻塞。
5. **问题清单**：写出 `draft-issues.json`（分镜/素材/声音等遗留问题与建议），平台再合并确定性检查的 warnings（缺素材、契约不符、声音未检查等）。
6. **平台收尾**（Agent 结束后，同一 plan job 内）：
   - 收集/校验产物（NMT 索引、每镜入口、storyboard、script、plan、sound 文件）。
   - 用 NMT 渲染器逐镜渲染**预览视频**（按镜头缓存；同一交付质量参数，见渲染设计），并生成浏览器播放器。
   - 把 script、plan、初稿产物（artifactManifest、artifact、预览、播放器路由、问题清单、音效索引摘要、每镜内容哈希快照）存入 `revisions.plan`。
   - 计算 revision.hash 时同时绑定 plan、script 与初稿产物哈希；打开 `plan` 检查点，状态进入 `PLAN_REVIEW`。不打开任何中间确认。

任务书明确：除非确实缺少无法决定的必要信息，不要使用交互协议暂停；缺失项写进问题清单和素材需求，交用户集中审稿时决定。

### draft-update（审稿修改的局部更新）

方案审核前后所有「用户要改」统一走这里，一个内置 Agent 任务：

- 入口统一：
  - 初稿审稿页提交反馈/单镜意见；
  - 脚本段落修改（现有 `postScriptParagraph` / 脚本编辑）→ 转换为带目标段落/镜头与指令的更新请求；
  - 创作对话消息 → 转为反馈更新请求；
  - 已批准方案或成片审核阶段的返修/审片意见 → 针对具体镜头或全局的更新请求（有锁定的真实口播时沿用现有口播锁定）。
- Agent 在项目同一会话里工作：读最新脚本、分镜、工程与变更请求；只修改受影响内容（对应镜头 HTML/依赖、脚本段落、字幕、动效、音效 cue）；补缺素材或音效时优先复用缓存；更新 `creative-script.json`、`creative-plan.json`、`storyboard.json`、`studio-artifacts.json` 与问题清单。脚本始终是当前版文档。
- 影响定位由平台确定性完成，不依赖 Agent 自述：
  - 渲染器已按「镜头入口 + 依赖内容哈希」计算每镜缓存键；平台在每次初稿/更新后记录每镜内容哈希快照。更新后计算 `changedSceneIds`（镜头数据变化、依赖文件哈希变化、新增/删除镜头）。
  - 调用 NMT 渲染时，未变化镜头命中缓存（0 次截图），只对变化镜头重新截图；时间轴变化只影响拼接顺序与时间。
  - 声音只对 `changedSceneIds` 更新事件；未变化镜头的 cue 与音效文件保留；无合适新音效时复用旧实例或缓存资源。
  - 字幕与动效在镜内 HTML/依赖里，随所属镜头一起变化，不会全片重做。
- 收尾：更新 `revisions.plan` 的初稿内容与哈希；如果方案此前已批准，自动失效方案及其下游审批与 production/delivery 版本，回到 `PLAN_REVIEW`；若仍在审稿中只刷新待审版本。重新打开 `plan` 检查点后交用户继续审或批准。
- 保持会话连续：同项目同一 Agent 会话自动 resume（沿用现有 `project.agentSession` 机制），未变化镜头不重写。

### production（正式渲染 + 最终质检）

方案批准后自动进入，一次任务：

- 内置 Agent（resume 同一会话）做定稿整理与声音收尾：按注册表用心工具（earshot）做音画同步、音效真实性与混音检查，必要时补充/修正音效与 cue，写 `audio/sound-review.json` 与质检结论；工具缺失如实标注未检查。
- 平台用 NMT 渲染器正式渲染（同一交付质量与镜头缓存；未变化镜头直接复用初稿已渲片段），运行确定性质检：
  - 视频/音频流、画幅、帧率、总时长与分镜一致；
  - 音轨存在；音效 cue 文件存在且帧落在所属镜头范围内（音画时间可验证）；
  - 字幕：有口播且声明字幕的镜头存在字幕内容；无法核实的检查项标未检查而非通过；
  - 复用现有视觉 QA（黑帧、冻结、重复镜头）。
- 汇总 `qa-report.json`（每条：检查项、通过/警告/未检查、依据与工具），与成片预览一起进入 `DELIVERY_REVIEW`。

### export

沿用现有导出：校验批准哈希；用相同 NMT 质量参数与镜头缓存渲染（只补齐缺失/变化镜头，FFmpeg 拼接混音），写 `output/final.mp4`。不调用 AI；不改审批语义。

## 渲染设计（NMT 作为唯一路径）

- 本预设创建时固定 `renderTarget: 'nmt'`，不向用户展示渲染方式选项；校验要求 `studio-artifacts.json` 为 `engine: 'nmt'` 且为每个分镜镜头声明独立入口（`nmt.scenes[sceneId].entry`），否则列为问题清单并在审核时显示。
- **每帧只截图一次**：`motionBlurSamples` 固定按默认 1 执行；本预设不提供运动模糊多采样参数；若产物写了 >1，平台警告并仍按 1 渲染（或直接不采纳），避免隐形变慢。
- **同一交付质量贯穿草稿、成片、导出**：本预设的渲染预览、正式渲染、导出使用同一质量参数与镜头缓存（项目尺寸、固定 fps、同一编码质量），因此草稿审过的镜头片段在正式渲染/导出时可复用，只有变化镜头会重新截图。这是对现有 `quality` 区分 preview/final 的预设级收口（不影响其他预设）。
- **按镜缓存与局部渲染**：沿用 `renderHtml` 的镜头级内容缓存、FFmpeg concat 与 `muxAudio`；`renderScene` 支持审片后的单镜重渲。缓存保存在项目 `.runtime/nmt`，不作为审批产物。
- **浏览器实时预览与跳转**：沿用 `buildHtmlPlayer` 与 `/player/<project>/<revision>/index.html`：整片播放、选镜头、拖动时间轴到指定时间；审稿页提供「打开 HTML 实时预览」入口。正式交审与导出仍以 FFmpeg 生成的 MP4 为准。
- **确定性契约校验**：每镜入口提供 `ready`、`renderAt(t)`、`CUES`；寻址可重复、可乱序；禁止未固定外链；依赖显式声明。平台在收集阶段做结构校验，运行失败保留日志与已完成缓存并报告具体镜头/帧。

## 音效缓存与素材复用

- 复用现有素材库（`LibraryManager`，按 sha 去重、音频可试听、带来源/授权）与 `config/sound-tools.json` 分工（physical=Lumina、motion=守拙、review=earshot），不合成新模型、不写死具体工具命令。
- **共享音效资源 vs 镜头实例**：
  - 共享资源：项目内 `audio/sfx/` 下的音效文件 + `audio/sfx-index.json` 条目（稳定 `sfxId`、文件、内容哈希、标题/描述/标签、时长、来源与工具参数、授权/作者/链接，可带 `libraryAssetId` 指回共享素材库）。共享资源只存一份。
  - 镜头实例：`sound-plan.json` / `audio/sfx-cues.json` 中的事件，引用 `sfxId`，并记录所属 `sceneId`、`eventId`、计划/实际帧、裁剪（`sourceOffsetSeconds`）、时长、增益、对齐方式。多个镜头可有多个实例引用同一 `sfxId`。
  - 修改实例（时间、音量、裁剪）只改该 cue 并重混受影响镜头，不改共享文件；替换共享资源时生成新的音效版本/`sfxId` 并明确列出受影响的实例，确认后才切换引用，其他实例不被悄悄改动。
- **优先复用，不重复生成**：创作与局部更新前先查 `sound-library.json`（共享素材库索引）与项目 `audio/sfx-index.json`；语义匹配（描述/标签/类型）合适即复用（从素材库导出或引用项目已有文件），记录查询、候选与不采用原因；确无合适候选才调用工具生成。同一音效只生成/入库一次，多镜共用。
- **试听与选择**：审稿页/声音面板列出共享音效（可 `<audio>` 试听）与各镜头实例；素材库音频已有试听接口；提供从已有音效/库选择替换某 cue 的入口。
- **来源与授权**：每条共享资源保存工具/版本/实际命令与参数（生成类）、原 URL/作者/许可（库或外部类）、导入时间；第三方 Skill 自带目录保持只读引用，只把选用的单个音效文件复制入项目/素材库，不整库复制。
- **局部更新**：`resolveSoundEvents` 按 `changedSceneIds` 仅解析/更新变化镜头；未变化镜头的 cue、文件、混音输入保留；破损或缺失声音文件保留画面并列为问题，不宣称声音检查通过。

## 审稿界面

- **创建页**（只针对本预设）：
  - 标题「素材创作」；不显示渲染方式选择（固定 HTML/NMT），不要求专业参数；创作要求文案中性（不再默认「借鉴拆片复刻」）。
  - 「参考（可选）」区：可以直接上传参考视频（可选同时上传 SRT），也可以选择已有拆片或选择不使用；说明「有参考时借鉴结构与节奏，没有参考也可直接依据素材创作；原片不进入成片」。选参考视频时自动带出画幅建议但允许修改。
- **方案与初稿审稿页**（`PLAN_REVIEW`，复用并扩展现有分析页）：
  - 集中展示：脚本（现有 CreativeScript，可单段修改）、分镜/方案表、可播放初稿视频、打开 HTML 实时预览链接（跳时间/选镜头）、问题清单（平台 warnings + `draft-issues`）、素材缺口、声音列表（共享音效试听 + 镜头实例）。
  - 反馈入口：整体意见或指定镜头的修改意见；提交后触发 `draft-update`，页面刷新初稿并保留在 `PLAN_REVIEW`。
  - 批准按钮：确认方案与初稿（批准后自动进入正式渲染）。
- **成片审核页**：沿用现有 `ReviewWorkbench` 展示 NMT 成片预览；审片意见的返修对内置预设走同一套局部更新/单镜重渲路径；显示 `qa-report` 各项证据与未检查项。批准后导出。
- **素材库**：已有音频/音效试听与状态筛选；补充音效标签/来源展示与试听即可，不另建素材管理体系。

## 数据模型（最小增量）

- 复用的现有结构：`project.script`、`creative-script.json`、`project.revisions.plan`、`studio-artifacts.json`（nmt）、`storyboard.json`、`creative-plan.json`、`sound-plan.json`、`audio/sfx-cues.json`、`revisionHistory`、审批/失效机制。
- 少量新增：
  - `project.referenceSource`：直接上传参考视频时的来源信息（指向项目外参考存储）；已有拆片仍用现有 `referenceBreakdown` 快照。
  - `PresetDefinition.builtin` / `renderTarget`。
  - `revisions.plan.draft`：初稿产物索引、预览文件/播放器路由、问题清单、每镜内容哈希快照、音效索引摘要（不新建独立 revision/stage 体系）。
  - 项目内 `audio/sfx-index.json` 与 `audio/sfx/`（共享音效资源池）；`draft-issues.json`；`reference-analysis.json`（参考分析摘要）。
  - 素材库记录中音频已有字段扩展：`metadata.sound`（工具、参数、许可等来源信息），不建第二套素材库。
- 兼容已有项目：项目配置的阶段 skill 仍是旧 `video-talkcraft` 的 `chaipian-remake` 项目视为旧流程（或保留旧预设配置解析），不强行改成内置流程；新建项目走内置流程。旧拆片页与 `referenceBreakdown` 快照保持可读。

## 测试与验收

- 预设与流程：`chaipian-remake` 解析为内置预设、`flow` 为 `['plan','production']`、固定 NMT 目标；不再依赖 Talkcraft 能力/适配器。
- 首轮初稿：假 Agent 产出脚本/方案/storyboard/每镜 HTML 索引起，plan 任务一次执行即达到 `PLAN_REVIEW`，无中途交互停点；初稿包含预览产物与问题清单；方案未批准不能进 production；成片未批准不能导出。
- 局部更新与渲染缓存：修改一个脚本段/镜头后，仅变化镜头被重新截图，其他镜头使用缓存片段（检查 captures/renderedScenes/reusedScenes）；变化镜头的音效更新，其他镜头 cue 不变；审批按规则失效并重新打开方案审核。
- NMT 约束：每帧只截图一次（`motionBlurSamples=1`）；每镜独立入口必需校验；浏览器播放器可定位镜头与指定时间；导出复用缓存且输出画幅/时长/音轨正确。
- 音效缓存：相同音效多镜复用只存一份文件；实例改动不影响共享资源；共享资源替换列受影响实例；来源/授权字段落库；不整库复制外部音效目录；缺工具时如实标注未检查。
- 参考分析：上传参考视频自动预处理并产出参考分析上下文；不选参考/无参考也能创作；参考内容不进入成片。
- 现有回归：更新 `test/remake.test.mjs` 等受影响的旧断言；`npm test`、`npm run build`、`npm run typecheck` 通过；未做真实 Agent 全流程运行的部分如实报告，不把测试替身当真实 AI 验证。

## 明确的取舍与留给实现的决定

- 预设 id 继续用 `chaipian-remake` 以兼容，展示名和说明改为「素材创作」。
- 初稿预览与正式/导出统一使用同一渲染质量以复用镜头缓存；不提供预览画质/按帧率等专业参数。
- 参考视频直接上传在创建页完成；已有拆片选择保留作为兼容入口；自动参考分析用确定性预处理 + LLM 自行看图分析，不套用 `chaipian` 的规范与字段，仅复用其可用脚本能力。
- 修改入口统一为 `draft-update`，复用现有任务会话、消息、脚本编辑与审片意见接口，不新造第二套对话流程。
- 具体文件拆分、内置提示词措辞、素材库音效筛选接口字段、问题清单字段等由实现者决定，但不得把未执行检查标成通过，不得让平台提示重复写外部 Skill 的创作方法。

## 实现前已定问题（设计检查后的决定）

1. **无配音输入不依赖语音合成**：本预设不引入 TTS 依赖。用户提供配音/口播音频时以它为事实来源（沿用口播锁定）；只有文字需求或图片/视频素材时，产出无口播初稿（字幕 + 画面动效 + 音效），`requireAudio` 为 false，不把「音画同步」宣称通过，问题清单明确列出配音缺口。用户后续补配音可触发局部更新。
2. **统一交付质量**：本预设（`builtin` + `renderTarget: 'nmt'`）的草稿预览、draft-update 重渲、production 正式渲染、export 与单镜重渲统一使用 `final` 档编码（CRF 18，按项目尺寸，不加运动模糊采样），镜头缓存跨阶段复用，导出即为该质量下的成片，不再二次编码或重截帧。质量档按项目 preset 判定，只作用于本预设，其他 NMT 项目保持 preview/final 区分。
3. **修改路径分工**：`replan` 仍是用户显式要求的整片重新规划（重跑 plan）。脚本单段修改、创作对话消息、方案/初稿审稿反馈、以及方案阶段的 `revise` 统一路由到 `draft-update`；直接 `script/save` 也触发一次 `draft-update`（脚本先落盘再做受影响镜头更新）。方案批准后的成片审核（`DELIVERY_REVIEW`）中的审片意见仍走现有 `review-repair` 与单镜重渲，保留审片版本/回滚与既有审批失效语义，不因单镜返修退回 `PLAN_REVIEW`。
4. **局部预览失败仍可审稿**：plan 阶段或 `draft-update` 中某个镜头渲染失败（脚本错误、缺依赖、超时）不阻塞整体：平台保留失败镜头的日志与错误，用已成功渲染的镜头拼出部分预览（标明缺失镜头），打开 `plan` 检查点进入 `PLAN_REVIEW`，问题清单列出失败镜头与原因；批准需显式确认存在未成功渲染的镜头（与现有素材缺口确认同一机制）。后端提供按失败镜头继续渲染的入口。
5. **earshot 检查实际混音**：production 的顺序是「平台先用缓存渲染出成片预览（含混音）→ 内置 Agent 用 earshot 针对实际混出的成片/音轨做音画同步、真实性与混音检查并修正 cue 或补充音效 → 平台仅重混受影响镜头的声音/按需重渲变化画面 → 平台确定性质检」。`audio/sound-review.json` 与 `qa-report.json` 记录检查对象确实是哪一份实际混音文件；工具不可用或未执行时标「未检查」，不得写成通过。
