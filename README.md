# AI Video Studio

AI Video Studio 是本地 AI 视频制作工作台。提供创作要求与素材，选择 Agent；Skill、拆片参考、风格、认可案例和渲染目标均为独立可选输入。预设仅是快捷配置，平台提供共享资源、连续任务会话、实时预览、审核与交付。

## 平台的职责

- **共享资源**：素材库、动效注册表、字体、音效、风格与参考作品，供不同项目按需复用；案例、偏好与素材收录由用户明确选择。
- **共享运行环境**：本机浏览器、Python/FFmpeg、Node/Remotion 运行时、截图与素材检索工具。统一提供实际路径，保留 Skill 自己的依赖布局。
- **执行与恢复**：管理 Codex/Claude 的连续会话、长任务、日志、用时和失败恢复。复用已安装插件与本机代理配置。
- **导演工作台**：方案审核、按预设需要的分镜/首镜审核、成片审核、圈注返修、版本与高清导出。

制作方法、目录、状态文件、脚本、质检和渲染工具由 Skill 自己决定。平台任务消息只提供用户要求、当前审核节点、共享工具位置、工作区权限与适配产物契约；完整任务数据位于 `skills_producer/context/task.json`。Skill 可以保留原生工程，在需要交审时登记少量适配产物。

能力检测显示本机实际可用资源及缺项，供用户选择和 Agent 自行调整。方案审核与成片审核由用户完成，返修失效相应审批；其他审核由实际需要的原生 Skill 检查点映射。新项目默认方案与成片两道人工审核，旧项目按固化 flow 保持兼容。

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

浏览器创建项目：填标题与创作要求，可导入素材文件夹。默认自由创作，可选择一个主 Skill、多个参考/工具 Skill、已有拆片或直接上传参考视频、整片风格、已认可案例及明确偏好。也可使用快捷预设；修改 Skill 组合或渲染目标可回自由配置。项目配置持久化为 `config.creation`，所有输入走同一创作入口。用户素材与参考分开保存；参考原片只供研究，不自动进入成片。默认画幅 `16:9`；同名项目不覆盖，只能新建版本或打开旧项目。

新项目主状态为 `CREATED → PLANNING → PLAN_REVIEW → PRODUCTION → DELIVERY_REVIEW → COMPLETED`（含 `WAITING_INPUT / REVISION_REQUIRED / FAILED` 等；历史 `ANALYZING` 状态兼容，客观素材分析按需执行）。Skill 内部步骤（SHOTBOOK、DESIGN、样片、Workbench 回传等）由各自的 manifest 以检查点声明，平台只记录「待审核 / 已批准 + 版本哈希」，不写死某个 Skill 的专有阶段。

**素材分析**：FFprobe/FFmpeg/文本解析生成 `asset-manifest.json`，含类型、时长、画幅、字幕条数、关键帧路径、来源与授权。`description` 只有两种来源：用户填写，或 AI 推断且运行记录中确有文件读取；未验证的推断会标出来，`analysisStatus` 也不会被谎称为已分析。

**创作规划**（PLAN_REVIEW）：Agent 依据素材、用户目标及可选 Skill 提供可审核的真实创作决定。若需要，可产出 `creative-plan.json`（schemaVersion 2），素材理解、视觉方向、逐镜草案、每条素材需求的状态（`existing / to_retrieve / to_generate / to_animate / unavailable`）、动效建议（只允许真实存在的卡片 ID）。平台提示实际素材缺口、未核实的配方或与已批准方案的差异，供用户审核。

**创作脚本与对话协作**：规划阶段 Agent 可按所选 Skill 的专业规范主动理解口播、字幕、录屏、图片、代码等素材并按需要生成创作脚本（`script`），如需要可包含按语义段落整理的口播与时间范围、口播之外的画面提示词/关键词/补充说明、各段适合使用的素材路径与片段、创作意图与画面表达建议、需要与用户讨论的问题；Skills 可增加自己的字段，不套固定模板。脚本是贯穿整个流程的动态文档：`project.script` 与项目工作区中的 `creative-script.json` 是当前版本；规划待审时直接编辑或对话修改会刷新方案版本，已批准后后续关键帧、首镜与整片制作会读取最新脚本，并可把实际设计中的画面表达补充写回脚本保持各环节一致。已有录音/字幕的真实口播原文与时间范围被锁定，只允许持续优化画面文字、素材匹配与表达建议。用户可以在脚本页针对单个段落直接和 AI 对话修改（AI 只采纳目标段落，其他段落与全局脚本字段由平台锁定），也可以在「创作对话」里说明创作意图、调整画面文字、纠正素材匹配或优化表达；完整 JSON 编辑器保留在高级折叠项中作为兜底。对话阶段会加载所选 Skill 规则、素材清单和当前脚本，Agent 根据实际作品和被选择的内容落实修改；如有脚本，可更新 `creative-script.json`。普通对话不要求重新制作或强制新增文件。

