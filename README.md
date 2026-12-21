# AI Video Studio

AI Video Studio 是本地 AI 视频制作工作台。选择 Agent 和已安装的 Skill，提供创作要求与素材，由 Skill 按原生方法制作；平台提供共享资源、连续任务会话、审核与交付。

## 平台的职责

- **共享资源**：素材库、动效注册表、字体、音效、风格与参考作品，供不同项目复用。
- **共享运行环境**：本机浏览器、Python/FFmpeg、Node/Remotion 运行时、截图与素材检索工具。统一提供实际路径，保留 Skill 自己的依赖布局。
- **执行与恢复**：管理 Codex/Claude 的连续会话、长任务、日志、用时和失败恢复。复用已安装插件与本机代理配置。
- **导演工作台**：方案审核、按预设需要的分镜/首镜审核、成片审核、圈注返修、版本与高清导出。

制作方法、目录、状态文件、脚本、质检和渲染工具由 Skill 自己决定。平台任务消息只提供用户要求、当前审核节点、共享工具位置、工作区权限与适配产物契约；完整任务数据位于 `skills_producer/context/task.json`。Skill 可以保留原生工程，在需要交审时登记少量适配产物。

能力检测显示本机实际可用资源及缺项，供用户选择和 Agent 自行调整。方案审核与成片审核由用户完成，返修失效相应审批；其他节点由制作预设的 `flow` 声明。

## 启动

```sh
cd /Users/xiaopeng/go/src/mv
npm run setup
npm run check
npm run dev
```

打开 http://127.0.0.1:5173 。Node >=22.18；当前本机 Node 25。前端 React + TypeScript + Vite，后端 Node + TypeScript + SQLite。依赖复用本机 Talkcraft runtime，不修改共享 Skill 安装，不在共享 runtime 运行 npm install。

## 工程目录

```text
AGENTS.md
apps/web/src/{pages,components,api}
apps/server/src/
  routes/          本地项目 API、SSE 与素材来源 API
  workflow/        machine.ts、guards.ts、transitions.ts
  jobs/worker.ts   持久化队列调度
  agents/          Codex 与 Claude 执行、进程管理与写入隔离
  skills/          能力检测(detect)、注册表(registry)、预设(presets)、能力规划(capability-planner)、适配器
  assets/          统一素材分析(analyzer)与素材来源 providers（local/manual/upload/web/page-capture/openverse）
  artifacts/       实际文件发现、标准化、校验与哈希
  database/        SQLite
  config/          插件注册表
  media/           媒体质量校验与关键帧工具
packages/shared/        数据类型、Skill 能力词汇、时间轴协议(timeline.ts)与运行时协议
packages/timeline-engine/ 时间轴校验、编译、时间推导、动画与动效组件注册表（纯数据，无 JSX）
packages/motion-library/  可复用动效组件（标题、字幕条、计数、图表、代码块…）
packages/themes/          字体、颜色、字幕风格（studio / paper / ink-press）
packages/media-utils/     FFprobe 探测与 SRT → 帧解析
apps/renderer/            唯一的共享 Remotion 工程（index.tsx + TimelineVideo）
  src/legacy/             Skill 原生 Remotion 工程的兜底渲染路径
data/uploads/<上传目录名>/  用户上传目录（例如 video-001）：只保留用户原始素材与平台确认后的新增素材，不写入方案、脚本或 Agent 临时文件
  found/               检索/补充并确认的外部素材（Agent、Openverse、网页、手动补充等按来源子目录保存）
projects/<用户素材目录>/ 项目工作区与产物：目录名使用创建项目时选择的素材文件夹（如 projects/audio），不再使用随机项目 ID；Agent 各阶段共享同一工作目录，不建每任务 scenes 快照
  asset-manifest.json  素材清单（客观信息 + 标注过的 AI 推断）
  creative-plan.json   已批准的创作方案（含素材需求与缺口）
  creative-script.json 动态创作脚本（贯穿规划、对话、分镜与制作持续修订）
  storyboard.json      分镜（镜头、时长、素材、设计说明，由 Agent/制作阶段产出）
  timeline.json        可选：分镜阶段产出的轻量时间轴 sidecar（图层数据，不是工程）
  public/assets/       当前阶段素材副本（供 Agent/Remotion 读取）
  keyframes/           视频关键帧
  previews/            审核预览
  output/final.mp4     审批后的高清导出
  .studio/             平台审核元数据与运行记录（不参与产物收集）
 data/studio.db         状态、审批与任务
 data/skill-registry.json  Skill 能力清单与来源版本
 data/uploads/<project>/_manual  用户手动补充素材
config/adapters.json
```

