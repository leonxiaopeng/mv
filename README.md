# AI Video Studio

本地 AI 视频生产工作台：Skill 生成内容，产物适配器收集实际文件，状态机控制审批与自动推进。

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
  agents/          Codex 执行与进程管理
  skills/          Talkcraft 任务准备与结果校验
  artifacts/       实际文件发现、标准化、校验与哈希
  database/        SQLite
  config/          插件注册表
  media/           素材分析与基础质量校验
packages/shared/   数据类型与运行时协议
packages/remotion/ 渲染器及 Player 接入
projects/<id>/
  assets/          原始输入快照
  analysis.json    素材分析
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

浏览器创建项目，上传音频/SRT/录屏/图片，填写主题、时长、风格。后台分析后启动 Agent；分镜和首镜审核通过后自动制作；最终审片通过后自动导出。返修会清除对应及下游批准。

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

现在已实现 CodexAdapter、TalkcraftAdapter、IndexedArtifactAdapter、RemotionRenderer。其他 Agent/Skill 需要相应适配器；不能只改名称。接口见 `packages/shared/src/types.ts`。

运行时可用 `TALKCRAFT_PATH`、`REMOTION_RUNTIME_PATH`（node_modules 路径）、`CHROME_PATH`、`PORT`、`ADAPTER_CONFIG` 配置。Remotion 依赖目录与创作 Skill 选择相互独立，默认复用现有本机 runtime。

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

16 项测试覆盖插件配置、替换实现、两道审批、幂等、返修、篡改、重试、恢复、实时日志和不同原生目录的产物收集。真实渲染测试使用明确的合成场景，不代表真实 AI 创作验收。

完整对照与缺失项见 [实施审计](docs/implementation-audit.md)。尚未跑过真实用户素材的 Codex+Talkcraft 生产闭环；逐字对齐验证、Talkcraft 全量质检脚本、独立视觉审片和单镜头直接编辑尚未完成。渲染/打包阶段执行生成源码，目前未做容器隔离；本服务用于同机可信用户。
