# 素材创作：成片后可选「音频校准（earshot）」· 设计

日期：2026-12-21

## 意图与为什么

素材创作（`chaipian-remake`）现在把 earshot 声音检查塞在 `plan` 与 `production` 两段 Agent 任务里：
- `plan` 提示词要求写 `audio/sound-review.json`，Agent 在初稿阶段就尝试调用 earshot，碰到沙箱缓存权限后花时间排查，拖慢初稿（已用 `EARSHOT_HOME=<项目>/.studio-cache/earshot` 修掉权限冲突）。
- `production` 阶段强制再跑一次 Agent，用 earshot 检查成片混音并按需改 cue、重渲。用户无法选择要不要做，且每次成片都多一轮昂贵的 Agent 往返。

用户希望：**先出成片；是否用 earshot 给音频做校准由用户在成片审核页自己选**。默认不做，点按钮才做；结果如实写进质检报告，改动了成片就失效审批、回到成片审核。

## 目标

1. `plan` / `draft-update` 不再要求也不运行 earshot；初稿提示词明确「音频校准是成片后的可选步骤」。
2. `production` 不再调用 Agent，改为确定性的「按镜缓存渲染成片与混音 → 确定性质检 → 成片审核」。
3. 成片审核页为素材创作项目提供可选按钮「音频校准（earshot）」，入队一个新的内部 job 阶段 `audio-review`。
4. `audio-review` 阶段：从当前成片抽出实际混音 → 同会话 Agent 按 `sound-tools.json` 的 review 角色工具（默认 earshot）检查并写 `audio/sound-review.json` → 若 Agent 改了画面/声音 cue，平台按缓存重新合成成片与混音并让 Agent 再复核一轮新混音（最多两轮）→ 重跑确定性质检 → 生成新的成片版本、失效成片审批、回到成片审核。
5. 没跑 earshot 时质检项 `sfx-review` 仍如实标「未检查」，并提示可在成片审核页触发音频校准。

## 非目标

- 不改变方案审核、成片审核、高清导出的闸门顺序；不替用户批准。
- 不在 `audio-review` 里改脚本/分镜结构，不重做整片内容；只允许修正声音事件/音效参数与必要的画面修正，其他镜头保持不动（由 NMT 按镜缓存复用）。
- 不把 earshot 结果直接当成通过：哈希对不上/未执行仍标未检查或警告。
- 不改动其他预设的流程。

## 关键决定

### 方案对比（已与用户确认选 A）

- **A（选定）**：新增可选内部 job 阶段 `audio-review`，在成片审核页由用户按钮触发；`production` 去掉 Agent 调用，变成确定性渲染+质检。
- B：不加新阶段，给 `production` 加 `soundOnly` 分支复用；语义混杂、审批处理容易出错。
- C：按钮只跑 earshot 出报告、不让 Agent 改音频；不符合「校准」诉求。

### 阶段与状态

- `audio-review` 是**不由 flow 声明的可选阶段**：不进入 `flowFor` 的审核链，不产生新的审核检查点；只作为 job 阶段存在。
- `startAudioReview(ctx, id)`（新文件 `apps/server/src/material/audio-review.ts`）：
  - 仅素材创作预设（`isMaterialPreset`）；要求已有 `revisions.production` 成片；要求当前没有 queued/running 任务。
  - `ctx.enqueue(project, 'audio-review', {previousStatus: project.status})`；`enqueue` 不改变项目状态（加入豁免列表，或由 `statusForStage` 映射为 `DELIVERY_REVIEW`）。采用：`statusForStage['audio-review']='DELIVERY_REVIEW'`，运行期间状态保持/变为成片待审；job-runner 失败时恢复 `previousStatus`（与 `preview-refresh` 相同处理），不把项目标成 FAILED。
- `job-runner.ts` 分派 `audio-review` → `runMaterialAudioReview`。
- 路由：`POST /api/projects/:id/audio-review/run` → `workflow.startAudioReview(id)`；`Workflow` 暴露同名方法。

### `audio-review` 执行细节（`material/audio-review.ts`）

1. 校验 `revisions.production`；取当前成片预览文件（`projectDir/previews/<revision.jobId>.mp4` 或 `revision.draft.preview`），用 ffmpeg 抽出 `audio/mix.wav`，写 `audio/mix-manifest.json`（file/sha256/preview/at，与 `production.ts` 的 `renderFull` 同构）。无音轨则报错「当前成片没有音轨，无法做音频校准」，失败后恢复待审状态。
2. 准备 `sound-tools.json`、收集当前 artifact。
3. Agent 同会话（`runMaterialAgent`，`stageOverride:'audio-review'`）：任务上下文带 `mixManifest`；提示词给出「音频校准」阶段边界：对 `audio/mix.wav` 用注册表 review 工具检查，写 `audio/sound-review.json`（`reviewedFile`、`reviewedSha256`、工具/版本、实际命令、测量结果、结论）；确有需要才改 `sound-plan.json`/镜头声音事件，不改无关镜头。
4. 收尾：重新收集 artifact、算 `sceneContentHashes` 与声音事件签名（cue 解析结果哈希）并与 Agent 之前对比。
   - 若镜头或声音事件有变化：`syncMaterialSound` 后调用 `renderFull` 重新合成（NMT 按镜缓存复用未变镜头；混音重新生成），更新 `mixManifest`；当轮次 < 2 时再调用一次 Agent 复核新的实际混音（提示词注明平台已重新合成、请针对新的 mixManifest 重查并更新 `sound-review.json`，无新问题不要再改文件）。最多两轮；第二轮仍改动的，以实际新混音为准，质检会如实给出哈希不一致警告。
   - 若没有变化：不重渲，沿用当前成片预览与 `mixManifest`（复制当前预览为 `previews/<job.id>.mp4` 作为新版本预览）。
