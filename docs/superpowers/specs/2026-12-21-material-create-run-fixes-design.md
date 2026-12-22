# MV 创作链路精简与生产效率改造 · 设计方案

日期：2026-12-21
工作目录：`/Users/xiaopeng/go/src/mv`
样本：`data/studio.db` 项目 `80ad5c61…`（`video-003-2`，`chaipian-remake`，job `abaa143f` / `dc7fdc31`）
对照：项目 `070202fa…`（`table-sop-complete`，多轮 keyframes/storyboard）、`/Users/xiaopeng/go/src/NMT-video-factory/video-001`（codex 直连，同一份口播与素材）、`chaipian/video-001`
相关：`2026-12-20-thin-platform-design.md`、`2026-12-21-material-create-design.md`、`docs/superpowers/plans/2026-12-21-activity-trace.md`

> 本次改造不是重建项目，不新增创作框架，不引入新的 Skills，不更换渲染引擎，不新增复杂的数据结构。
> 目标：解决创作耗时过长、AI 重复执行、产生大量无效中间产物、却迟迟无法输出可预览视频的问题。采用增量修改，先按真实瓶颈的改造收益排序，再动手。

## 1. 平台定位与底线

平台是工具集合、脚手架和规范化平台，减少用户的信息差，能一键式操作。它解决四件事：

| 用户痛点 | 平台提供 |
|---|---|
| 不会研究/安装 Skill、渲染工具 | 工具集成：浏览器、ffmpeg、python、运行时模块、音效工具、素材库、页面捕获一次解析、统一预检 |
| 不会写提示词、不会动画代码 | 创作辅助：上传素材 + 一句需求即可开始，平台把阶段边界、产物契约和工具入口讲清楚 |
| 每次重来、改一版整片重做 | 工程化：项目管理、素材管理、预览、渲染、局部修改、版本与审批可稳定复用 |
| 成功做法、组件、偏好留不下来 | 经验沉淀：素材库、风格库、动效组件库、拆片记录、历史成功案例复用 |

**反目标**：把创作过程的可控性当成生产力——状态机、结构化数据、阶段门禁、截图证据、反复修复循环，最后“40 分钟没有视频”。过程允许混乱，结果需要验收。

**底线（反退化）**：平台不能比 codex 直连更慢、更麻烦。任何环节如果平台比直连多此一举，就按直连的做法改。

## 2. 真实执行链路排查（基于现有运行记录与代码）

### 2.1 失败样本 `80ad5c61` 实测数据

| 环节 | 实际耗时/结果 |
|---|---|
| 启动 | 18:14:10 直接入队 `plan`；material 预设 `start()` 跳过 `analysis`，没有分析 job，素材清单扫描藏在 plan 开头 |
| 第 1 次 plan（`abaa143f`） | 3 分 03 秒（agent 181.5 秒），失败：`方案缺少镜头草案，不能进入审核`；Agent 把 `creative-plan.json` / `creative-script.json` / `draft-issues.json` 写进 `skills_producer/context/`，根目录没有产物 |
| 空等 | 18:17:13 → 18:32:41，**15 分 28 秒**无任务运行，需用户手动继续 |
| 第 2 次 plan（`dc7fdc31`） | 18:32:41 → 18:41:17，共 8 分 36 秒；agentDuration 436.6 秒（模型等待约 416.9 秒）；其中 Agent 自渲 18:37:52–18:38:36（44.6 秒）：`puppeteer-core` + headless chrome，`preview/cache/s01..s09` 共 1812 张 JPG 约 86MB，自混 `draft.mp4`（口播被压 14dB） |
| 平台渲染 | 18:40:03 起单线程 NMT 1080p 逐帧截图（约 0.37 秒/帧）；18:41:01 渲完 s01 168 帧；18:41:17 s02 43/331 帧时用户取消 |
| 取消后状态 | job 仍记 `completed`；9 镜全部写入 `failedScenes` 和问题清单「镜头渲染失败：用户取消」；`previews/` 为空；`draft.preview=null`；项目进入 `PLAN_REVIEW` |
| 总计 | 18:14:10 → 18:41:17 共 **27 分 07 秒**，有效创作约 3 分钟，没有平台可播放预览 |

