# HTML 渲染适配与声音事件

## 独立调用分析

本地 `../NMT-video-factory/engine/render.mjs` 是独立 CLI：输入 `--page`、`--from/--to`、`--fps`、`--audio`，仅依赖 puppeteer-core、Chrome 和 FFmpeg。页面协议为 ready Promise、renderAt(t 秒)、DURATION，可乱序 seek。原版固定 1920×1080，每输出帧一次截图，支持时间范围，但没有跨任务的镜头缓存，音频是整轨截取，流程结束删除截图。工厂的策划、拆片、审片台并不是调用渲染器的前提。

因此 mv 没有复制整个工厂，也没有把其绝对目录变成运行依赖。新增 `apps/renderer/src/nmt.ts`，独立适配相同页面协议，支持项目声明尺寸、每镜入口、内容缓存、FFmpeg 编码/拼接/混音。原 NMT 的 MIT 实现作为协议参考，本次未复制其组件库或控制流程。

## 入口与兼容性

创建页选择「HTML 动效（试用，可局部渲染）」。方案、分镜、首镜、成片审核与高清导出的现有 flow 不变。脚本/分镜 Skill 仍负责内容设计；显式 HTML 目标会覆盖其 Remotion 专属实现要求。

保留旧渲染器和旧项目。索引提供 nmt 与 remotion 两套真实源码时，HTML 失败可回退所索引的 Remotion 工程并报告原因；不会凭空把 HTML 转成 Remotion。取消任务不触发回退。尚未全局切换默认：本次只有合成测试片及代码回归验证，没有真实 AI 复杂项目验证。

索引示例：

```json
{
  "engine": "nmt",
  "storyboard": "storyboard.json",
  "nmt": {
    "entry": "index.html",
    "scenes": {
      "s01": {"entry": "shots/s01.html", "dependencies": ["assets/photo.png"], "timeOrigin": "scene"}
    },
    "dependencies": ["shared/theme.css"],
    "motionBlurSamples": 1,
    "audioTracks": [{"file":"audio/voice.wav", "startFrame":0, "gainDb":0, "kind":"voice"}]
  }
}
```

每镜独立入口默认使用镜内时间；`timeOrigin: global` 使用全片时间。没有独立入口时使用总入口与全片时间，但总入口变化会保守失效多个镜头。必须声明浏览器未请求到的隐式依赖；本地实际请求的资源也会进入缓存键。禁止导出时依赖未固定的外部 URL，应先下载进任务目录。

ready 必须等待字体、图片、媒体与必要数据。renderAt(t) 必须是可重复、可乱序调用的完整状态更新，不能累积上一次调用的位移。导出时冻结 Date、重置伪随机状态、禁止 setInterval，并暂停/定位 CSS 与 WAAPI 动画；这些措施不能证明任意用户 JavaScript 都是纯函数，仍须用乱序 seek 测试检查组件。视频素材应按指定时间定位并提供 frameReady Promise。默认每帧一次截图；显式 `motionBlurSamples: 2–8` 才增加采样和 FFmpeg 平均合成成本。

图片缓存按镜头入口、依赖内容摘要、尺寸、fps、时长、时间原点、质量、采样参数及实现版本隔离，缓存 MP4 另有内容校验。音轨变化不失效图片缓存。缓存保存在任务 `.runtime/nmt`，不会成为 Agent 产物或修改审批数据库。

继续使用 `/player/<project>/<revision>/index.html`：审核页提供实时 HTML 预览入口，含全片、镜头选择、拖动定位和片段播放。正式交审仍以 FFmpeg 输出的 MP4 为准；实时浏览器可能跳显示帧以追赶播放时钟。完整预览音轨由同一混音结果提取。正式导出保持分镜声明的尺寸和帧率，要求 4K 时应在工程/分镜明确声明 4K，不能把低分辨率产物称为 4K。

## 音效两阶段处理

脚本/分镜阶段在 sound-plan.json 或 scenes[].soundEvents 规划意图、声音 ID、sceneId、eventId、plannedFrame。实现后的页面 CUES 声明实际 `{id, localFrame}`；也可提供 motion-events.json。实际事件帧取代估计帧，未匹配到有效动作的规划不会直接进入混音。

共享 `sound-library.json` 汇总现有音频库，继续通过 asset-finder 检索取得项目内文件。先检索复用共享库和 Skill 自带目录，只有缺少合适候选才让制作执行器生成；查询、候选、不采用原因及来源/许可/生成参数应保留在声音记录。当前 Skill 调用由制作执行器执行，控制器不会硬编码三个 Skill 的生成命令，也不会把规则说明冒充已执行的声音生成。

工具推荐写在可修改的 config/sound-tools.json 中，支持自定义角色和替代注册表。文件、命令或注册表缺失只产生降级提示，允许复用现成文件、更换工具或省略可选音效。外部上传审听仍需用户授权。

最终事件保存于 `.runtime/sound/sfx-cues.json`，包含稳定 ID、对应片段、规划/实际触发帧、文件、来源及参数；HTML 渲染结果的事件同时进入审核 revision。单镜处理保留其他镜头已解析记录，画面重新校准不会重新生成无关音效。音轨裁剪、延时、音量、合并、限制峰值由 FFmpeg 完成。破损音效混音失败时保留画面并列出问题，不能标记为声音检查通过。

## 本次验证

`npm test`、`npm run build`、`npm run typecheck`。真实浏览器回归覆盖：乱序重复 seek 的 PNG 一致、字幕第 2/3 帧切换、首次 16 帧/缓存 0 帧/修改第二镜 8 帧、单镜输出、规划第 1 帧校准为实际第 3 帧并合入音轨、破损音轨降级且不重新截图、可选注册表失败不阻断。

可复跑 `node scripts/benchmark-renderers.mjs <新输出目录>`。报告及样片在 `.runtime/render-comparison-final/`。这是 320×180、12 fps、16 帧、两镜的合成测试，不能代表真实 AI 成片或 4K 性能。两路输出尺寸、fps、帧数及时长一致；全片逐帧 PSNR 57.76 dB，含动作与字幕区域，字幕语义由固定夹具及边界 DOM 回归验证，不是 OCR 验收。

| 场景 | NMT 墙钟 | Remotion 墙钟 | NMT 峰值进程树 RSS | Remotion RSS |
| --- | --- | --- | --- | --- |
| 首次 | 3.63 s | 11.49 s | 477 MiB | 1241 MiB |
| 未修改再渲染 | 0.34 s | 4.56 s | 101 MiB | 793 MiB |
| 修改第二镜并单镜渲染 | 2.05 s | 9.22 s | 492 MiB | 643 MiB |

首次 CPU 时间估算分别约 1.00/12.91 秒；缓存约 0.12/3.83 秒；单镜约 0.72/4.26 秒。CPU 与 RSS 为每 100 ms 对进程树采样所得估计，非操作系统精确累计；不同编码参数与初始化成本也影响结果，不能外推长片性能。NMT 默认每帧一次截图，本次首次 16 次、局部修改 8 次。

后续全局默认切换需覆盖真实素材、字体、视频解码、复杂转场、多轨混音和高清长片，并确认对应生产 Skill 能实际生成合格 HTML 工程；本次不冒充已完成这些 AI 验证。
