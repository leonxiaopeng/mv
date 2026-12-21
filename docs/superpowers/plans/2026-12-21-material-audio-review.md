# 素材创作：成片后可选「音频校准（earshot）」实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把 earshot 音频检查从 `plan`/`production` 两段 Agent 任务里移出，改为成片审核页由用户可选触发的 `audio-review` 阶段；`production` 变成纯确定性渲染+质检。

**Architecture:** 新增内部阶段 `audio-review`（不在 `flow` 审核链、不开新检查点），从成片抽 `audio/mix.wav` → 同会话 Agent 用注册表 review 工具检查并写 `audio/sound-review.json` → 若改了声音/镜头则按 NMT 缓存重合成并让 Agent 复核一轮（≤2 轮）→ 重跑 `runMaterialQa` → 生成新 `revisions.production`、失效成片审批、回 `DELIVERY_REVIEW`。`production` 去掉 Agent 调用，只渲染、质检、开成片审核。

**Tech Stack:** Node/TypeScript server (`apps/server/src/material/*`), React web (`apps/web/src`), node:test + ffmpeg fixtures.

**Spec:** `docs/superpowers/specs/2026-12-21-material-audio-review-design.md`

## Global Constraints

- 任何预设必须经方案审核才能制作、经成片审核才能高清导出；不得替用户批准。
- 返修必须失效相应审批（`ctx.invalidate(project,'production')`）。
- 未执行的检查不得写成通过（`sfx-review` 默认 `not_checked`）。
- AI 任务只能写当前任务工作目录。
- 非目标：不改其他预设流程；不改审核闸门顺序；`audio-review` 不改脚本/分镜结构。
- 变更后运行 `npm test`、`npm run build`、`npm run typecheck`。

## Review Focus

- 成片没有音轨时触发 `audio-review`：必须给出明确错误并恢复 `DELIVERY_REVIEW`，不出现 `FAILED` 卡死。
- 已有 queued/running 任务时再次点击按钮：拒绝且不产生重复 job。
- Agent 改动了声音事件：重合成后 `sound-review.json` 的 sha256 指向新 `audio/mix.wav`（最多两轮自动复核）；始终对不上时质检必须给 `warning` 而不是 `passed`。
- 没有成片（只有初稿 `revisions.plan`）时触发：拒绝。
- `audio-review` 失败（Agent/ffmpeg 报错）：恢复 `previousStatus`（`DELIVERY_REVIEW`），成片版本不被破坏。

---

### Task 1: `production` 去掉 Agent 与 earshot

**Files:**
- Modify: `apps/server/src/material/production.ts`
- Modify: `apps/server/src/material/prompt.ts`
- Modify: `apps/server/src/material/qa.ts`
- Modify: `apps/server/src/material/agent.ts`
- Test: `test/material-production.test.mjs`, `test/material-review.test.mjs`

**Interfaces:**
- Produces: `renderFull(...)` exported from `material/production.ts`（`{ctx,cwd,projectDir,project,artifact,artifactManifest,job,onLog}` → `{output,result,mixManifest}`，保留提取 `audio/mix.wav` + 写 `audio/mix-manifest.json`）。
- Produces: `materialPrompt` 支持 `stage==='audio-review'` 边界文案；`production` 边界改为不含 earshot 要求；声音段落注明只在音频校准阶段写 `sound-review.json`。
- Produces: `qa.ts` 无 sound-review 时详情含「可在成片审核页选择『音频校准』」。