对照项目 `070202fa`（`table-sop-complete`）：`analysis` 0.1 分钟、`plan` 3.1 分钟、`keyframes` 失败 53.8 分钟 / 成功 41.8 分钟、`storyboard` 失败两次（30 分钟等）/ 成功 41 分钟——逐阶段重启、重复理解素材和重复渲样片，单项目多轮返工数小时。

### 2.2 代码路径排查结论

| 排查项 | 现状 | 影响 |
|---|---|---|
| Agent 启动次数 / 会话切换 | 素材创作：`start()` 跳过 analysis，直接 plan；plan 若缺工程文件，自动再调一次 `plan-update`（同一 session 若存在）。默认流：plan → keyframes → storyboard → production 各是一个独立 job；仅当 `agent+skill` 相同才通过 `project.agentSession` 续接，否则新会话。`audio-review` 可再跑 2 轮；每条审片意见单独 `review-repair` | 阶段重启、上下文重建、重复读规则 |
| Skills 重复加载 | 每次新会话的 `skillTaskPrompt` 都要求读 `SKILL.md`；续接 prompt 仍拼 `commonPrompt`（sharedToolsNote、interactionProtocol、presetGuidanceNote、referenceBreakdownNote、styleNote、sourceDiscipline、workspaceGovernance）；material 任务书与 Skill 原生规范存在重复/冲突；`scaffold/shots/s1.html` 是 18 行黑底白字占位，Agent 照它抽出 9 镜同构卡片 | 重复 Skill 加载、风格被占位示例带偏 |
| 逐镜头重复完整流程 | 默认流 keyframes 阶段会先做到分镜与关键帧，再自动入队 storyboard 只渲首镜，production 再整片；material 的 `production` 若初稿自检不过还会再次调用 Agent | 重复生成、重复渲 |
| 多轮审查 / 截图 / 修复循环 | `creative-stage` 每次渲染后 `runVisualQa` 抽帧、`ensureStoryboardKeyframes` 兜底 SVG、`review-repair` 单条意见调一次 Agent 并重渲单镜；问题清单、报告和截图进入审批材料 | 审查阻塞预览、循环耗 token |
| 预览前强制完整渲染 | material 初稿在 `PLAN_REVIEW` 前必须同步跑完 NMT 整片渲染，取消就无预览；默认流与 comp 也是先生成 MP4 再进审核；`ReviewWorkbench` 只有 NMT 有 HTML 实时预览链接，OneTake `comp.html?play`、Remotion timeline/native player 未在审核台暴露 | 没有可播放视频前长时间等待 |
| 非必要中间产物 | `ai_runtime/`（每项目 codex-state 复制 auth.json/约 68MB）、`skills_producer/context/` 全套工具与 scaffold、Agent 自建 `preview/` 栈（1812 张 JPG 86MB + profile/tmp + draft.mp4 + render-preview.cjs）、日志/报告/QA 帧未按时清理 | 磁盘膨胀、任务被阻塞 |
| 渲染耗时 | NMT：单浏览器单 page 顺序 `seek` + `screenshot`，0.37 秒/帧，60.4 秒 30fps 全片约 11 分钟；CRF preview 25 / final 18。OneTake `render.py` 已支持 `--workers`（cores−2 上限 8）、自适应运动模糊（`window.__motion`，`--samples-min 4 --samples-max 48`）、草稿 1080p30 ≠ 成片 4K60、`--resume` 帧续渲；平台已传 `--workers`，但预览仍走默认 180° 快门+多采样。Remotion timeline：`renderMedia` `concurrency:1`、preview 0.5 倍 scale/CRF 28、final 1 倍/CRF 18，且 `buildTimelinePlayer` 后仍同步渲完整 MP4。Native：preview 先打 `@remotion/player` 再渲 `renderMedia` | 首次预览慢 |
| 取消/部分失败语义 | NMT 取消抛 `用户取消`，`renderDraftPreview` catch 把全部镜头标记失败；job outcome 在取消时仍为 completed；部分失败仅在 `partial:true` 时收集，取消不区分 | 脏状态、重试成本高 |