**素材需求**：在创作分析页可以直接对某条需求检索素材。来源包括项目内已有素材、用户手动补充目录、用户上传、公开网页/GitHub、真实浏览器页面截图（需 puppeteer/playwright）、Openverse 开放授权检索。每个来源实现 `search / preview / acquire / validate`；下载前校验 URL 与授权，HTML 页面按正文存为文档而不是「截图」，含非商业限制的授权直接拒绝，缺工具时明确报缺口。

**审核与制作**：批准方案后继续同一创作会话正式制作。只有实际需要或历史 flow 声明时才进入首镜等额外人工检查点；不逐镜重复启动全流程。若只需调整局部，可按镜头提交单镜返修，只重做该镜头以节约 token；成片审核后导出。返修任一阶段、更换素材、重新规划都会作废受影响审批与检查点，平台不会代用户批准。

Agent 在指定工作目录使用真实 Skill，可以保留其原生文件布局。若无法自动发现真实作品入口，可登记少量必要 sidecar 或 `studio-artifacts.json` 索引；例如原生 Remotion：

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

`artifact.json + src/index.tsx + src/video.tsx` 仍作为标准布局兼容入口。原生 SHOTBOOK 等专有分镜格式由对应 Skill/ArtifactAdapter 使用，辅助 sidecar 不作为所有创作的固定门禁。

## onetake 一镜到底动效短片

- 旧 `chaipian-remake`（展示名「素材创作」）仍是可选快捷方式，使用统一创作执行器，不再运行独立 material Agent 链。NMT 按实际作品选择，实时 HTML 预览不依赖逐帧 MP4；修改优先复用已存在项目、缓存和声音资源。
- 预设 `onetake-complete` 使用 `onetake` Skill（`apps/server/src/skills/onetake.ts`）：基于 `ONETAKE_PATH` 或 `~/.claude/skills/onetake`、`~/.agents/skills/onetake` 定位，不拷入本仓库。
- 审核流程由预设 `flow: ['plan','production']` 声明：方案审核（原生概念选择、节拍表、look 可按需要交互）→ 整片制作，直接验证真实源码 Player 或已有媒体，必要时才低成本编码审核预览 → 成片审核 → 经批准后高清导出；不设关键帧/首镜阶段，审片意见会转为整片返修。
- 产物索引 `studio-artifacts.json`：`{"engine":"comp","storyboard":"storyboard.json","comp":"skills_producer/comp/comp.html","audio":"skills_producer/comp/mix.wav"}`（`audio` 可省略）。渲染器 `RemotionRenderer` 遇到 comp 产物时调用 Skill 自带 `scripts/render.py`（草稿默认，导出加 `--final` 4K60；有音轨加 `--sfx`），并用 `validateVideo` 与视觉 QA 校验产物。
- 依赖：python3（playwright、numpy、Pillow；分析/验收另需 scipy、opencv-python）、ffmpeg。`npm run check` 与 Skill 适配器 `check()` 会如实报告缺失依赖。
- 许可证：onetake 公开版为 PolyForm Noncommercial 1.0.0，仅限非商业用途；本平台不随仓库分发其源码，能力面板会显示该提示。公开版缺失 `scripts/score.py`、`dump_events.py`、`music_id.py` 与部分 references，相关步骤由 Agent 按公开版工具降级并在摘要如实说明。

## 插拔能力

Agent、Skill、Artifact、Renderer 在 `config/adapters.json` 配置模块路径、导出类和 options。新项目通过统一的 agent、model、artifact、skillIds、renderTarget 配置；旧阶段配置保留兼容读取。修改配置并重启即可加载新实现，工作流和审批界面无需变化。界面只展示实际注册和能力检查结果。

现在已实现 CodexAdapter、ClaudeAdapter、TalkcraftAdapter、ShotcraftAdapter、TableVideoAdapter、IndexedArtifactAdapter、RemotionRenderer（`timeline`、`native`、`comp` 三种模式）。其他 Agent/Skill 需要相应适配器；不能只改名称。接口见 `packages/shared/src/types.ts`。

