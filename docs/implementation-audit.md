# 对照原对话的实现审计

2026-12-14。此文件区分已实现的代码、测试证据和未完成的验收，不将架构设计等同于真实生产成功。

| 原要求 | 当前实现与证据 | 边界 |
|---|---|---|
| apps/web、apps/server、packages/shared、packages/remotion | 已迁移，React/TypeScript/Vite、Node/TypeScript | 无 Next.js、多轨剪辑器属 V2 |
| projects/<id> 与 data/studio.db | 已落实项目资产/分镜/源码快照/预览/输出与 SQLite 分离 | 每个阶段保留独立源码快照，不在审核版本上原地修改 |
| 完整阶段状态 | CREATED、ANALYZING、STORYBOARDING、STORYBOARD_REVIEW、PRODUCING、RENDERING_PREVIEW、FINAL_REVIEW、EXPORTING、COMPLETED，加返修/失败 | 分析是 FFprobe/文本提取；语义理解交给分镜 Agent |
| 审批后自动制作/导出 | 持久化队列、单 Worker、事务审批与入队、内容哈希绑定 | 测试已覆盖；真实用户素材全链路尚未验收 |
| 可切换 Agent/Skill/模型 | 外部配置模块注册，按阶段选择，界面动态读取能力 | 已实现 Codex/Talkcraft；Claude/Table 尚无生产适配器，不能仅改名称使用 |
| Artifact Adapter | discover/normalize/validate/verify，索引原生子目录源码、媒体、音频、字幕；manifest.json 记录文件哈希 | 原生 SHOTBOOK Markdown 不自动猜测转成 JSON；需 Skill 提供标准分镜 sidecar 或专用转换适配器 |
| 直接使用 Skill 产物 | 已有 MP4 直接复用；源码按原生根目录构建，Player 加载同一组件 | 不运行任意 Skill 自带 Workbench 的导出按钮，以免绕过审批；工作台本身不重复创建 |
| React + Remotion Player | 有可加载的纯组件时生成隔离 iframe 的 Player；否则使用 MP4 预览 | 未提供纯组件导出就明确使用视频预览，不假装实时 Player |
| 音频与 SRT | FFprobe 读媒体、读取字幕文本供 Agent；时长匹配/素材存在/输出音轨校验 | 尚无程序化逐字字幕对齐验证、ASR、预剪报告审核或 TTS |
| 生成结果质量检查 | 标准分镜、路径边界、哈希、构建、真实渲染、视频流/画幅比例/帧率/时长/音轨 | 尚未接入 Talkcraft 全部画面/节拍/音效检查脚本、独立视觉审片 |
| 进度 | SSE 状态与持久化实时日志 | 原始 Codex JSONL 日志，尚无估算百分比 |
| 超时/取消/恢复 | Codex 超时和 AbortSignal、失败重试、重启重新排队 | 渲染取消在当前渲染结束后生效；无 token 断点续跑 |
| AI 写入隔离 | workspace-write + 外层 macOS sandbox-exec，限制任务目录/临时目录/Codex 自身目录并禁止本地网络访问 | 渲染与打包生成代码尚未容器化；单机可信用户工具，不是多租户安全边界 |
| API | 创建、分析、读取分镜/任务/产物、两道批准、返修、取消、重试、SSE | 尚未实现 PATCH 单镜头规划编辑；目前通过返修意见更新 |
| 真正验收 | 16 项测试、前后端构建/类型检查、真实 Remotion 渲染 | Codex+Talkcraft 使用真实用户素材的生产闭环仍未跑过，不能标记为全部完成 |

## 更换能力的承诺应如何理解

控制器只调用 AgentAdapter、SkillAdapter、ArtifactAdapter、RendererAdapter。新增实现并在 config/adapters.json 注册，符合统一输入输出协议时，不改工作流和审批代码。浏览器选项来自能力注册表，不硬编码 Skill 名称。

不保证任意视频 Skill 原生输出可自动兼容。目录布局、组件导出、依赖和分镜格式有差异时，需要产物适配或 Skill 适配。模型参数传给所选 Agent，模型名称是否有效由执行器实际请求确认，不能通过 `codex --version` 证明任意模型可用。

## 本轮额外集成验证

- `scripts/browser-smoke.mjs`：真实浏览器加载 Player 并定位到不同动画帧；加载 React 工作台并识别动态产物适配器。
- `scripts/integration-native.mjs`：合成 Agent 产出非标准子目录，经过真实 Collector、真实 Remotion 渲染、两道测试审批和高清导出，完整通过。测试数据独立保存在 `.studio/native-integration/`。
- `scripts/reuse-preview-smoke.mjs`：已有 MP4 按字节复用；只有低清视频且无高清源码时阻止高清导出。

这些验证没有启动真实 Codex 创作，也没有批准任何用户视频；不能替代真实素材生产验收。