### 2.3 各环节耗时拆分（`80ad5c61`，单位：秒）

| 类别 | 用时 | 说明 |
|---|---|---|
| Agent 执行（模型等待 + 自检） | 181.5 + 436.6 ≈ 618 | 含两次 plan；第 2 次模型等待约 417 秒 |
| 其中 Agent 自渲/自截帧 | 44.6 | 1812 张 JPG + draft.mp4，属于平台应代替的无效工作 |
| 素材处理 | 首次扫素材并入 plan 开头，未单列；参考分析未生成 | 缺独立 analysis 产物 |
| 代码/工程生成 | 已含在 Agent 执行内 | 9 镜卡片模板，未用上传的设计图/视频 |
| 审查/截图 | 平台初稿自检为确定性脚本；视觉 QA 在正式制作才跑 | 初稿阶段缺少轻量关键静帧校验 |
| 浏览器截图/视频渲染 | 平台 NMT 单线程约 0.37 秒/帧，63 秒渲完 168/1812 帧后被取消 | 全片预计约 11 分钟 |
| 空等 | 928 | 两次 plan 之间 15 分 28 秒无进展 |
| 用户等待合计 | 27 分 07 秒 | 结束时无平台可播放预览 |

## 3. 目标与非目标

**目标**
1. 首次完整可播放预览尽快产出：默认流程所有预设都能先拿到可播放预览（NMT 播放器或 MP4 预览、OneTake `comp.html` 实时浏览器预览、Remotion Player 实时预览），再谈优化。
2. 一个主创作会话连续完成整片：不因阶段切换重启会话、不重复读 Skill、不逐镜开新会话。
3. 平台不再替模型规定创作方法：保留用户/模型选择 Skills 的能力；创作细节遵循 Skill 自身规范；允许模型自主决定策划、素材准备、分镜、动画的顺序。
4. 客观检查由程序完成；AI 视觉检查用关键帧抽样并限制轮次；主观优化留给用户看初版预览后决定。
5. 渲染复用现有 OneTake / Remotion / FFmpeg 实现：预览低成本、导出高质量；局部修改只影响相关片段；保留已生成的可播放产物。
6. 产物分层清楚：脚本、分镜、素材、代码、视频保留；截图证据、运行日志、调试文件是临时运行产物，不作为交付物。

**非目标 / 不列为验收项**
- 不新增工作流引擎、Agent 框架、渲染引擎、大型配置。
- 不硬编码任何项目文件名（如 `timestamps.json`、`welcome.mp4`、`D01_v02_*`）、镜数或素材类型。
- 不改变 AGENTS.md 审批语义：方案审核后才能制作、成片审核后才能高清导出；返修失效审批；Agent 不能替用户批准；不把未执行检查写成通过。
- 不要求复刻参考片，不强制逐镜对齐参考。

**反目标（出现即失败）**
- 用户上传的视觉/视频素材没进画面、该有字幕时没有、多镜共用同一模板。
- Agent 自建渲染脚本、逐帧截图缓存、自渲预览、自建播放器。
- 预览前阻塞等待完整渲染；空等、重复渲染、无进展不终止。
- 取消后脏状态；把取消写成镜头问题；把未执行的检查写成通过。

## 4. 改造设计（增量，按影响排序）

### 4.1 精简 Agent 调度