5. `runMaterialQa` 重跑确定性质检（`sfx-review` 将读取 Agent 写出的 `audio/sound-review.json` 并与 `audio/mix.wav` 的 sha256 比对），写 `qa-report.json` 并复制到 `cwd/qa-report.json`。
6. 生成新的 `revisions.production`（旧版本进 `revisionHistory`；`jobId=job.id`，`hash` 含 artifactManifest、artifact 与 qa 状态），写 `.studio/render-manifest.json`；`ctx.invalidate(project,'production')` 失效成片审批与导出、`delete project.outputJob`、`ctx.openCheckpoint(project,'delivery')`、状态设为 `DELIVERY_REVIEW`、`syncWorkspace`；可选素材库入库与 production 一致。

### 提示词与文案

- `material/prompt.ts`：
  - 新增 `stage==='audio-review'` 阶段边界（如上）。
  - `production` 边界改为：平台按缓存渲染成片并做确定性质检；本阶段不自动运行 earshot，音频校准由用户在成片审核页选择触发。
  - 通用「声音」说明中注明：`audio/sound-review.json` 只在「音频校准」阶段写入；初稿与局部更新阶段不要运行 earshot，也不要写 sound-review 冒充通过。
- `material/agent.ts`：`audio-review` 阶段不把历史 feedback 当本轮修改项（与 plan 一样清空 `task.feedback`）。
- `material/qa.ts`：无 `sound-review.json` 的 `sfx-review` 详情改为「没有 audio/sound-review.json（未执行 earshot 等声音检查；可在成片审核页选择『音频校准』）」。
- `material/production.ts`：删除 Agent 调用及其后二次收集/重渲分支，只保留渲染→质检→版本→成片审核。
- 导出 `renderFull`（或抽取共享函数）供 `audio-review` 复用；抽出混音的函数一并复用。

### Web

- `ProjectReview.tsx` 的 `ProductionReview`：当 `p.preset==='chaipian-remake'`、处于成片阶段且非查看历史版本时，展示可选操作区：说明 + 按钮「音频校准（earshot）」；点击 `action('audio-review/run',{})`；锁定规则沿用 `locked`（有运行中任务时禁用）。
- `ProjectProgress.tsx` 的 `jobStageLabels` 增加 `'audio-review':'音频校准（earshot）'`。

### 测试

- `test/material-production.test.mjs`：
  - 成片阶段不再调用 Agent；`sfx-review` 默认 `not_checked`；然后成片审核 `DELIVERY_REVIEW`。
  - 触发 `audio-review`：Agent 收到 `stage='audio-review'` 与 `mixManifest`（`audio/mix.wav` + sha256），写入带实际哈希的 `sound-review.json` 后质检 `sfx-review` 为 `passed`；生成新 production 版本且成片审批失效回到待审。
  - Agent 修改声音事件触发重新合成时，会自动追加一轮复核，最终 `sound-review.json` 与最新 `mix.wav` 哈希一致（或在不一致时质检如实给出警告）。
  - 保留哈希不一致时 `sfx-review` 为 warning 的用例。
  - 没有成片时触发、或已有任务运行时触发应被拒绝。
- 适配现有 `test/material-review.test.mjs`（production 不再写 sound-review）与 `test/material-draft.test.mjs` 断言。
- 运行 `npm test`、`npm run typecheck`、`npm run build`。

## 已核实事实

- `material/prompt.ts`、`material/agent.ts`、`material/production.ts`、`material/draft.ts`、`material/update.ts`、`material/qa.ts`、`skills/sound-tools.ts`、`skills/sound-events.ts` 为现有素材创作链路。
- `enqueue` 豁免阶段列表在 `workflow/project-ops.ts:207`；job 分派在 `workflow/job-runner.ts`；失败恢复分支在 job-runner catch。
- NMT 渲染在 `apps/renderer/src/nmt.ts`：镜头缓存命中时仍会 `prepareSoundEvents` + `muxAudio` 重新混音，因此声音事件变化也能通过整片渲染重新混音。
- 素材创作 `production` 版本的预览路径为 `previews/<jobId>.mp4`；`/player/<project>/<job>/index.html` 路由已存在。
- earshot 缓存通过 `EARSHOT_HOME` 指向项目内 `.studio-cache/earshot`（已实现，`agents/sandbox.ts` 的 `toolCacheEnvironment`）。