旧版 `.studio/` 保留作回滚备份。迁移命令 `npm run migrate` 仅在新数据库不存在时复制旧库，绝不覆盖新库。本次旧库没有视频项目，无需迁移旧项目产物。

## 渲染架构：按原生产物选择引擎

时间轴项目复用公共组件与共享引擎；原生 Skill 工程使用自己的源码、合成与渲染器。

- `apps/renderer/src/index.tsx` 是共享时间轴引擎入口。它只用一套 Composition：`Composition` 的 fps、画幅和时长由 `inputProps.timeline` 里的时间轴经 `calculateMetadata` 推导，所以同一个 bundle 能渲染任意画幅、帧率和时长。
- 共享 runtime 通过 `STUDIO_RUNTIME_MODULES`、`NODE_PATH` 提供。原生 Skill 保留自己的依赖目录和链接；平台渲染器还可通过 webpack 与 esbuild 解析共享模块。
- 打包结果按引擎源码指纹缓存在 `cache/remotion-bundles/<fingerprint>`，源码不变就复用；只保留最近两版。素材不进 bundle：渲染时用本地 HTTP 服务同时提供 bundle 与项目的 `public/`，`staticFile('assets/...')` 直接读到项目素材。
- 共享时间轴模式使用 `storyboard.json` 和可选的 `timeline.json`。分镜阶段可以完全不写 React 源码；数据里的图层支持 `text / image / video / callout / chart / code / motion`，`transitionIn` 支持 `cut / fade / wipe-left / slide-up`，`motion.component` 只能取动效库注册的真实组件（kinetic-title、lower-third、count-up、caption-stack、progress-bar、bar-chart、code-block、terminal-type、logo-lockup、callout-badge），未知组件在渲染前报错。
- 时间轴以每镜时长为唯一事实来源，绝对帧由 `sceneTimings()` 推导；音轨与字幕越界会被裁剪并作为警告记录。
- 没有 `timeline.json` 时，编译层只按分镜素材生成**结构占位**，并把 `placeholder: true` 与「尚无真实画面设计」写进审核警告——审核界面会显式提示，不会把占位说成成片。
- `studio-artifacts.json` 支持共享时间轴、原生 Remotion 与 OneTake 等 comp 合成。Skill 本轮生成且通过校验的原生预览可直接交审；高清导出使用对应渲染器。
- 素材缺失、未核实动效配方和可降级的图层问题作为审核提示。真实文件、渲染可执行性与审批完整性仍由平台验证。

## 使用与产物接入

浏览器创建项目：选择制作预设（Talkcraft 完整制作 / Shotcraft 电影感产品视频 / Table-VideoSOP 完整制作 / Table-VideoSOP 流程 + Talkcraft 动效资源（实验） / 素材创作 / onetake 一镜到底动效短片），选择整个素材文件夹，填写创作要求。默认参数是「Go GMP 调度模型」、`16:9`；同名项目不会被覆盖，只能新建版本（自动加 `vN`）或打开原项目。