- **一个主创作会话**：project 级保存 `agentSession`（agent + skill + sessionId）。analysis（平台确定性，不调 Agent）→ plan → draft-update / 审片返修 / production → 导出均优先复用同一会话；只有用户主动切换 Agent/Skill 才新开会话。
- **取消不必要的阶段重启**：material 的 `plan` 一次连续完成方案 + 初稿工程 + 问题清单；缺失必要工程文件时在同一会话自动补做一次（已有 `plan-update`，改为明确提示缺失文件路径而不是报“缺少镜头草案”）。默认流保持 `keyframes → storyboard` 自动衔接，不额外拉起新会话。
- **提示词分层**：首轮给 Skill 入口（`SKILL.md` 路径）+ 平台最小适配契约 + 可用工具/素材清单；续接轮只给本轮增量（阶段、改动、上下文路径），不再重复拼接 `sharedToolsNote` 等整段规范；平台契约与 Skill 原生规范去重，平台只描述“平台消费什么文件、渲染协议是什么、边界是什么”，不重复讲解创作方法。
- **保留 Skills 选择能力**：不禁止读取本机已安装 Skills；material 任务书显式列出可读的方法入口（现有 Skill 路径、拆片/参考分析产物、平台确定性工具），由模型决定用不用、怎么用。material 是否 `minimalResources` 由用户/预设决定，默认保留执行器已安装能力。
- **禁止 Agent 自渲染**：任务书明确“不要自建渲染脚本、逐帧截图缓存或播放器；需要看画面用平台提供的关键静帧工具（§4.4）”；平台收集前检测 `preview/`、自建 `.mp4`、自建播放器/缓存等越界产物，清理并写入问题清单，不作为平台预览。
- **素材理解只做一次**：analysis 产出的 `asset-manifest`、参考分析（切点/截帧/逐字稿/镜头表/统计）与风格/素材库索引只读注入，各阶段复用，不重复扫描/阅读。
- **Token 观测**：每次 Agent 调用记录 `usage`（含缓存/未缓存 token）到 job 与项目汇总，作为验收指标；不再依赖估算。

### 4.2 精简流程约束

- **保留**：项目管理、任务队列、素材管理、审核台、预览、渲染、导出、局部修改、审批与哈希绑定。
- **保留必选审批**（AGENTS.md）：方案审核（`PLAN_REVIEW`）后才能进入制作；成片审核（`DELIVERY_REVIEW`）后才能高清导出。onetake 保持 `plan → production` 不设首镜闸门；默认流保持 `plan → 分镜/首镜 → 成片 → 高清导出` 的对外流程，但内部中间阶段不再作为“产物齐全才能推进”的硬门禁。
- **方案/脚本/分镜/检查报告改为可选或按需中间产物**：
  - `creative-plan.json` / `creative-script.json` 仍是审核台消费的统一视图；模型未产出时平台用已有素材与工程信息生成最小摘要并标注来源，不因缺文件失败；
  - `storyboard.json` / `studio-artifacts.json` 是渲染所需的索引文件（平台渲染消费），由平台在收集阶段从现有工程推导/兼容读取；缺省字段给默认值并在问题清单提示；
  - `check-material-draft`、QA 报告、`draft-issues.json`、`reference-analysis.json` 是可选检查/说明产物，缺失不阻塞预览和审核推进。
- **首要目标是最快生成完整可播放视频初版**：material 的 plan 阶段结束即产出可播放初版并进入 `PLAN_REVIEW`；不再要求“结构化产物齐全才生成预览”。默认流的 storyboard 阶段先产出可播预览交用户审核，不再在首镜阶段重复跑长流程。
- **material 启动流程**：`start()` 不再跳过 analysis；material 的 `analysis` 是平台确定性阶段（扫描素材清单/元数据、参考视频分析或复用已有拆片、生成风格/素材库索引），完成后自动入队 `plan`，用户无需操作。进度条第一步以 analysis job 完成为准。
- **失败/取消/续跑**：任何 Agent 失败保存会话 id，重试优先 resume 同会话；用户取消时 job 状态 `cancelled`，不把镜头写入 `failedScenes`，不把“用户取消”写成镜头问题，项目回到可重试状态，保留缓存与已生成文件；部分失败只记录失败镜头，成功镜头缓存保留。

### 4.3 预览与渲染优化（复用现有引擎）

#### NMT HTML 渲染器（`apps/renderer/src/nmt.ts`）
- **并行截图**：单浏览器内开多个 page（或按 CPU 开多个 browser 进程），按帧切片并行 `seekHtmlPage` + `screenshot`；默认 worker 数 `min(6, cores-2)`，支持 `STUDIO_NMT_WORKERS` 覆盖。保持同一确定性协议（`window.ready`、`window.renderAt(t)`、`window.CUES`、虚拟时钟、禁止 `setInterval`、拦截外链）。
- **预览低成本 / 导出高质量**：
  - preview/pilot：截图设备像素比 0.5（布局仍按 1080p 逻辑坐标，避免布局变化），编码 `libx264 -preset veryfast -crf 26`；
  - final：1x 设备像素比，`-preset fast -crf 18`；
  - 预览缓存与最终缓存按 `quality` 分键，最终导出可复用同 quality 缓存；同镜内容哈希命中即复用，不重截。