- [ ] **Step 1:** 改 `material-production.test.mjs` 的 `setup` 去掉 production Agent 写 `sound-review` 的模拟；断言 production 不调用 Agent（`calls.some(c=>c.task.stage==='production')===false`），`sfx-review` 为 `not_checked` 且 detail 提到「音频校准」。同步改 `material-review.test.mjs` 的 production 分支（删去 sound-review 写入）。
- [ ] **Step 2:** 运行 `node --test test/material-production.test.mjs test/material-review.test.mjs` 确认失败。
- [ ] **Step 3:** 实现上述修改：`runMaterialProduction` 删除 `runMaterialAgent` 与二次收集/重渲分支（`preSnapshots`、`changedScenes` 可删；`draft.changedScenes` 置 `[]`）；`renderFull` 导出；`prompt.ts` 文案更新；`qa.ts` 详情更新；`agent.ts` 对 `stage==='audio-review'` 也清空 `task.feedback`。
- [ ] **Step 4:** 运行两测试通过。**注意**原「有 sound-review 时 passed」的用例改为在 `runMaterialQa` 层保留（复核哈希用例保留）。
- [ ] **Step 5:** 提交。

### Task 2: `audio-review` 阶段与触发入口

**Files:**
- Create: `apps/server/src/material/audio-review.ts`
- Modify: `apps/server/src/material/stage.ts`
- Modify: `apps/server/src/material/agent.ts`（若需 stageOverride 类型）
- Modify: `apps/server/src/workflow/job-runner.ts`
- Modify: `apps/server/src/workflow/project-ops.ts`（`startAudioReview`）
- Modify: `apps/server/src/workflow/transitions.ts`（`statusForStage['audio-review']='DELIVERY_REVIEW'`）
- Modify: `apps/server/src/workflow/machine.ts`（暴露 `startAudioReview`）
- Modify: `apps/server/src/routes/projects.ts`（case `audio-review/run`）
- Test: `test/material-production.test.mjs`

**Interfaces:**
- Produces: `export async function runMaterialAudioReview({ctx,project,job,projectDir,cwd,onLog})`；`export function startAudioReview(ctx,id)`（`project-ops.ts`）；`POST /api/projects/:id/audio-review/run`；`Workflow.startAudioReview(id)`。
- Consumes: Task 1 的 `renderFull`、`runMaterialAgent({stageOverride:'audio-review'})`、`collector`、`syncMaterialSound`、`sceneContentHashes`、`changedMaterialScenes`、`runMaterialQa`、`writeMaterialQaReport`、`sha256File`。