公共状态是 `CREATED → ANALYZING → PLANNING → PLAN_REVIEW → PRODUCTION → DELIVERY_REVIEW → COMPLETED`（加 `REVISION_REQUIRED / FAILED`）。Skill 内部步骤（SHOTBOOK、DESIGN、样片、Workbench 回传等）由各自的 manifest 以检查点声明，平台只记录「待审核 / 已批准 + 版本哈希」，不写死某个 Skill 的专有阶段。

**素材分析**：FFprobe/FFmpeg/文本解析生成 `asset-manifest.json`，含类型、时长、画幅、字幕条数、关键帧路径、来源与授权。`description` 只有两种来源：用户填写，或 AI 推断且运行记录中确有文件读取；未验证的推断会标出来，`analysisStatus` 也不会被谎称为已分析。

**创作规划**（PLAN_REVIEW）：Skill 读素材与自己的规则，产出 `creative-plan.json`（schemaVersion 2）：素材理解、视觉方向、逐镜草案、每条素材需求的状态（`existing / to_retrieve / to_generate / to_animate / unavailable`）、动效建议（只允许真实存在的卡片 ID）。平台提示实际素材缺口、未核实的配方或与已批准方案的差异，供用户审核。

**创作脚本与对话协作**：规划阶段 Agent 按所选 Skill 的专业规范主动理解口播、字幕、录屏、图片、代码等素材并生成创作脚本（`script`），至少包含按语义段落整理的口播与时间范围、口播之外的画面提示词/关键词/补充说明、各段适合使用的素材路径与片段、创作意图与画面表达建议、需要与用户讨论的问题；Skills 可增加自己的字段，不套固定模板。脚本是贯穿整个流程的动态文档：`project.script` 与项目工作区中的 `creative-script.json` 是当前版本；规划待审时直接编辑或对话修改会刷新方案版本，已批准后后续关键帧、首镜与整片制作会读取最新脚本，并可把实际设计中的画面表达补充写回脚本保持各环节一致。已有录音/字幕的真实口播原文与时间范围被锁定，只允许持续优化画面文字、素材匹配与表达建议。用户可以在脚本页针对单个段落直接和 AI 对话修改（AI 只采纳目标段落，其他段落与全局脚本字段由平台锁定），也可以在「创作对话」里说明创作意图、调整画面文字、纠正素材匹配或优化表达；完整 JSON 编辑器保留在高级折叠项中作为兜底。对话阶段会加载所选 Skill 规则、素材清单和当前脚本，Agent 被要求直接把可落实的修改写入 `creative-script.json`，而不是只给建议。

**素材需求**：在创作分析页可以直接对某条需求检索素材。来源包括项目内已有素材、用户手动补充目录、用户上传、公开网页/GitHub、真实浏览器页面截图（需 puppeteer/playwright）、Openverse 开放授权检索。每个来源实现 `search / preview / acquire / validate`；下载前校验 URL 与授权，HTML 页面按正文存为文档而不是「截图」，含非商业限制的授权直接拒绝，缺工具时明确报缺口。

**审核与制作**：批准方案后才进入分镜与首镜；分镜确认后由一个制作任务一次完成整片所有镜头，不逐镜分批。若只需调整局部，可按镜头提交单镜返修，只重做该镜头以节约 token；成片审核后导出。返修任一阶段、更换素材、重新规划都会作废受影响审批与检查点，平台不会代用户批准。

Agent 在指定工作目录使用真实 Skill，可以保留其原生文件布局。生成标准分镜 sidecar，并写 `studio-artifacts.json` 索引，例如：

```json
{
  "storyboard":"native/storyboard.json",
  "remotion":{
    "root":"native/remotion",
    "entry":"src/index.tsx",
    "compositionId":"Video",
    "componentModule":"src/video.tsx",
    "componentExport":"Video"
  },
  "preview":"native/preview.mp4"
}
```