- **进度日志**：输出与 `parseRenderProgress` 兼容的 `N/M  Ss` 或 `N frames on nw workers` 格式，避免前端进度条依赖逐帧日志刷库。
- **默认预览更快**：NMT 预览不再强行 1080p 全量截图；输出尺寸保持标准视频画幅（由 ffmpeg 统一 scale 到声明的宽高），确保 `validateVideo` 画幅/帧率/时长校验兼容。
- **播放器**：`buildHtmlPlayer` 生成 `/player/<project>/<job>/index.html` 实时预览（整片/选镜/拖动/与音频同步），预览阶段即生成并展示；NMT 审核页在初稿与成片阶段都显示“打开 HTML 实时预览”。
- **单镜重渲与局部修改**：沿用按镜内容哈希缓存与 `renderScene`，只渲变化镜头、只更新变化镜头声音事件；保留已有缓存片段。
- **取消/部分失败修复**：取消时中止所有 worker 并清理临时帧，不把取消计入 `failedScenes`；`renderDraftPreview` 区分取消与真实失败；job 状态准确标记为 `cancelled`。

#### OneTake comp 渲染（`render.py`，复用不重写）
- **浏览器即时播放**：`comp.html` 本身支持 `?play` 实时循环和 `?t=秒` 定格；平台 `/player` 路由扩展为可服务 comp 工程文件（或在预览阶段生成指向 comp 的 player 入口），审核页为 comp 产物显示“打开 HTML 实时预览”。生成 `comp.html` 后即可在浏览器查看，不必等完整 MP4。
- **运动模糊多采样分档**：
  - 草稿/预览：传入低开销参数，例如 `--workers <n> --samples-min 2 --samples-max 8 --gap 12`（保留轻微运动模糊，显著减少移动帧采样截图数；静止帧仍自动跳过）；可选 `--scale 0.5` 输出 960×540 快速预览（画幅校验按半分辨率容忍），避免预览阶段跑 1080p 全部多采样；
  - 最终导出：`--final`（3840×2160 60fps）+ 默认自适应高采样（`--samples-min 4 --samples-max 48`、`--gap 6`），仅成片审核通过后执行。
  - 保留 `--resume` 帧续渲与现有 `compRenderWorkers` 并行；保留现有渲染缓存清理策略。
- `comp.html` 生成后立即进入预览审核，不再把整片草稿渲染作为提交审核前置条件；草稿 MP4 可按需后台生成或延后到用户点播放时渲染。

#### Remotion timeline / native
- **实时预览优先**：`buildTimelinePlayer` / native `@remotion/player` 在产物收集后立即构建并暴露审核台入口；预览阶段禁止将完整 MP4 渲染作为审核前提。
- 审核台默认用实时 Player 播放；仅当需要逐帧视频/下载时再渲染低清 MP4（timeline：`scale 0.5`、preview CRF 28，`concurrency` 提高为可用 CPU 并行，而非固定 1；final：`scale 1`、CRF 18）。
- 局部修改沿用 `frameRange` 单镜重渲与 `renderScene`；高清单镜不影响其他镜头。

#### 渲染耗时目标（实测验收）
- NMT 60 秒 1080p 预览（约 1812 帧）：6 worker + 半分辨率低成本模式目标 ≤ 90 秒；单镜 168 帧 ≤ 15 秒。
- OneTake 草稿预览：并行 worker + 低采样参数，目标较改造前显著下降（以同一 comp 实测为准）；最终导出仍为标准高质量。
- Remotion timeline 预览：实时 Player 打开即看；如需 MP4，低清渲染目标 ≤ 60 秒。

### 4.4 精简审查机制

