# AI-Video-Studio 改造差异清单

2026-12-14。本文件对照本次「Skill 感知的创作规划与素材管理改造」逐项说明：现有工程已有什么、改了什么、哪些只是检测通过而没有真实创作验收。不把计划或架构等同于已完成成片。

## 一、改造前已有能力（保留未重写）

| 模块 | 现状 |
|---|---|
| 工作台 / 控制器 / 共享协议 | `apps/web`（React+Vite）、`apps/server`（Node+TS）、`packages/shared`（渲染器后来迁出为 `apps/renderer` + `packages/timeline-engine`） |
| 项目与审批存储 | `projects/<id>`、`data/studio.db`（SQLite，事务审批、持久化队列） |
| Agent Adapter | Codex / Claude，含 macOS `sandbox-exec` 写隔离与输出目录边界 |
| Skill Adapter | Talkcraft / Shotcraft / TableVideo，定位真实目录、按阶段生成任务书 |
| Artifact Adapter | 实际文件发现、标准化、哈希校验、原生子目录索引 |
| 渲染与预览 | Remotion 渲染器、React Player iframe、风格帧、已有 MP4 复用 |
| 原生编辑器 | Talkcraft Workbench 契约检查、启动、链接、保存回传 |
| 项目管理 | 创建、逐阶段审批、返修、逐镜返修、重试、取消、SSE 状态、实时日志 |

## 二、本次改动

| 需求 | 实现 | 证据 / 边界 |
|---|---|---|
| Skill Registry 与能力发现 | 新增 `packages/shared/src/skills.ts`、`apps/server/src/skills/detect.ts`、`registry.ts`。七类能力 `workflow / visual_design / storyboard / asset_guidance / motion_recipes / sound_design / native_editor` 全部由真实文件路径检测，`describe()` 输出 capability→sources；版本号 = 声明版本 + 内容指纹。 | `npm run check` 显示 Talkcraft 108 张卡、Workbench、声音检查脚本，Shotcraft 124 张卡，TableVideo 过程索引 + motion-kit。指纹变化后在注册表标记「需要重新验证」。没有凭名称推断任何卡 ID 或路径。 |
| 按需加载 Skill 规则 | 任务书只给「本阶段按需读取」入口（plan / storyboard / production 各自的 references 索引），不把整库灌进上下文；动效配方 ID 列表只列真实检测结果。 | 任务书由各适配器生成；未做量化 token 对比。 |
| TableVideoAdapter / TalkcraftAdapter 区分能力 | Talkcraft 主体 = 流程 + DESIGN + 分镜 + 108 卡 + Workbench；TableVideo 主体 = SOP + DESIGN + 文字镜头剧本 + 过程示例，声明 `native_editor:false`、没有 Workbench。 | `npm run check` 两个 Skill 的能力布尔值不同；TableVideo 的 `compatibility()` 不检查 Workbench。 |
| 统一 Asset Analyzer | 新增 `apps/server/src/assets/analyzer.ts`：音频/视频/SRT/图片/代码/文档；FFprobe 读时长、画幅、码流；FFmpeg 抽 3 张关键帧；SRT 解析条数与时长；文本/代码截取预览。写 `asset-manifest.json`，字段含 `id / type / relativePath / duration / metadata / description / source / license / analysisStatus`。 | 单元测试覆盖字幕/文档/代码分类、坏音频标记为 `unreadable`。`description` 只有两种来源：用户填写，或 AI 推断且运行记录中出现读取证据；否则 `analysisStatus` 不会变成 `described`。 |
| 区分客观信息与 AI 推断 | `inference` 字段记录 `text / by / evidence / verified`；未验证的推断保留但标为未验证，UI 分开显示。 | `mergePlanInferences` 测试：无读取记录 → `verified:false`、状态仍 `probed`。 |
| Capability Planner 与三个预设 | 新增 `apps/server/src/skills/presets.ts`、`capability-planner.ts`。A `talkcraft-complete`、B `table-sop-complete` 为正式预设；C `table-sop-talkcraft-motion` 为实验预设。规划阶段前运行真实检查，任何 required 能力缺失直接阻塞。 | 真实环境三预设均 AVAILABLE（见文末验证记录）。C 会额外检查：动效 Skill 已注册、配方索引可读、卡片源码只依赖 react/remotion（`selfContainedCards()` 扫描 108 个 tsx）、兼容性报告通过。没有只靠「同时加载两个 Skill 提示词」判定可用。 |
| 创作规划阶段 | plan 阶段产出 `creative-plan.json`（schemaVersion 2）：理解、风格、`assets.existing`、`assets.needs`（状态 `existing / to_retrieve / to_generate / to_animate / unavailable`）、逐镜 `assets / assetRefs / motion`、`skillSources`、`capabilityUse`。平台校验：引用的素材路径必须已在分析清单里；`existing` 需求必须指向真实资产 ID；镜头引用未登记需求/文件会失败。 | 工作流测试覆盖：旧 schema 失败、伪造文件失败、伪造需求 assetId 失败、分镜引用未登记素材/编造动效卡失败。 |
| 素材检索与缺口检查 | 新增 Asset Provider 接口与实现：`local`（项目内）、`manual`（用户补放目录）、`upload`（用户上传）、`web`（公开网页/GitHub，HTML 按正文存为 txt）、`page-capture`（真实浏览器截图，缺工具时明确失败）、`openverse`（开放授权检索）。统一 `search / preview / acquire / validate`。 | 获取前校验 URL（拒绝 file/内网/本机）、授权（含 NC 限制直接拒绝）、类型（HTML 不伪装成图片）。外部素材保存真实 URL、获取时间、授权说明、本地路径。当前机器未安装 puppeteer/playwright，页面截图来源在 UI 标为不可用，不会造假图。 |
| 前端「AI 创作分析」阶段 | 新增 `apps/web/src/pages/CreativeAnalysis.tsx`、`components/AssetNeeds.tsx`、`components/CapabilityPanel.tsx`。包含：素材识别结果（含关键帧、AI 推断标注）、Agent/Skill/能力、视觉方向、镜头草案、素材需求清单、检索/获取、动效建议、规划修改对话框、确认方案按钮。 | 未确认方案不显示制作审核区；创建页预设选择会展示每个预设的能力检查结果。默认项目名「Go GMP 调度模型」、voice、16:9；同名项目只能「新建版本（自动 vN）」或「打开原项目」，不覆盖。 |
| Workflow Engine 状态 | 公共状态收敛为 `CREATED → ANALYZING → PLANNING → PLAN_REVIEW → PRODUCTION → DELIVERY_REVIEW → COMPLETED`（加 `REVISION_REQUIRED/FAILED`）。Skill 内部阶段/检查点由 manifest 的 `phases/checkpoints` 声明，平台只记录 pending/approved 与哈希。 | 不再写死 SHOTBOOK、首镜确认等状态；TableVideo 的检查点标题来自其 prepare/execute 规则。修改素材/方案会作废自身与下游审批及检查点。 |
| 原生编辑器 | Talkcraft 预设优先 Workbench（契约检查 → 启动 → 链接 → 保存 → 重新渲染预览 → 失效成片审批）。TableVideo 预设不启动 Workbench，使用通用 Remotion 预览与审核。 | 接入逻辑沿用原实现，未重写时间线/动效卡/属性面板；TableVideo 无 Workbench 入口。 |

