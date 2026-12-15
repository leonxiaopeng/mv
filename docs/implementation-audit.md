# 对照原对话的实现审计

2026-12-14。此文件区分已实现的代码、测试证据和未完成的验收，不将架构设计等同于真实生产成功。

| 原要求 | 当前实现与证据 | 边界 |
|---|---|---|
| apps/web、apps/server、apps/renderer、packages/{shared,timeline-engine,motion-library,themes,media-utils} | 已迁移，React/TypeScript/Vite、Node/TypeScript | 无 Next.js、多轨剪辑器属 V2 |
| projects/<id> 与 data/studio.db | 已落实项目资产/分镜/源码快照/预览/输出与 SQLite 分离 | 每个阶段保留独立源码快照，不在审核版本上原地修改 |
| 完整阶段状态 | CREATED、ANALYZING、PLANNING、PLAN_REVIEW、PRODUCTION、DELIVERY_REVIEW、COMPLETED，加 REVISION_REQUIRED / FAILED；Skill 内部步骤（SHOTBOOK、首镜、设计图、样片、Workbench 回传）由各 Skill 清单声明为检查点 | 分析是 FFprobe/FFmpeg/文本解析；语义理解交给规划 Agent；公共状态机不写死某一 Skill 的专有阶段 |
| 创作方案审核 | plan 阶段产出 `creative-plan.json`（schemaVersion 2：理解/风格/逐镜草案/素材需求含状态/动效建议/Skill 依据）；平台校验结构、资源存在性、逐项读取证据、素材引用真实性、动效卡 ID 真实性后进入 PLAN_REVIEW；分镜必须覆盖已批准方案的每个镜头 | 方案不渲染预览；无法从运行记录解析任何工具调用的执行器只核对文件存在并标注“未记录” |
| Skill 能力注册 | 七类能力全部由真实文件路径检测，`describe()` 返回来源文件、版本（声明版本+内容指纹）与检查点；注册表记录版本并在升级时标记需要重新验证 | 能力只说明「本地文件在」，不代表该 Skill 产出的成片质量已验收 |
| 制作预设 | A Talkcraft 完整制作、B Table-VideoSOP 完整制作为正式预设；C Table-VideoSOP 流程 + Talkcraft 动效资源为实验预设，需通过动效索引、卡片源码形态与兼容性报告检查 | 实验预设证明了卡片源码可复制，没有实际跨工程渲染验证 |
| 统一素材分析 | `asset-manifest.json` 记录类型/时长/画幅/字幕条数/关键帧/来源/授权/分析状态；AI 描述必须带读取证据，未验证的推断单独标注 | 关键帧是真实截帧；AI 是否真的看过只由运行记录证明 |
| 素材检索与缺口 | local/manual/upload/web/page-capture/openverse 六类来源，统一 search/preview/acquire/validate；下载前校验 URL 与授权；HTML 按正文存为文档；含 NC 限制拒绝 | 页面截图需 puppeteer/playwright（当前未装）；Openverse 在本机网络不可达；两者都只报缺口 |
| 审批后自动制作/导出 | 持久化队列、单 Worker、事务审批与入队、内容哈希绑定 | 测试已覆盖；真实用户素材全链路尚未验收 |
| 可切换 Agent/Skill/模型 | 外部配置模块注册，按阶段选择，界面动态读取能力 | 已实现 Codex/Claude 与 Talkcraft/Shotcraft/TableVideo；新 Skill 需要适配器，不能仅改名称使用 |
| 原生 Skill 接入 | `NativeSkillAdapter` 定位真实目录、检查必需文件、按阶段生成任务书；Shotcraft/TableVideo 复用各自 SKILL.md 与工具 | 只做了真实渲染/打包探测（模板 bundle 出 1920×1080@30/1085 帧；production-core 静帧渲染成功），未跑完整真实创作闭环 |
| Claude Agent CLI | `claude -p --output-format stream-json` + 外层 sandbox-exec；解析 result 事件，API 失败不会误判成功 | 未在接入后跑过真实创作任务；模型名由 Claude CLI 自身解析 |
| Artifact Adapter | discover/normalize/validate/verify，索引原生子目录源码、媒体、音频、字幕；manifest.json 记录文件哈希 | 原生 SHOTBOOK Markdown 不自动猜测转成 JSON；需 Skill 提供标准分镜 sidecar 或专用转换适配器 |
| 直接使用 Skill 产物 | 已有 MP4 直接复用；源码按原生根目录构建，Player 加载同一组件 | 不运行任意 Skill 自带 Workbench 的导出按钮，以免绕过审批；工作台本身不重复创建 |
| React + Remotion Player | 有可加载的纯组件时生成隔离 iframe 的 Player；否则使用 MP4 预览 | 未提供纯组件导出就明确使用视频预览，不假装实时 Player |
| 音频与 SRT | FFprobe 读媒体、读取字幕文本供 Agent；时长匹配/素材存在/输出音轨校验 | 尚无程序化逐字字幕对齐验证、ASR、预剪报告审核或 TTS |
| 生成结果质量检查 | 标准分镜、路径边界、哈希、构建、真实渲染、视频流/画幅比例/帧率/时长/音轨 | 尚未接入 Talkcraft 全部画面/节拍/音效检查脚本、独立视觉审片 |
| 进度 | SSE 状态与持久化实时日志 | 原始 Codex JSONL 日志，尚无估算百分比 |
| 超时/取消/恢复 | Codex 超时和 AbortSignal、失败重试、重启重新排队 | 渲染取消在当前渲染结束后生效；无 token 断点续跑 |
| AI 写入隔离 | Codex 用 workspace-write，Codex/Claude 外层再做 macOS sandbox-exec，限制任务目录/临时目录/CLI 自身状态目录并禁止本地网络访问 | 渲染与打包生成代码尚未容器化；单机可信用户工具，不是多租户安全边界 |
| API | 创建、分析、读取创作方案/素材清单/分镜/任务/产物、三道批准（方案/分镜与首镜/成片）、返修、重新规划、素材补充、来源检索与获取、取消、重试、SSE | 尚未实现 PATCH 单镜头规划编辑；目前通过返修意见更新 |
| 真正验收 | 71 项测试、前后端构建/类型检查、真实 Remotion 渲染、真实 Skill 能力检测 | Codex+Talkcraft 使用真实用户素材的生产闭环仍未跑过，不能标记为全部完成 |