- **程序客观检查（保留且自动化）**：文件/路径/契约校验（`checkMaterialDraft`、`validateHtmlDraft`、`validateVideo`、ffprobe 时长/帧率/尺寸/音轨）、字幕时间越界、音效事件落镜检查、黑帧/冻结/重复检测（`runVisualQa`）、哈希与审批一致性。结果写入问题清单，作为提示/警告，不阻塞预览生成。
- **AI 视觉检查**：改为关键帧抽样检查（每镜抽首/中/末或按方案关键节点 1–3 张，平台用现有渲染协议生成静态 PNG），默认最多 1 轮主动检查修复；检查结论写入问题清单。禁止为了生成截图证据、审查报告或形式化规范持续阻塞预览。
- **主观优化交由用户**：初版预览进入审核台后，由用户逐帧/圈注/提意见；用户意见触发局部修改，不自动无限修。
- **关键静帧工具**：新增平台确定性 CLI（复用 NMT/ffmpeg 能力，按给定时间点输出单帧 PNG 到临时目录），作为 Agent 查看画面的唯一途径；限制调用张数（如上限 12 张/轮）并把图片路径返回给 Agent，避免自建浏览器截图。
- **不把未执行的检查写成通过**：earshot 音频校准仍由用户可选触发；静态 QA 警告原样展示。

### 4.5 规范产物管理

- **保留有创作价值的产物**：`creative-plan.json`、`creative-script.json`、`storyboard.json`、`studio-artifacts.json`、每镜 HTML/CSS/JS 及依赖、音频/音效文件与索引、最终/预览视频、审核意见与版本。
- **临时运行产物**：`ai_runtime/`、`skills_producer/context/`、`.runtime/`、`.studio-tmp/`、`.studio-render/`、Agent 日志、QA 抽帧、截图证据、浏览器 profile/tmp、Agent 自建 `preview/` 等归为临时运行产物；任务结束按现有 `cleanupJobTempDirs` 等策略清理，不作为交付物，也不进入产物哈希/审批材料（审核需要的预览复制到 `previews/<jobId>.mp4`）。
- **经验沉淀复用**：优先复用 `data/library`（素材/字体/风格）、风格库 `injectStyleContext`、动效组件库 `motion-registry`、拆片记录 `data/breakdowns` 与历史成功案例；plan/制作阶段只注入索引与路径，不重复生成已有组件。
- **预览可播放产物保留**：平台预览（NMT 播放器 / MP4 预览）、OneTake comp 实时页面、Remotion player 均放在项目可访问路径并保留，供审核台与用户反复查看。

### 4.6 素材自适应与动态质量校验（不写死文件名）

所有判断以项目实际 `asset-manifest`、分析结果与用户需求为准：

- 存在可用视觉素材（图片/设计图/参考图/风格图）→ 应被镜头引用进画面，不得闲置；存在视频素材 → 优先使用真实视频帧/序列（或说明抽帧原因），不以静态关键帧冒充视频。
- 存在口播且有时序数据（逐词/逐句时间、字幕时序、已有时序稿任一）→ 镜头切点/标题落定/动作对齐说话与停顿，并生成与口播一致的逐句字幕；无时序数据时按已有字幕/文稿/口播时长分段并标注不确定，不编造时间。
- 多镜不得共用同一页面模板/同构；每镜应有与分镜一致的构图变化、入场或动作。
- 动态校验（存在才检查）：未使用可用视觉素材、有时序/字幕条件但无字幕、模板同构/无画面变化/无动作、有视频只贴静态图且未说明、契约/路径/音效引用缺失。命中项以问题清单展示，不写成通过。
- 参考标杆 `video-001` 只作质量参照，不作为所有项目的硬性结构。

## 5. 增量实施步骤（按影响排序）