## 三、明确未完成 / 未验证

- **没有跑过真实 Codex/Claude + 真实用户素材的完整创作闭环。** 本次验证止于：能力检测、单元测试、前端构建、真实 Skill 文件解析。尝试用真实 Codex 跑一次演示项目时，规划任务在模型网关连续超时（`Reconnecting 2/5…4/5 request timed out`），已终止该任务并删除这个演示项目，没有产生任何“真实 AI 规划成功”的证据。
- 旧项目状态（如 STORYBOARD_REVIEW）在服务启动时按旧审批迁移为公共状态 + 检查点；迁移只做一次，不代补审批，也不重跑任务。
- 关键帧已真实抽取供 AI 查看，但「AI 是否真的看了关键帧」只依赖运行记录中是否出现该文件读取；Codex 的 shell 命令解析为尽力而为。
- 页面截图来源需要 `puppeteer`/`playwright`，当前未安装；没有真实网页截图产物。
- Openverse / GitHub 检索依赖网络；离线时只报告不可用，不缓存造假。
- 实验预设的兼容性检查证明了「卡片源码可复制、索引可读、兼容性报告通过」，但没有实际把 Talkcraft 卡片放进 TableVideo 工程渲染过一帧。
- 逐字字幕对齐、Talkcraft 全量质检脚本、独立视觉审片仍未实现（沿用原边界）。
- 生成源码在渲染/打包阶段执行，未做容器隔离；本服务用于同机可信用户。

## 四、本次验证记录

```text
npm test          → 71 项通过（新增 assets / capabilities 两组，工作流覆盖方案校验、重新规划与旧状态迁移）
npm run typecheck → 通过
npm run build     → 通过（vite 构建）
npm run check     → 7 个适配器 OK：codex、claude、video-talkcraft(七项能力全真)、
                    video-shotcraft、table-video(两阶段入口在)、talkcraft-workbench、remotion
真实浏览器探查     → 工作台加载出三个制作预设与能力检查，素材来源面板可见
```

真实环境能力规划（`planCapabilities`，读取本机已安装 Skill）：

```text
talkcraft-complete          AVAILABLE  workflow/storyboard/motion_recipes(108 卡)/visual_design 全真
table-sop-complete          AVAILABLE  workflow/visual_design/storyboard/asset_guidance 全真，无需 Workbench
table-sop-talkcraft-motion  AVAILABLE  额外通过：108 张卡仅依赖 react/remotion、索引可读、兼容性报告通过
```