所有路径必须指向工作区内真实文件。`preview`、`componentModule` 可省略；只提供 MP4 也可以审核。产物收集器扫描实际文件，验证索引并记录 SHA-256；不会为了匹配示例复制创作一套动画。各阶段复用 `projects/<用户素材目录>` 作为共享工作目录，不创建逐任务快照；用户上传目录保持干净，检索/补充并确认的素材直接落在上传目录 `found/` 下。审批仍绑定产物哈希与检查点，最终导出前会校验已批准文件未被改动。

有合规 MP4 就直接复用；有可识别的 Remotion 纯组件时生成真实 Player；无组件时使用视频播放器。最终导出优先从同一套 Remotion 源码渲染。仅有低清 MP4 而缺少高清工程时会明确阻止高清导出。

`artifact.json + src/index.tsx + src/video.tsx` 仍作为标准布局兼容入口。原生 SHOTBOOK 等专有分镜格式需要 sidecar 转换或自己的 ArtifactAdapter，不会通过猜测伪装兼容。

## onetake 一镜到底动效短片

- 预设 `chaipian-remake`（展示名「素材创作」）是平台内置流程（任务书与阶段处理在 `apps/server/src/material/`，`builtin: true`，不使用任何 Skill，直接依靠 LLM 与平台能力），流程 `plan → production`：一次任务产出完整初稿（参考分析、脚本、分镜、HTML/NMT 每镜入口、音效、问题清单、初稿预览）停在方案审核集中审稿；修改走 `draft-update`，平台按每镜内容哈希只重渲变化镜头、只更新变化镜头音效；批准后正式渲染（复用镜头缓存）→ 声音检查（earshot 检查实际混音并写 `audio/sound-review.json`）→ 确定性质检 `qa-report.json` → 成片审核 → 导出。可上传参考视频（后台记录只做确定性切点/截帧/转写，不需要先完成拆片），也可选已有拆片或不用参考；不依赖语音合成，无配音时产出无口播初稿并列出缺口。NMT 每帧只截图一次（忽略运动模糊多采样），渲染质量统一 `final` 档以跨阶段复用镜头缓存。共享音效资源池在项目 `audio/sfx/` + `audio/sfx-index.json`（按内容去重、带来源授权），cue 是镜头实例（`/api/projects/:id/sfx`、`/project-sfx/:id/:sfxId`）。
- 预设 `onetake-complete` 使用 `onetake` Skill（`apps/server/src/skills/onetake.ts`）：基于 `ONETAKE_PATH` 或 `~/.claude/skills/onetake`、`~/.agents/skills/onetake` 定位，不拷入本仓库。
- 审核流程由预设 `flow: ['plan','production']` 声明：方案审核（概念三选一 + 节拍表 + look）→ 整片制作并渲染 1080p30 草稿 → 成片审核 → 4K60 高清导出；不设关键帧/首镜阶段，审片意见会转为整片返修。
- 产物索引 `studio-artifacts.json`：`{"engine":"comp","storyboard":"storyboard.json","comp":"skills_producer/comp/comp.html","audio":"skills_producer/comp/mix.wav"}`（`audio` 可省略）。渲染器 `RemotionRenderer` 遇到 comp 产物时调用 Skill 自带 `scripts/render.py`（草稿默认，导出加 `--final` 4K60；有音轨加 `--sfx`），并用 `validateVideo` 与视觉 QA 校验产物。
- 依赖：python3（playwright、numpy、Pillow；分析/验收另需 scipy、opencv-python）、ffmpeg。`npm run check` 与 Skill 适配器 `check()` 会如实报告缺失依赖。
- 许可证：onetake 公开版为 PolyForm Noncommercial 1.0.0，仅限非商业用途；本平台不随仓库分发其源码，能力面板会显示该提示。公开版缺失 `scripts/score.py`、`dump_events.py`、`music_id.py` 与部分 references，相关步骤由 Agent 按公开版工具降级并在摘要如实说明。

## 插拔能力

Agent、Skill、Artifact、Renderer 在 `config/adapters.json` 配置模块路径、导出类和 options。各阶段分别配置 agent、skill、artifact、model。修改配置并重启即可加载新实现，工作流和审批界面无需变化。界面只展示实际注册和能力检查结果。