### 阶段 1：渲染与预览（收益最大，独立可测）
1. `apps/renderer/src/nmt.ts`：多 page/多 worker 并行截图；preview/final 分辨率与 CRF 分档；进度日志对齐 `parseRenderProgress`；取消时中止并清理临时帧，不把取消写入 `failedScenes`；缓存键包含 quality/settings 并保持单镜复用。
2. `apps/server/src/material/draft.ts`：`renderDraftPreview` 区分取消与渲染失败；取消时返回 cancelled 且不列问题；预览生成后 `draft.preview` 与 `playerUrl` 正常写入；初稿渲染失败不阻塞结构化方案进入审核（预览可为空并给出可继续按钮）。
3. `apps/server/src/artifacts/renderer.ts`：`renderComp` 预览传低开销参数（`--samples-min/--samples-max/--gap`，可选半分辨率），final 用 `--final` 高采样；`renderScene` 单镜缓存复用。
4. `apps/renderer/src/engine.ts` + `artifacts/renderer.ts`：timeline/native 预览优先构建 Player；`renderTimeline` 提升并发度（不再固定 `concurrency:1`），预览低清参数保留。
5. `apps/server/src/index.ts` `/player` 路由与 `ReviewWorkbench.tsx`：支持 comp 工程/实时播放链接；NMT/timeline/native/comp 都显示“打开 HTML 实时预览”；审核台逐帧/圈注/版本功能保持不变。
6. `apps/web/src/components/render-progress.ts`：兼容 NMT 并行进度输出。

### 阶段 2：素材创作主链路与 Agent 调度
1. `apps/server/src/workflow/project-ops.ts`：material `start()` 入队 `analysis`，`runAnalysisStage` 支持 material 的确定性分析（素材清单/参考视频分析/索引）后自动 `enqueue(plan)`。
2. `apps/server/src/material/agent.ts` / `prompt.ts`：移除空白/占位引导，禁止预置空的契约文件到可用于写作的位置；任务书精简为平台适配契约 + 工具清单 + 可读技能/方法入口 + 禁止自渲染边界；续接轮只给增量；记录 `job.usage`。
3. `apps/server/src/material/draft.ts`：plan 阶段目标改为“尽快产出可播放初版”；缺失文件自动同会话补做一次；缺失方案/分镜时兼容推导或生成最小视图，不再因缺 `creative-plan.json`/镜头草案报错失败；初稿预览可播放即入 `PLAN_REVIEW`。
4. `apps/server/src/material/scaffold/`：删除或替换 18 行黑底白字占位页面，避免诱导同构卡片模板（可换成使用真实素材、多图层、时间驱动、字幕的示例或仅留说明）。
5. `apps/server/src/material/update.ts` / `production.ts` / `review-repair.ts`：所有阶段优先复用同一 `agentSession`；局部修改严格按内容哈希只重渲变化镜头；取消语义修复。
6. 越界产物检测：收集前识别 `preview/`、自建 `.mp4`、自建播放器/截图缓存并清理，写入问题清单。

### 阶段 3：流程约束与审查精简
1. `apps/server/src/workflow/creative-stage.ts`：阶段门禁只保留 AGENTS.md 要求的方案/成片审批；keyframes/storyboard 内部自动衔接；中间产物缺失给默认值与提示，不阻断推进；清理每次重复注入的重复规范文案。
2. `apps/server/src/skills/task-prompt.ts` / `shared-tools.ts`：平台提示与 Skill 原生规范去重；stage contract 只保留平台消费的索引与渲染协议；续接任务短提示。
3. 关键静帧工具：实现平台 CLI（复用浏览器/渲染协议），接入 material 可用工具说明；限制张数。
4. `apps/server/src/material/qa.ts` / `qa/visual.ts`：程序检查保留并输出问题清单；AI 视觉检查改为关键帧抽样（最多 1 轮），不阻塞预览。
5. `apps/server/src/workflow/job-runner.ts` / `stage-handlers.ts`：取消语义与状态记录；临时产物清理（含 Agent 自建 `preview/`、自建缓存、codex 临时文件）；报告与截图不作为审批前置。

### 阶段 4：验证与实测对比
1. 单元/集成测试：更新并新增覆盖——NMT 并行与单 worker 画面一致、缓存跨阶段复用、取消不污染 failedScenes、半分辨率预览校验通过、comp 预览参数与播放路由、timeline player 即开即看、material `analysis → plan` 自动链、单会话复用、任务书不含占位/重复规范、关键静帧工具、动态校验不写死文件名、产物清理。
2. `npm test`、`npm run build`、`npm run typecheck` 全绿。
3. 同素材、同模型、同 Skills 的改造前后实际运行对比（见 §6），保存真实可播放视频产物与运行数据。

## 6. 验收指标与对比方法

