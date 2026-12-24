# OpenTake 制作流程对照与借鉴清单（2026-12-24）

对照对象：https://github.com/saf1102/opentake-standard（本地只读 clone，commit 见仓库 HEAD）。
目标不是复制实现，而是补上“真实一跑就能自己走完”的流程能力。原则仍是现有审批与产物核验不变，只增强自检、机检与自愈。

| OpenTake 流程 | OpenTake 做法 | mv 改造前 | 本次处理 |
|---|---|---|---|
| 填单 → BRIEF.md | 平台写一页任务书：风格、素材、画幅/时长、声音、工具与规则 | 已有 BRIEF.md（节点化时新增） | 保留；补“自己做完、不要向用户提问、拿不准按合理默认并写 REPORT.md” |
| 方案 | plan.json 可选，不强制文件 | 已按设计加可审方案硬产出（允许 plan/script 二选一 + 摘要兜底） | 保留 |
| 一轮制作 | read-style → read-input → plan → code → self-check，`film progress` 写 progress.json，事件自动归类节点 | 已加节点、progress.json、studio progress、硬产出 | 保留 |
| 结构自查 | `hfx check` 结构 lint，必须 0 error | 已加 `studio check` + check-report + 平台复跑 | 保留；报告缺失/过期由平台补写（平台复跑 0 error 时） |
| 自己看画面 | `hfx look` 接触表 + view_image 自查 | 无等价能力；仅平台渲染后人工审核 | **新增平台机检 + 接触表**；机检问题自动让 Agent 修一轮（Agent 可看接触表路径） |
| 平台渲染 | 平台逐帧渲染，Agent 不渲染导出 | 已有平台渲染 | 保留；recipe 生产强制真实渲染以做机检（非 recipe 不变） |
| 机检 | ffprobe/ffmpeg：画幅、时长、音轨、静音、响度、黑场；抽帧接触表 | 有视觉 QA 代码但生产主链路不跑 | **新增 recipe 成片机检**：画幅/时长/音轨/音量/黑场/冻结/重复 + 接触表，写入 quality.mediaQa |
| 机检不过再改一轮 | review 失败 → polish 一轮 → 再渲染再检 | 无自动修复；直接进人工审核 | **新增最多一轮自动机检修复**：把检查项发给 Agent，重收集/自查/渲染/复检；仍不过则带着提示进审核，不失败 |
| 渲染/页面执行失败 | 页面执行错误 → 自动让 Agent 修源码一次 → 重渲染 | 渲染错误直接 job 失败 | **新增最多一轮渲染失败自动修复**（保留工程与会话） |
| 审片 Agent | 可选第二 Agent 看图（默认关闭） | 无 | 暂不引入独立审片 Agent；平台确定性机检优先，避免额外慢/贵 |
| 模型繁忙 | 自动重试一次（保留会话与排队的话） | 直接失败 | **新增临时失败自动重试一次**（overloaded/429/503/rate limit 等） |
| 会话 rollout 丢失 | 新会话继续，保留工程 | 已有 Codex 会话恢复逻辑 | 已有 |
| 用户插话 | 运行中排队，下一轮带入；交付后自动开修改轮 | 已有消息队列/会话继续 | 已有 |
| 联网申请 | Agent 写 network-request.json → 用户允许下一轮联网 | 走素材/供应商与沙箱策略 | 暂不引入（与现有素材库/网络边界冲突，需单独设计） |
| 交付版本 | vN 视频+海报+段落+说明；人工编辑可带到下一版 | 已有 revision/审批/工作台编辑 | 已有 |
| 响度标准化 | 程序统一 −14 LUFS / ≤ −1 dBTP | 现有混音只做 limiter | **recipe 混音增加 −14 LUFS/≤−1 dBTP 标准化**（平台侧；非 recipe 保持原样） |
| 渲染百分比进度 | render step progress(0–100) | 只有 running/done | **recipe 渲染节点显示渲染器日志里的百分比**（原生/comp 有进度时） |
| 强制一轮打磨 | 只在机检/审片不通过时 | 按需自动修复 | 已按“不过才改一轮”实现 |

## 本次实际改动
- `apps/server/src/qa/recipe-media.ts`：成片机检（visual QA 复用 + 全局黑场 + 接触表）。
- `apps/server/src/workflow/creative-stage.ts`：recipe 生产强制真实渲染；机检失败自动修一轮；渲染失败自动修一轮；机检提示写入 revision.quality 与 reviewWarnings；临时模型失败自动重试一次；对话修改作品也走同一渲染+机检+修复门禁。
- `apps/server/src/workflow/workbench-apply.ts`：工作台修改应用后的整片渲染也跑机检并自动修一轮。
- `apps/server/src/workflow/review-repair.ts`：单镜返修渲染出的镜头片段也跑机检，问题写回返修意见。
- `apps/server/src/workflow/stage-handlers.ts`：刷新整片预览时对 recipe 成片跑机检，提示写入版本质量与审核问题。
- `apps/server/src/artifacts/audio-mix.ts` + renderer：recipe 混音统一 −14 LUFS / ≤−1 dBTP；预览、音频复核、导出使用同一目标。
- `apps/server/src/workflow/recipe.ts` / `creative-context.ts`：BRIEF/提示词补“自行完成、不提问、REPORT.md 逐条对照用户要求”。
- `apps/server/src/workflow/recipe.ts`：`finishRecipeJob` 收尾 running 节点，避免完成后仍显示进行中；audio-review 结束补收尾。
- 测试：`test/recipe-media-qa.test.mjs`（机检、自动修复、仍不过保留结果、渲染失败修复）、方案补轮/繁忙重试等。

## 尚未借鉴/暂缓的理由
- 独立看图审片 Agent：OpenTake 默认关闭；当前用确定性机检 + 一轮修复，避免额外模型调用。若用户要求更“像人”的审片，可再按 OpenTake 的 REVIEW_SCHEMA 加可选 reviewer。
- 联网申请：mv 已有素材供应商/网络边界；直接开放 Agent 联网会破坏授权模型，需要单独设计。
