# AI Video Studio

本地 AI 视频生产工作台：Skill 生成内容，产物适配器收集实际文件，状态机控制审批与自动推进。

## 产品边界

AI Video Studio 是 Codex 等 Agent 与视频 Skill 外面的可视化生产控制层。用户决定创作目标、关键素材、风格和个别镜头的表现；AI 依据所选 Skill 决定实现。工作台负责项目素材来源、任务调度、版本、逐镜反馈和强制审批，不把某个 Agent、模型或 Skill 写死在流程里。

动效库读取 Skill 已有的配方和镜头卡。用户指定卡片时，作为该镜头的优先复用约束；AI 仍可按素材改造、组合或新写。产物里的 `motionRefs` 是可核对卡片 ID 的来源声明，不等于代码层面的复用已自动验证。

Talkcraft Workbench 已有多轨预览、镜头状态、动效库和调参能力，符合拆解契约的工程应优先接入它。本工作台只做只读契约检测，不自动修改共享 Workbench 的项目链接或绕过本工作台审批。当前样例工程实测缺少 Workbench 契约文件，不能宣称已复用其审片界面；需要先由 Talkcraft 产出兼容工程，再验证接入。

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
  routes/          本地项目 API 和 SSE
  workflow/        machine.ts、guards.ts、transitions.ts
  jobs/worker.ts   持久化队列调度
  agents/          Codex 与 Claude 执行、进程管理与写入隔离
  skills/          Talkcraft / Shotcraft / TableVideo 任务准备与结果校验
  artifacts/       实际文件发现、标准化、校验与哈希
  database/        SQLite
  config/          插件注册表
  media/           素材分析与基础质量校验
packages/shared/   数据类型与运行时协议
packages/remotion/ 渲染器及 Player 接入
projects/<id>/
  assets/          原始输入快照
  analysis.json    素材分析
  plan.json        已批准的分镜大纲
  storyboard.json  当前分镜版本记录
  manifest.json    实际产物索引
  scenes/<job>/    每阶段隔离工作目录，可保留 Skill 原生子目录结构
  previews/        审核预览
  output/final.mp4 审批后的高清导出
 data/studio.db    状态、审批与任务
config/adapters.json
```

旧版 `.studio/` 保留作回滚备份。迁移命令 `npm run migrate` 仅在新数据库不存在时复制旧库，绝不覆盖新库。本次旧库没有视频项目，无需迁移旧项目产物。

## 使用与产物接入

浏览器创建项目，选择一个素材文件夹（音频、SRT、录屏、图片、文稿可混放在任意子目录），填写主题、时长、风格。系统只生成目录与媒体元信息清单，素材之间的语义关系由所选 Skill 自行分析。

流程是三段各自审核：`分析 → 分镜大纲 → 分镜与首镜 → 完整成片 → 高清导出`。**分镜大纲**（plan）先让 Skill 读完整素材与自己的参考文件，产出一份 `plan.json`（素材理解、主口播认定、视觉方向、逐镜规划、实际读取的 Skill 依据、需要用户决定的问题）。用户批准大纲后才允许生成分镜，且分镜必须覆盖大纲里批准的每一个镜头：漏镜头直接失败，不会静默跳过。返修任一阶段会作废它自己与下游的批准和产物。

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

所有路径必须指向工作区内真实文件。`preview`、`componentModule` 可省略；只提供 MP4 也可以审核。产物收集器扫描实际文件，验证索引并记录 SHA-256；不会为了匹配示例复制创作一套动画。每次制作/返修使用文件快照，保证已批准版本不被原地覆盖。

有合规 MP4 就直接复用；有可识别的 Remotion 纯组件时生成真实 Player；无组件时使用视频播放器。最终导出优先从同一套 Remotion 源码渲染。仅有低清 MP4 而缺少高清工程时会明确阻止高清导出。

`artifact.json + src/index.tsx + src/video.tsx` 仍作为标准布局兼容入口。原生 SHOTBOOK 等专有分镜格式需要 sidecar 转换或自己的 ArtifactAdapter，不会通过猜测伪装兼容。

## 插拔能力

Agent、Skill、Artifact、Renderer 在 `config/adapters.json` 配置模块路径、导出类和 options。各阶段分别配置 agent、skill、artifact、model。修改配置并重启即可加载新实现，工作流和审批界面无需变化。界面只展示实际注册和能力检查结果。

现在已实现 CodexAdapter、ClaudeAdapter、TalkcraftAdapter、ShotcraftAdapter、TableVideoAdapter、IndexedArtifactAdapter、RemotionRenderer。其他 Agent/Skill 需要相应适配器；不能只改名称。接口见 `packages/shared/src/types.ts`。

`video-shotcraft` 和 `table-video` 通过 `apps/server/src/skills/native.ts` 的通用原生 Skill 适配器接入：只定位真实 Skill 目录、检查必需文件、按阶段生成任务书，不复制或改写 Skill 内容。`table-video` 的两阶段入口（prepare / execute）由平台阶段映射：分镜=准备，制作=执行；平台自己管理审批与版本，因此任务书要求 Agent 不初始化 Skill 的 `00_本期控制/state.json`。`video-shotcraft` 运行在自主自由创作或模板模式，不做需要逐阶段对话的共同创作。

Claude 适配器与 Codex 使用同样的 macOS `sandbox-exec` 边界：只能写任务目录、临时目录、Claude CLI 自身状态目录，禁止访问本机控制端口。`claude -p` 可能退出码为 0 但结果事件里报告 API 失败，适配器会解析 `stream-json` 的 result 事件并明确失败，不会把失败当成功。

运行时可用 `TALKCRAFT_PATH`、`SHOTCRAFT_PATH`、`TABLE_VIDEO_PATH`、`REMOTION_RUNTIME_PATH`（node_modules 路径）、`CLAUDE_BIN`、`CLAUDE_STATE_DIRS`（额外可写的 CLI 状态目录，冒号分隔）、`CHROME_PATH`、`PORT`、`ADAPTER_CONFIG` 配置。Remotion 依赖目录与创作 Skill 选择相互独立，默认复用现有本机 runtime；指定目录不可用时回退到仓库 `node_modules`。

## 验证与实际边界

```sh
npm test
npm run build
npm run typecheck
node scripts/smoke-render.mjs
node scripts/browser-smoke.mjs
node scripts/integration-native.mjs
node scripts/reuse-preview-smoke.mjs
```

34 项测试覆盖插件配置、替换实现、三段审批、幂等、返修作废下游、漏镜头拦截、篡改、重试、恢复、实时日志、不同原生目录的产物收集、Skill 依据核对，以及 Claude 沙箱与结果错误识别、三个 Skill 适配器的定位与任务书。真实渲染测试使用明确的合成场景，不代表真实 AI 创作验收。

完整对照与缺失项见 [实施审计](docs/implementation-audit.md)。尚未跑过真实用户素材的 Codex/Claude + Skill 生产闭环；plan 的读取记录核对只在 Claude 的 stream-json 上生效，Codex 记录无法稳定还原读取路径时只核对文件存在并如实标注；逐字对齐验证、Talkcraft 全量质检脚本、独立视觉审片和 Talkcraft Workbench 的自动安全接入尚未完成。渲染/打包阶段执行生成源码，目前未做容器隔离；本服务用于同机可信用户。
