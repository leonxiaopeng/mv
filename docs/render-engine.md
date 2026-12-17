# 渲染引擎：一个长期引擎 + 多个轻量项目数据

2026-12-15。本文件记录本次把渲染从「每条视频一个 Remotion 工程」改成「一个共享引擎 + 项目数据」时**实际做了什么、验证了什么、还缺什么**。

## 一、问题

之前每个制作任务都会在工作目录里生成/复制一套 Remotion 工程，并按需链接 `node_modules`；项目产物因此混着源码与依赖，把动效代码、主题、渲染逻辑复制到每条视频里。素材找不到、动效卡不存在、镜头缺一个等情况还会让整条任务失败。

## 二、现在的结构

| 层 | 位置 | 职责 |
|---|---|---|
| 共享渲染入口 | `apps/renderer/src/index.tsx` | 唯一 `registerRoot`；`calculateMetadata` 从 `inputProps.timeline` 推导 fps/画幅/时长 |
| 时间轴渲染器 | `apps/renderer/src/TimelineVideo.tsx` | Scene/Sequence 排布、图层、转场、字幕、音轨、动效组件挂载 |
| 引擎运行时 | `apps/renderer/src/engine.ts` | 按源码指纹缓存 bundle、HTTP 同时服务 bundle 与项目 `public/`、`renderTimeline`、`buildTimelinePlayer` |
| 时间轴协议 | `packages/shared/src/timeline.ts` | `Timeline` / `TimelineScene` / 图层 / 音轨 / 字幕 / 主题类型 |
| 时间轴引擎 | `packages/timeline-engine/src/` | 校验、归一化、`compileTimeline`、`sceneTimings`、动画纯函数、动效组件注册表 |
| 动效库 | `packages/motion-library/src/` | 10 个真实可渲染组件；`names.ts` 是纯数据名单，供编译与测试复用 |
| 主题 | `packages/themes/src/` | studio / paper / ink-press，token 可被项目覆盖 |
| 媒体工具 | `packages/media-utils/src/` | FFprobe 探测、SRT → 帧 |
| 渲染适配器 | `apps/server/src/artifacts/renderer.ts` | 按产物选择 `timeline` 或 `native`，ffprobe 校验后交给审批 |
| 产物收集 | `apps/server/src/artifacts/collector.ts` | 识别三种形态：显式索引 / 仅 storyboard / 旧 artifact.json |
| 时间轴编译 | `apps/server/src/artifacts/timeline.ts` | 读 sidecar、对齐分镜、剔除缺失素材与未知组件、汇总审核警告 |

旧的 `packages/remotion` 已删除：`renderer.ts`、`runtime.ts`、`player-entry.tsx` 原样迁到 `apps/renderer/src/legacy/`，只服务「Skill 自己产出 Remotion 工程」的兜底路径。

## 三、失败降级为审核警告

| 情况 | 现在的行为 |
|---|---|
| 素材文件不在 `public/` | 跳过该图层，记录 `reviewWarnings` 与 `missingAssets` |
| 分镜引用了未登记素材 | 记录警告，继续制作 |
| 动效卡 ID 不存在 | 方案阶段从 `motion` 移除；分镜阶段从 `motionRefs` 移除，不计为复用 |
| 分镜缺少方案里的镜头 | 记录警告（不再让任务失败） |
| 口播时长与分镜不一致 / 音频不可读 | 记录警告，音画同步标为未核对 |
| 时间轴与分镜时长不一致 | 按**批准的分镜时长**重建该镜，记录警告 |
| 镜头无图层 | 记录警告；只有引用未注册动效组件才在渲染前报错 |
| 没有 `timeline.json` | 由分镜素材生成结构占位，标 `placeholder`，审核界面明确提示 |

仍然硬失败（审批完整性，不能降级）：未批准就制作/导出、逐镜返修暗改其他镜头、批准后文件哈希变化、产物索引缺失到无法判断格式。

## 四、实际验证

```text
npm test                          → 92 项通过（含新增 timeline 14 项）
npm run typecheck                 → 通过
npm run build                     → 通过
node scripts/smoke-timeline.mjs   → 真实渲染 640x360 时间轴（半分辨率预览），生成 Player
node scripts/integration-timeline.mjs → 纯数据项目：分析 → 方案 → 首镜 → 逐镜 → 成片 → 审批 → 1080 导出（480x270 合成素材）
node scripts/browser-smoke-timeline.mjs → Player 在真实 Chromium 中渲染并定位到第 40 帧
node scripts/smoke-render.mjs     → 原生兜底路径仍可真实渲染
node scripts/integration-native.mjs → 原生工程完整审批闭环仍通过
npm run check                     → renderer 报告 modes: ["timeline","native"] 与引擎 browser/cache/entry
```

## 五、未完成 / 未验证

- 没有用真实 Agent + 真实 Skill 跑出过带 `timeline.json` 的产物；所有时间轴渲染验证都用合成数据。
- `timeline.json` 的 sidecar 格式只写在任务书和文档里，没有 JSON Schema 校验器；编译层只做结构检查。
- Player 只在 Chromium 无头环境里验证了渲染与 seek；控件交互（播放/暂停按钮、进度拖动）未做自动化验证，`scripts/browser-smoke.mjs` 仍针对旧的 `player-entry`。
- 主题 token 目前不进入 Web 工作台，只在渲染侧生效。
- 图片/视频图层的 `position` 只支持宽高，不支持精确坐标。
- 原生 Skill 工程在其工作目录内同样**不创建 `node_modules`**：渲染时由 webpack `resolve.modules` 与 esbuild `nodePaths` 显式从共享 runtime 解析依赖；旧版本留下的链接会在阶段准备时清理。