现在已实现 CodexAdapter、ClaudeAdapter、TalkcraftAdapter、ShotcraftAdapter、TableVideoAdapter、IndexedArtifactAdapter、RemotionRenderer（`timeline`、`native`、`comp` 三种模式）。其他 Agent/Skill 需要相应适配器；不能只改名称。接口见 `packages/shared/src/types.ts`。

Skill 的能力清单由 `skills/detect.ts` 在本地检测：每项能力必须由一个或多个真实文件路径支撑，`describe()` 返回 capability→sources、版本（声明版本 + 内容指纹）与检查点；`skills/registry.ts` 记住上次验证的指纹，Skill 升级后标记需要重新验证。任务书只给当前阶段要读的索引，不把整库规则同时塞进上下文。

`video-shotcraft` 和 `table-video` 通过 `apps/server/src/skills/native.ts` 的通用原生 Skill 适配器接入：只定位真实 Skill 目录、检查必需文件、按阶段生成任务书，不复制或改写 Skill 内容。`table-video` 的两阶段入口（prepare / execute）由平台阶段映射：规划=准备，分镜/制作=执行；平台管理审批与版本；Agent 可以按 Skill 原生流程初始化和维护 `00_本期控制/state.json`。`video-shotcraft` 运行在自主自由创作或模板模式，不做需要逐阶段对话的共同创作。

实验预设 C 的兼容性检查不止「两个 Skill 都可用」：它还要求动效 Skill 已注册、配方索引可读、卡片源码只依赖 react/remotion（可复制进另一个 Remotion 工程）、且动效 Skill 自己的兼容性报告通过。当前本机 108 张卡全部只依赖 react/remotion；但这只证明源码形态可复用，没有实际跨工程渲染验证。

Claude 适配器与 Codex 使用同样的 macOS `sandbox-exec` 边界：只能写任务目录、临时目录、Claude CLI 自身状态目录，禁止访问本机控制端口。`claude -p` 可能退出码为 0 但结果事件里报告 API 失败，适配器会解析 `stream-json` 的 result 事件并明确失败，不会把失败当成功。

运行时可用 `TALKCRAFT_PATH`、`SHOTCRAFT_PATH`、`TABLE_VIDEO_PATH`、`REMOTION_RUNTIME_PATH`（node_modules 路径）、`CLAUDE_BIN`、`CLAUDE_STATE_DIRS`（额外可写的 CLI 状态目录，冒号分隔）、`CHROME_PATH`、`ASSET_WEB_HOSTS`（外部素材允许的域名，逗号分隔；不设时仍拒绝本机/内网地址）、`PORT`、`ADAPTER_CONFIG` 配置。Remotion 依赖目录与创作 Skill 选择相互独立，默认复用现有本机 runtime；指定目录不可用时回退到仓库 `node_modules`。

## 验证与实际边界

```sh
npm test
npm run build
npm run typecheck
node scripts/smoke-timeline.mjs        # 共享时间轴引擎真实渲染 + Player
node scripts/integration-timeline.mjs  # 纯数据项目跑完整审批与导出
node scripts/smoke-render.mjs          # Skill 原生 Remotion 兜底路径
node scripts/browser-smoke-timeline.mjs  # Player 在真实 Chromium 中按帧定位
node scripts/browser-smoke.mjs
node scripts/integration-native.mjs
node scripts/reuse-preview-smoke.mjs
```

自动测试覆盖适配器、共享资源、审批与失效、会话恢复、原生预览复用、真实渲染与导出。OneTake 渲染测试使用明确的合成场景。

本轮验证包括真实 Codex CLI 读取测试 Skill、生成文件并恢复同一会话；验证了 macOS 外层沙箱拒绝越界写入。完整用户视频仍须按制作预设走真实方案与成片审核，才能衡量制作质量与耗时。