## 更换能力的承诺应如何理解

控制器只调用 AgentAdapter、SkillAdapter、ArtifactAdapter、RendererAdapter。新增实现并在 config/adapters.json 注册，符合统一输入输出协议时，不改工作流和审批代码。浏览器选项来自能力注册表，不硬编码 Skill 名称。

不保证任意视频 Skill 原生输出可自动兼容。目录布局、组件导出、依赖和分镜格式有差异时，需要产物适配或 Skill 适配。模型参数传给所选 Agent，模型名称是否有效由执行器实际请求确认，不能通过 `codex --version` 证明任意模型可用。

## 本轮额外集成验证

- `scripts/browser-smoke.mjs`：真实浏览器加载 Player 并定位到不同动画帧；加载 React 工作台，识别三个制作预设与各自的能力检查。
- `scripts/integration-native.mjs`：合成 Agent 产出非标准子目录，先经真实素材分析生成 `asset-manifest.json`，再经过真实 Collector、真实 Remotion 渲染、三道测试审批（方案/分镜与首镜/成片）和高清导出，完整通过。测试数据独立保存在 `.studio/native-integration/`。
- `scripts/reuse-preview-smoke.mjs`：已有 MP4 按字节复用；只有低清视频且无高清源码时阻止高清导出。

这些验证没有启动真实 Codex 创作，也没有批准任何用户视频；不能替代真实素材生产验收。

## 新增 Agent / Skill 的探测记录（2026-12-14）

- `npm run check`：codex、claude（oauth_token）、video-talkcraft、video-shotcraft、table-video、talkcraft-artifacts、remotion 全部通过；shotcraft 标注缺少可选 puppeteer，table-video 标注缺少可选 sharp。
- `video-shotcraft` 的 Ink Press 模板工程用共享 runtime 真实 bundle，得到 1920×1080@30、1085 帧，与模板文档一致；再经本项目的 RemotionRenderer 渲染出 960×540@30、36.18s 预览并通过视频流/帧率/画幅/时长校验。只验证了工程可构建可渲染，没有替换用户素材，也没有运行 Skill 创作。
- `table-video` 的 `production-core` 用共享 runtime 真实渲染了 4 张静帧（`render.cjs`），并把其原生 `entry.jsx`（registerRoot/Composition）交给本项目的 RemotionRenderer 渲染出 640×360@30、11s 预览，通过视频流/帧率/画幅/时长校验。
- `claude -p` 在本机可返回结果（模型别名解析到网关模型）；适配器会解析 stream-json result 事件，避免退出码 0 掩盖 API 503。没有用 Claude 跑过完整创作任务。
- 三个 Skill 的第一镜/成片质量、Shotcraft 的截图采集（需要 puppeteer）、TableVideo 的 sharp 输出仍未在当前环境验证。
- 本次改造的逐项差异与未完成项另见 [skill-aware-revamp.md](skill-aware-revamp.md)。