Skill 的能力清单由 `skills/detect.ts` 在本地检测：每项能力必须由一个或多个真实文件路径支撑，`describe()` 返回 capability→sources、版本（声明版本 + 内容指纹）与检查点；`skills/registry.ts` 记住上次验证的指纹，Skill 升级后标记需要重新验证。任务书只给当前阶段要读的索引，不把整库规则同时塞进上下文。

`video-shotcraft` 和 `table-video` 通过 `apps/server/src/skills/native.ts` 的通用原生 Skill 适配器接入：只定位真实 Skill 目录、检查必需文件、按阶段生成任务书，不复制或改写 Skill 内容。`table-video` 的两阶段入口（prepare / execute）由平台阶段映射：规划=准备，分镜/制作=执行；平台管理审批与版本；Agent 可以按 Skill 原生流程初始化和维护 `00_本期控制/state.json`。`video-shotcraft` 支持自主自由创作、模板和共同创作模式；共同创作的普通设计决策通过真实用户交互，完整方案/必要首镜由实际 revisionHash 对应的平台审核统一确认。

实验预设 C 的兼容性检查不止「两个 Skill 都可用」：它还要求动效 Skill 已注册、配方索引可读、卡片源码只依赖 react/remotion（可复制进另一个 Remotion 工程）、且动效 Skill 自己的兼容性报告通过。当前本机 108 张卡全部只依赖 react/remotion；但这只证明源码形态可复用，没有实际跨工程渲染验证。

Claude 适配器与 Codex 使用同样的 macOS `sandbox-exec` 边界：只能写任务目录、临时目录、Claude CLI 自身状态目录，禁止访问本机控制端口。`claude -p` 可能退出码为 0 但结果事件里报告 API 失败，适配器会解析 `stream-json` 的 result 事件并明确失败，不会把失败当成功。

运行时可用 `TALKCRAFT_PATH`、`SHOTCRAFT_PATH`、`TABLE_VIDEO_PATH`、`REMOTION_RUNTIME_PATH`（node_modules 路径）、`CLAUDE_BIN`、`CLAUDE_STATE_DIRS`（额外可写的 CLI 状态目录，冒号分隔）、`CHROME_PATH`、`ASSET_WEB_HOSTS`（外部素材允许的域名，逗号分隔；不设时仍拒绝本机/内网地址）、`PORT`、`ADAPTER_CONFIG` 配置。Remotion 依赖目录与创作 Skill 选择相互独立，默认复用现有本机 runtime；指定目录不可用时回退到仓库 `node_modules`。

## 创作资产与经验

在素材库选择已有项目可显式收录生成素材或整理索引（不会启动模型，不阻塞创作）。认可案例应绑定当前作品的 projectId、revisionHash、真实可播放预览、源文件指纹、引擎与实际参数、用户确认的复用许可；可单独认可某个镜头，记录明确偏好。明确认可时仅冻结实际源文件清单及对应预览，不共享原项目整个工作目录或运行时文件。来源变化或不可访问时，不将该案例当作可用素材。新项目仅引入用户明确选择的案例与偏好。

可从认可案例提出动效组件候选，登记已有实源码和参数作为工程工作单。候选不会动态执行、不会自动进入公共组件注册表。维护者独立测试及核验许可，经确认后按照现有组件接口与 AGENTS.md 通过工程变更入库。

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

真实验收按 `docs/superpowers/specs/2026-12-21-unified-creation-design.md` §10.2 保持：无 Skill / Skill / 拆片 / 拆片+Skill / 已有作品局部修改五场景，使用相同素材、模型、Skill 版本和审核点对比旧链、统一新链、直接创作三组。在实际技术口播场景可取 20–30 秒、两段相似录屏、已有字幕和可复用动效，验证匹配正确录屏、口播未念出的画面说明，以及首播后用一句话换目标片段时其他片段不被改动。分别记录首次预览、局部修改的时间/token、最终可播/导出与人工审核结果。

本地历史工作区若已清理，可从仍存在的 `data/uploads/video-001/assets`（口播、字幕、录屏及图像）复制到隔离测试项目并冻结输入，不覆盖原项目。真实 AI 创作质量和耗时与合成工程测试严格区分。不得将 mock Agent / 真实合成媒体测试说成真实 AI 作品；完整用户视频与同素材三组性能对照仍需按设计执行真实任务并取得用户审核。