- [ ] **Step 1:** 写失败测试（`material-production.test.mjs`）：到 `DELIVERY_REVIEW` 后调用 `w.startAudioReview(p.id)` → `w.tick()`；Agent 收到 `task.stage==='audio-review'` 且 `task.mixManifest.file==='audio/mix.wav'` + sha256；写入 `sound-review.json`（用 `task.mixManifest` 的 file/sha）；断言 `sfx-review==='passed'`、`checkpoints.delivery.status==='pending'`、新 `revisions.production.jobId===audioJob.id`、旧版本进入 `revisionHistory`、`approvals` 不含新 production；断言未改文件时不重复渲染（`renderCalls` 只多一次复合成或零次，按实现：无变化时复用当前预览不调用 `renderer.render`）；另加拒绝用例（无成片 / 任务运行中）。
- [ ] **Step 2:** 运行 `node --test test/material-production.test.mjs` 确认失败。
- [ ] **Step 3:** 实现：
  - `audio-review.ts`：校验 `revision=project.revisions.production`；取预览 `previews/<revision.jobId>.mp4`（或 `revision.draft.preview`），ffmpeg 抽 `audio/mix.wav` 并写 `mix-manifest.json`（复用 `renderFull` 里的抽取逻辑：可在 production.ts 导出 `extractMix(cwd, previewOutput, mixFile)`，`audio-review.ts` 调用后自行写 manifest；保持 `mixManifest.preview` 为相对路径）。无音轨抛错「当前成片没有音轨，无法做音频校准」。
  - `runMaterialAgent({stageOverride:'audio-review'})` 传入 `mixManifest`（`runMaterialAgent` 的 task 已读 `job.mixManifest`——设为 `job.mixManifest=mixManifest`）。
  - 比较前后 `sceneContentHashes` 与声音事件；有变化则 `syncMaterialSound` → `renderFull` 重合成（仅一次；若第二轮 Agent 后仍变，再合成一次），再次调用 `runMaterialAgent({stageOverride:'audio-review'})` 复核新混音，循环最多 2 轮 Agent。
  - 无变化时使用当前预览（`cp` 当前预览到 `previews/<job.id>.mp4`）；有变化则 `renderFull` 输出并复制到 `previews/<job.id>.mp4`（`renderFull` 已复制 `previews/<job.id>.mp4`）。
  - 重跑 `runMaterialQa({cwd,artifact:finalArtifact,previewFile:finalPreview})` + `writeMaterialQaReport` + `cp` 到 `cwd/qa-report.json`；`artifact.requireAudio` 保持；`finalArtifact = collector.collect(cwd,'production')` 重新收集。
  - 新 revision：`{...revision, artifactManifest:finalManifest, artifactAdapterId:config.artifact, artifact:finalArtifact, cwd, jobId:job.id, hash, draft:{...,preview:`previews/${job.id}.mp4`,playerUrl:`/player/${project.id}/${job.id}/index.html`,qa,changedScenes,mix:finalMix}, createdAt}`；旧 revision 推入 `revisionHistory`。
  - `ctx.invalidate(project,'production')`；`delete project.outputJob`；`ctx.openCheckpoint(project,'delivery')`；`setState(project,'DELIVERY_REVIEW',...)`；`ctx.syncWorkspace`；`job.status='completed'`。
  - `project-ops.ts` `startAudioReview`: `store.transaction`，断言 `isMaterialPreset`、`revisions.production.artifact`、无 queued/running job；`ctx.enqueue(project,'audio-review',{previousStatus:project.status})`。
  - `job-runner.ts`: `if(job.stage==='audio-review'){await runMaterialAudioReview(...); ...; return;}`（与 preview-refresh 一致，在 catch 中把 `audio-review` 与 `preview-refresh` 并列恢复 `previousStatus`；注意 `enqueue` 对 `audio-review` 是否改状态：`statusForStage['audio-review']='DELIVERY_REVIEW'` 会设状态，失败恢复 `previousStatus`）。
  - `transitions.ts` 加映射；`machine.ts` 加 `startAudioReview(id){return startAudioReview(this,id)}`；路由 `case 'audio-review/run': result=workflow.startAudioReview(id); break;`。
  - `stage.ts` 无需改（`runCreativeStage` 不会走这里；`job-runner` 直接分派）。
- [ ] **Step 4:** 运行 `node --test test/material-production.test.mjs test/material-review.test.mjs test/material-draft.test.mjs` 通过。
- [ ] **Step 5:** 提交。

### Task 3: Web 按钮与标签

**Files:**
- Modify: `apps/web/src/pages/ProjectReview.tsx`
- Modify: `apps/web/src/components/ProjectProgress.tsx`
- Test: `npm run typecheck`（Web 无单测，按现有模式）

**Interfaces:**
- Consumes: `action('audio-review/run',{})`。

- [ ] **Step 1:** `ProjectProgress.tsx` 的 `jobStageLabels` 加 `'audio-review':'音频校准（earshot）'`。
- [ ] **Step 2:** `ProjectReview.tsx` 的 `ProductionReview` 成片阶段（`stage==='production'` 且 `p.preset==='chaipian-remake'` 且 `!viewingOld`）渲染可选操作区：提示文案 + 按钮「音频校准（earshot）」（`disabled={locked}`，点击 `void action('audio-review/run',{})`；已有运行任务时 `locked` 已禁用）。可用简单 `useState` busy。
- [ ] **Step 3:** `npm run typecheck && npm run build`。

### Task 4: 全套验证与提交

- [ ] **Step 1:** `npm test`（全量）→ 全绿。
- [ ] **Step 2:** `npm run typecheck`。
- [ ] **Step 3:** `npm run build`。
- [ ] **Step 4:** 提交（如未分步提交则合并一次提交，说明文案）。