**改造前基线**（`80ad5c61`，`chaipian-remake`，codex，同一份 `data/uploads/video-003` 素材）：
- 首次完整预览耗时：**无**（27 分 07 秒结束时无平台预览；平台渲染 63 秒只完成 168/1812 帧）
- Agent 调用次数：2 次 plan（加 1 次自动/手动续跑）
- Token 消耗：按 job `usage` 统计改造前缺失——改造后先接入统计再用同模型重跑
- 重复加载 Skills 次数：每次新会话至少 1 次完整 Skill/规范注入（material 曾读取外部 `table-video` planning）
- 截图次数：Agent 自截 1812 张 JPG + 平台 168 张 PNG = 1980
- 视频成片质量：无平台可播放预览；9 镜同构卡片模板、未使用用户设计图/视频、无字幕
- 局部修改耗时：未验证

**改造后目标与实测指标**（同一素材、同一模型、同一 Skills）：
| 指标 | 测量方式 | 目标 |
|---|---|---|
| 首次完整预览耗时 | 从点击开始到审核页出现可播放预览（NMT 播放器/MP4） | 显著低于基线；NMT 1812 帧预览 ≤ 90 秒，全链路不再有 15 分钟空等 |
| Agent 调用次数 | job 统计 | 主创作 1 次连续会话（失败自动续跑同会话） |
| Token 消耗 | job `usage` 汇总 | 无重复 Skill 加载、无重复素材理解、无自渲 |
| 重复加载 Skills 次数 | 任务 prompt / rollout 检查 | 首轮 1 次，后续续接轮 0 次 |
| 截图次数 | 渲染器 captures + 关键静帧工具计数 | 仅平台预览帧 + 有限关键静帧（如 ≤ 12 张/轮），无 Agent 自截 |
| 视频成片质量 | 人工与客观检查：真实素材使用、逐句字幕（有时序时）、镜头差异与动作、音画同步、可播放 | 对标 `video-001`：使用上传视觉素材、带口播与字幕、各镜有差异与动作、音效对齐 |
| 局部修改耗时 | 提交单镜/整体意见到新预览可看的时间 | 只重渲变化镜头，未变镜头命中缓存；明显快于整片重渲 |

**对比执行方式**：用 `data/uploads/video-003` 创建 `chaipian-remake` 项目，使用同一默认模型与可用 Skills 跑改造后链路；记录 DB job 的 `createdAt/finishedAt/agentDurationMs/renderDurationMs/usage`、日志进度、captures 数、生成文件与可播放视频路径；与 §2 基线同表对比。若因外部模型服务波动无法精确复现，如实报告并给出分环节耗时拆分。

## 7. 已做的决定（不再请示）

1. 保留 AGENTS.md 的两道必选审批（方案、成片），取消其余非必要中间门禁；中间产物可选/按需。
2. 不禁止使用现有 Skills，平台显式提供入口，模型自主选择方法与顺序。
3. 预览优先实时可播放（NMT 播放器、OneTake `comp.html`、Remotion Player），完整 MP4 不再是审核前置。
4. NMT 渲染并行 + 半分辨率低成本预览；OneTake 预览低采样/草稿、成片 `--final` 高采样；Remotion 预览优先 Player、final 才高清。
5. 删除/替换误导性占位 scaffold；不预置诱导写错的空契约文件。
6. 临时运行产物与交付产物分离并清理；截图证据/日志/报告不阻塞审批。
7. 不新增工作流引擎/Agent 框架/渲染引擎/大型配置；所有改动在现有模块内增量完成，并保持其他预设兼容。

## 8. 风险与兼容

- 修改 NMT 并发需保持确定性页面协议；并行 page 内存占用需按机器核数/内存控制（默认上限 6）。
- 半分辨率预览需通过 `validateVideo` 的半尺寸容忍规则，并确保审核台按声明画幅显示。
- comp 实时预览需处理 `comp.html` 相对依赖路径与 `/player` 路由安全边界（仅允许项目工作目录内文件）。
- 取消语义调整需同步 `job-runner`、`material/draft`、`history` 与前端状态显示。
- 现有测试（363 个）中涉及 material 质量档、渲染参数、flow 的断言需随新行为更新并补充新测试。
