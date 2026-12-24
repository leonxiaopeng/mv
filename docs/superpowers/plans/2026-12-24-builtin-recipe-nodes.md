# 内置创作流程节点化（自由创作 / 素材创作）Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 给 `自由创作`（无外部 Skill）与 `素材创作` 两条内置链路加上 OpenTake 式的 BRIEF、节点模型、平台 `studio check` 与硬产出验收，同时保留全部审批、哈希与导出闸门。

**Architecture:** 新增共享校验模块（`studioSourceDigest` + `runStudioCheck` + CLI），服务端用同一实现复跑；新增 `recipe.ts`（模板、BRIEF、节点状态、方案新鲜度判定）与 `recipe-runtime.ts`（进度轮询、节点推进、检查门禁）；在 `creative-context.ts` 写入 `BRIEF.md` / `check-input.json` / `studio.mjs` 并调整提示词；在 `creative-stage.ts`、`stage-handlers.ts`、`review-repair.ts`、`workbench-apply.ts` 挂节点与闸门；`ProjectProgress` 展示节点状态。其他预设与历史项目走原路径。

**Tech Stack:** Node ≥22.18（直接运行 `.ts`，类型擦除）、`node --test`、SQLite Store + `Workflow` 队列、React/Vite 前端。不新增依赖。

**Spec:** `docs/superpowers/specs/2026-12-24-builtin-recipe-nodes-design.md`

## Global Constraints

- Node ≥ 22.18（当前本机 Node 25）；不新增 npm 依赖；代码风格遵循仓库现状（无整形器、紧凑单行、中文注释）。
- 只对创建时冻结 `project.recipe = 'builtin-nodes'` 的项目生效：`自由创作`（`preset` 为 `custom`/缺省、有 `config.creation`、无外部 Skill）与 `素材创作`（`preset === 'chaipian-remake'`、无外部 Skill）。历史项目、其他预设、选了外部 Skill 的项目行为不变。
- 不改变现有 flow（自由创作 `plan → keyframes → production`；素材创作 `plan → production`）；不改 `assertProductionGate`、审批哈希、返修失效、`verifyRevision`、渲染器与产物格式。
- 审批都由用户完成；平台不代批准，不把失败写成通过；不改写 `AGENTS.md` 原则。
- 不复制原始 `STYLE.md`；BRIEF 只引用 `skills_producer/context/style/` 摘要与既有 `styleGuidance`。
- `studioSourceDigest` 与 `revision-hash.ts:sourceDigestOf(manifest)` 是两个不同的摘要，不得混用或改名替换。
- `check-report.json` 里的 `sourceDigest` 必须等于 `studioSourceDigest(cwd)`；平台不信任 agent 报告本身，必须自行复跑 `runStudioCheck`。
- 硬节点校验只在 job 收尾进入交付路径时执行；`pauseForInteraction`、`acceptedDraft` 复用、`recoveredManifest` 渲染恢复、纯对话不触发硬验收和补轮。
- 软节点（`read-style`、`read-input`）缺证据只能标 `skipped`（“未单独执行”），不能编造完成时间。
- 变更结束运行 `npm test`、`npm run build`、`npm run typecheck`；测试使用假 Agent / 合成媒体，不得声称真实 AI 验收。

## Review Focus

1. 非 recipe 项目（历史项目、选了外部 Skill 的自由创作、Talkcraft/Shotcraft/Table/onetake）必须逐字不变：不加 BRIEF、不改提示词、不卡 check；由 Task 4/5 的“非 recipe 不写 BRIEF / 无 recipe 字段”断言与现有全部测试保护。
2. recipe 项目 agent 停下来提问/待批准时不能被硬验收或补轮打断：由 Task 6 的“澄清交互暂停不触发补轮”测试保护。
3. 平台复用路径（`acceptedDraft`、`recoveredManifest`）与纯网页/既成视频交付不能被要求新的自查报告：由 Task 7 的引擎判定测试与 Task 10 的复用路径断言保护。
4. 过期或伪造的自查报告不能通过（agent 写完报告又改源码，或报告里只写 ok）；由 Task 7 的“报告摘要过期”“agent 报 ok 但平台查出 error”测试保护。
5. 大素材/外部工作区符号链接不能拖慢或破坏摘要；媒体只计路径+大小：由 Task 1 的符号链接与同长度二进制测试保护。

---

### Task 1: 共享源码摘要 `studioSourceDigest`

**Files:**
- Create: `packages/shared/src/studio-check.ts`
- Test: `test/studio-source-digest.test.mjs`

**Interfaces:**
- Produces:
  - `isExcludedFromDigest(relativePath: string): boolean`
  - `studioSourceDigest(cwd: string): Promise<string>`（64 位 hex）
  - 常量 `STUDIO_EXCLUDED_DIRS: string[]`、`STUDIO_TEXT_EXTENSIONS: Set<string>`

- [ ] **Step 1: 写失败测试**

```js
// test/studio-source-digest.test.mjs
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm,symlink,unlink} from 'node:fs/promises';
import os from 'node:os';import path from 'node:path';
import {studioSourceDigest,isExcludedFromDigest} from '../packages/shared/src/studio-check.ts';

test('摘要稳定，只随作品源码变化，排除平台目录',async t=>{
 const cwd=await mkdtemp(path.join(os.tmpdir(),'studio-digest-'));t.after(()=>rm(cwd,{recursive:true,force:true}));
 await writeFile(path.join(cwd,'index.html'),'<h1>A</h1>');
 const a=await studioSourceDigest(cwd);
 assert.match(a,/^[0-9a-f]{64}$/);
 assert.equal(await studioSourceDigest(cwd),a,'同内容摘要稳定');
 await mkdir(path.join(cwd,'skills_producer/context'),{recursive:true});
 await writeFile(path.join(cwd,'skills_producer/context/task.json'),'{"id":"j1"}');
 await mkdir(path.join(cwd,'.runtime'),{recursive:true});await writeFile(path.join(cwd,'.runtime/x.log'),'log');
 await mkdir(path.join(cwd,'previews'),{recursive:true});await writeFile(path.join(cwd,'previews/p.mp4'),'x');
 await mkdir(path.join(cwd,'node_modules/a'),{recursive:true});await writeFile(path.join(cwd,'node_modules/a/index.js'),'x');
 assert.equal(await studioSourceDigest(cwd),a,'平台/排除目录不改变摘要');
 await writeFile(path.join(cwd,'index.html'),'<h1>B</h1>');
 assert.notEqual(await studioSourceDigest(cwd),a,'文本源码改变摘要');
 await mkdir(path.join(cwd,'public/assets'),{recursive:true});
 await writeFile(path.join(cwd,'public/assets/a.mp4'),Buffer.alloc(3,1));
 const withMedia=await studioSourceDigest(cwd);
 await writeFile(path.join(cwd,'public/assets/a.mp4'),Buffer.alloc(3,2));
 assert.equal(await studioSourceDigest(cwd),withMedia,'媒体只计路径与大小，不读内容');
 await writeFile(path.join(cwd,'public/assets/b.mp4'),Buffer.alloc(3,1));
 assert.notEqual(await studioSourceDigest(cwd),withMedia,'新增媒体改变摘要');
});

test('排除规则覆盖设计列出的目录与上下文目录',()=>{
 for(const p of ['skills_producer/context/BRIEF.md','.runtime/x','.studio/x','.studio-tmp/x','.studio-home/x','.studio-cache/x','.studio-render/x','node_modules/a','previews/x.mp4','look/sheet.jpg','.tmp/x'])assert.equal(isExcludedFromDigest(p),true,p);
 for(const p of ['index.html','timeline.json','storyboard.json','public/assets/a.mp4','skills_producer/other.txt'])assert.equal(isExcludedFromDigest(p),false,p);
});

test('符号链接只按相对路径与目标大小计入，不读取目标内容',async t=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'studio-digest-link-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const cwd=path.join(root,'ws'),outside=path.join(root,'outside.bin');await mkdir(path.join(cwd,'public/assets'),{recursive:true});
 await writeFile(outside,Buffer.alloc(5,1));await writeFile(path.join(cwd,'index.html'),'x');
 await symlink(outside,path.join(cwd,'public/assets/link.bin'));
 const a=await studioSourceDigest(cwd);
 await writeFile(outside,Buffer.alloc(5,9));
 assert.equal(await studioSourceDigest(cwd),a,'同大小目标内容变化不影响摘要');
 await unlink(path.join(cwd,'public/assets/link.bin'));
 assert.notEqual(await studioSourceDigest(cwd),a,'移除链接改变摘要');
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `node --test test/studio-source-digest.test.mjs`
Expected: FAIL（无法解析模块 `packages/shared/src/studio-check.ts`）

- [ ] **Step 3: 实现 `packages/shared/src/studio-check.ts` 摘要部分**

只用 Node 内建模块，可被 `node` 直接 import（类型擦除友好，不用 enum/namespace）。导出 `STUDIO_EXCLUDED_DIRS`、`STUDIO_TEXT_EXTENSIONS`、`isExcludedFromDigest`、`studioSourceDigest`。规则按设计：递归走目录，排除 `.runtime`、`.studio`、`.studio-tmp`、`.studio-home`、`.studio-cache`、`.studio-render`、`node_modules`、`previews`、`look`、`.tmp` 与 `skills_producer/context/` 前缀；文本扩展名（`.html .css .js .mjs .cjs .ts .tsx .json .md .svg`）计入相对路径与内容 SHA-256；其他普通文件与符号链接只计相对路径与 `stat().size`；按 POSIX 相对路径排序后逐条更新外层 SHA-256（分隔符固定为 `\n`，每条含类型标记与值）。

- [ ] **Step 4: 跑测试确认通过**

Run: `node --test test/studio-source-digest.test.mjs`
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add packages/shared/src/studio-check.ts test/studio-source-digest.test.mjs
git commit -m "feat: add shared studio source digest for recipe checks"
```

---

### Task 2: `runStudioCheck` 规则与 `studio` CLI

**Files:**
- Modify: `packages/shared/src/studio-check.ts`
- Test: `test/studio-check.test.mjs`

**Interfaces:**
- Produces:
  - `type StudioCheckInput = { stage: string; aspect: string; scriptFirst?: boolean; motionCardIds: string[]; assetPaths: string[] }`
  - `type StudioCheckItem = { rule: string; severity: 'error'|'warning'|'info'; sceneId?: string; message: string; fix?: string }`
  - `type StudioCheckReport = { ok: boolean; sourceDigest: string; checkedAt: string; items: StudioCheckItem[] }`
  - `runStudioCheck({ cwd, input }: { cwd: string; input: StudioCheckInput }): Promise<StudioCheckReport>`
  - `main(argv: string[], cwd: string): Promise<number>`（`check` / `progress <节点> [说明...]`；返回退出码）
  - 相对路径常量：`CHECK_INPUT_REL = 'skills_producer/context/check-input.json'`、`CHECK_REPORT_REL = 'skills_producer/context/check-report.json'`、`PROGRESS_REL = 'skills_producer/context/progress.json'`、`TASK_REL = 'skills_producer/context/task.json'`、`STUDIO_TOOL_REL = 'skills_producer/context/studio.mjs'`
- 直接执行本文件时（`process.argv[1]` 指向自身）运行 `main(process.argv.slice(2), process.cwd())` 并设置 `process.exitCode`。

- [ ] **Step 1: 写失败测试**

```js
// test/studio-check.test.mjs
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm} from 'node:fs/promises';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import os from 'node:os';import path from 'node:path';
import {runStudioCheck,main,studioSourceDigest} from '../packages/shared/src/studio-check.ts';
const execFileAsync=promisify(execFile);
const input=(over={})=>({stage:'production',aspect:'16:9',motionCardIds:['kinetic-title'],assetPaths:[],...over});
const storyboard=()=>({schemaVersion:1,fps:30,width:1920,height:1080,scenes:[{id:'s1',durationFrames:30,narration:'',design:'标题',assets:[]}]});
async function ws(t){const cwd=await mkdtemp(path.join(os.tmpdir(),'studio-check-'));t.after(()=>rm(cwd,{recursive:true,force:true}));await mkdir(path.join(cwd,'skills_producer/context'),{recursive:true});return cwd}

test('干净工程：ok、摘要一致、无 error',async t=>{
 const cwd=await ws(t);await writeFile(path.join(cwd,'storyboard.json'),JSON.stringify(storyboard()));
 const r=await runStudioCheck({cwd,input:input()});
 assert.equal(r.ok,true);assert.equal(r.sourceDigest,await studioSourceDigest(cwd));
 assert.equal(r.items.filter(i=>i.severity==='error').length,0);
});

test('索引路径缺失是 error，plan 阶段不要求作品入口',async t=>{
 const cwd=await ws(t);await writeFile(path.join(cwd,'storyboard.json'),JSON.stringify(storyboard()));
 await writeFile(path.join(cwd,'studio-artifacts.json'),JSON.stringify({engine:'nmt',storyboard:'storyboard.json',nmt:{entry:'missing.html',scenes:{}}}));
 let r=await runStudioCheck({cwd,input:input()});
 assert.equal(r.ok,false);assert.ok(r.items.some(i=>i.rule==='index-path'&&i.severity==='error'));
 const empty=await ws(t);
 assert.equal((await runStudioCheck({cwd:empty,input:input()})).ok,false,'production 缺入口是 error');
 assert.equal((await runStudioCheck({cwd:empty,input:input({stage:'plan'})})).ok,true);
});

test('非法 timeline、未知动效组件是 error；缺素材与字幕越界是 warning',async t=>{
 const cwd=await ws(t);await writeFile(path.join(cwd,'storyboard.json'),JSON.stringify(storyboard()));
 await writeFile(path.join(cwd,'timeline.json'),JSON.stringify({schemaVersion:1}));
 assert.equal((await runStudioCheck({cwd,input:input()})).items.some(i=>i.rule==='timeline-json'&&i.severity==='error'),true);
 await writeFile(path.join(cwd,'timeline.json'),JSON.stringify({schemaVersion:1,fps:30,width:1920,height:1080,scenes:[{id:'s1',durationFrames:30,layers:[{kind:'motion',component:'nope'},{kind:'image',src:'assets/missing.png'}]}],subtitles:{cues:[{startFrame:0,endFrame:99,text:'越界'}]}}));
 const r=await runStudioCheck({cwd,input:input()});
 assert.ok(r.items.some(i=>i.rule==='unknown-motion'&&i.severity==='error'));
 assert.ok(r.items.some(i=>i.rule==='missing-asset'&&i.severity==='warning'));
 assert.ok(r.items.some(i=>i.rule==='subtitle-cue'&&i.severity==='warning'));
});

test('未知动效卡（storyboard.motionRefs）是 warning',async t=>{
 const cwd=await ws(t);const sb=storyboard();sb.scenes[0].motionRefs=['unknown-card'];
 await writeFile(path.join(cwd,'storyboard.json'),JSON.stringify(sb));
 const r=await runStudioCheck({cwd,input:input()});
 assert.ok(r.items.some(i=>i.rule==='unknown-motion-card'&&i.severity==='warning'));assert.equal(r.ok,true);
});

test('CLI check 写报告并按 error 返回退出码；progress 写 jobId',async t=>{
 const cwd=await ws(t);await writeFile(path.join(cwd,'storyboard.json'),JSON.stringify(storyboard()));
 await writeFile(path.join(cwd,'skills_producer/context/check-input.json'),JSON.stringify(input()));
 const mod=path.resolve('packages/shared/src/studio-check.ts');
 await execFileAsync(process.execPath,[mod,'check'],{cwd});
 const report=JSON.parse(await readFile(path.join(cwd,'skills_producer/context/check-report.json'),'utf8'));
 assert.equal(report.ok,true);assert.ok(report.checkedAt);
 await writeFile(path.join(cwd,'skills_producer/context/task.json'),JSON.stringify({id:'job-1'}));
 await main(['progress','read-input','正在看素材'],cwd);
 const p=JSON.parse(await readFile(path.join(cwd,'skills_producer/context/progress.json'),'utf8'));
 assert.deepEqual({jobId:p.jobId,step:p.step,detail:p.detail},{jobId:'job-1',step:'read-input',detail:'正在看素材'});
 await writeFile(path.join(cwd,'studio-artifacts.json'),JSON.stringify({engine:'nmt',nmt:{entry:'gone.html'}}));
 await assert.rejects(execFileAsync(process.execPath,[mod,'check'],{cwd}),e=>e.code===1);
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `node --test test/studio-check.test.mjs`
Expected: FAIL（`runStudioCheck`/`main` 未导出）

- [ ] **Step 3: 实现检查与 CLI**

在同一文件导出上述类型与函数。规则实现要求：
- 复用现有校验器：`validateTimeline`（`packages/timeline-engine/src/validate.ts`）、`validateArtifact`（`packages/shared/src/contracts.ts`）、`motionComponents`（`packages/timeline-engine/src/render-plan.ts`）、`normalizePublicSrc`（`packages/timeline-engine/src/compile.ts`）。用相对 `.ts` 路径 import。
- **index**：`studio-artifacts.json` 存在则解析（坏 JSON → error `index-json`）；遍历已知路径字段：`storyboard`、`preview`、`comp`、`audio`、`nmt.entry`、`nmt.dependencies[]`、`nmt.scenes[*].entry`、`nmt.scenes[*].dependencies[]`、`nmt.audioTracks[*].file`、`remotion.entry`、`remotion.componentModule`、`remotion.root`；绝对路径、含 `..`、反斜杠或文件/目录不存在 → error `index-path`（带 `sceneId` 当来自 `nmt.scenes`）。
- **timeline**：`timeline.json` 存在则解析为 JSON（坏 JSON → error `timeline-json`）并 `validateTimeline`（抛错 → error `timeline-json`）；**无论结构校验是否通过**都在原始对象上继续扫描：图层 `kind==='motion'` 的 `component` 不在 `motionComponents` → error `unknown-motion`；字幕 `timeline.subtitles?.cues` 越界（相对镜头总帧数）/零长/非整数 → warning `subtitle-cue`。
- **storyboard**：`storyboard.json` 存在则解析并 `validateArtifact`（缺少 scenes 或空数组 → error `storyboard-empty`）；`scenes[].motionRefs` 的 id（字符串或 `{id}`）不在 `input.motionCardIds` → warning `unknown-motion-card`。
- **素材**：storyboard `scenes[].assets[]` 与 timeline 图层 `kind` 为 `image`/`video` 的 `src`、`background.src`，经 `normalizePublicSrc` 后检查 `cwd/public/<src>` 是否存在 → 缺失 warning `missing-asset`；`input.assetPaths` 指向的 `cwd/public/assets/<path>` 缺失同样 warning（只检查实际被引用的，不强制使用全部素材）。
- **入口**：仅 `input.stage==='production'` 时，若 `studio-artifacts.json`、`storyboard.json`、`timeline.json`、`artifact.json` 都不存在 → error `artifact-entry`。
- `ok = items.every(i => i.severity !== 'error')`；`sourceDigest = await studioSourceDigest(cwd)`。
- `main(['check'], cwd)`：读 `CHECK_INPUT_REL`（缺失 → 打印并返回 2），调用 `runStudioCheck`，写 `CHECK_REPORT_REL`，打印每项 `[severity] rule: message`，0 error 返回 0 否则 1。`main(['progress', step, ...detail], cwd)`：从 `TASK_REL` 读 `id`（缺失则 `jobId: null`），写 `PROGRESS_REL` 为 `{jobId, step, detail: detail.join(' '), at: new Date().toISOString()}`，返回 0。其他参数打印用法返回 2。
- 文件末尾加直接执行入口：`if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) process.exitCode = await main(process.argv.slice(2), process.cwd());`

- [ ] **Step 4: 跑测试确认通过**

Run: `node --test test/studio-check.test.mjs && node --test test/studio-source-digest.test.mjs`
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add packages/shared/src/studio-check.ts test/studio-check.test.mjs
git commit -m "feat: add studio check rules and CLI"
```

---

### Task 3: `recipe.ts` —— 适用判定、节点状态、BRIEF 生成

**Files:**
- Create: `apps/server/src/workflow/recipe.ts`
- Test: `test/recipe-brief.test.mjs`

**Interfaces:**
- Produces:
  - `RECIPE_ID = 'builtin-nodes'`
  - `type RecipeNodeId = 'read-style'|'read-input'|'plan'|'keyframes'|'code'|'self-check'|'render'|'review'|'deliver'`
  - `type RecipeNodeState = 'waiting'|'running'|'done'|'skipped'|'failed'`
  - `type RecipeNode = { id: RecipeNodeId; label: string; strength: 'soft'|'hard'|'platform'; state: RecipeNodeState; startedAt?: string; endedAt?: string; detail?: string; evidence?: string }`
  - `type JobRecipe = { id: typeof RECIPE_ID; steps: RecipeNode[] }`
  - `recipeApplies(project: any): boolean`
  - `recipeMarkerFor(input: { presetId: string; hasCreationConfig: boolean; skillIds: string[] }): string | null`
  - `recipeStepsForStage(stage: string): RecipeNode[]`
  - `initRecipeJob(job: any, stage: string): void`
  - `advanceRecipeStep(job: any, id: RecipeNodeId, state: RecipeNodeState, at: string, detail?: string, evidence?: string): void`
  - `finishRecipeJob(job: any, at: string): void`
  - `failRecipeJob(job: any, error: string, at: string): void`
  - `planOutputFresh({ cwd, baseline, explicitApproval, scriptFirst }: { cwd: string; baseline?: string; explicitApproval: boolean; scriptFirst: boolean }): Promise<{ ok: boolean; file?: string; reason?: string }>`
  - `planBaselineDigest(cwd: string): Promise<string>`（job 开始时对既有方案/脚本文件求摘要，供 `planOutputFresh` 比较）
  - `buildRecipeBrief(project: any, prepared: any): string`
  - `buildStudioCheckInput(project: any, prepared: any, stage: string): StudioCheckInput`（从 `packages/shared/src/studio-check.ts` 导入类型；`motionCardIds` 取 `prepared?.motionLibrary?.cards?.map(c=>c.id)`，`assetPaths` 取 `(project.assets||[]).map(a=>a.relativePath)`，`scriptFirst: isScriptFirstProject(project)`）

- [ ] **Step 1: 写失败测试**

```js
// test/recipe-brief.test.mjs
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import os from 'node:os';import path from 'node:path';
import {RECIPE_ID,recipeApplies,recipeMarkerFor,recipeStepsForStage,initRecipeJob,advanceRecipeStep,finishRecipeJob,failRecipeJob,planOutputFresh,planBaselineDigest,buildRecipeBrief} from '../apps/server/src/workflow/recipe.ts';
const ids=job=>job.recipe.steps.map(s=>`${s.id}:${s.state}`);

test('适用判定与冻结标记',()=>{
 assert.equal(recipeApplies({preset:'custom',recipe:RECIPE_ID,config:{creation:{skillIds:[]}}}),true);
 assert.equal(recipeApplies({preset:'chaipian-remake',recipe:RECIPE_ID}),true);
 assert.equal(recipeApplies({preset:'custom',config:{creation:{skillIds:[]}}}),false,'未冻结的项目不生效');
 assert.equal(recipeApplies({preset:'custom',recipe:RECIPE_ID,config:{creation:{skillIds:['video-talkcraft']}}}),false);
 assert.equal(recipeApplies({preset:'chaipian-remake',recipe:RECIPE_ID,config:{creation:{skillIds:['video-talkcraft']}}}),false);
 assert.equal(recipeApplies({preset:'talkcraft-complete',recipe:RECIPE_ID}),false);
 assert.equal(recipeMarkerFor({presetId:'custom',hasCreationConfig:true,skillIds:[]}),RECIPE_ID);
 assert.equal(recipeMarkerFor({presetId:'custom',hasCreationConfig:true,skillIds:['video-talkcraft']}),null);
 assert.equal(recipeMarkerFor({presetId:'custom',hasCreationConfig:false,skillIds:[]}),null);
 assert.equal(recipeMarkerFor({presetId:'chaipian-remake',hasCreationConfig:false,skillIds:[]}),RECIPE_ID);
 assert.equal(recipeMarkerFor({presetId:'chaipian-remake',hasCreationConfig:false,skillIds:['onetake']}),null);
});

test('各阶段节点集',()=>{
 assert.deepEqual(recipeStepsForStage('plan').map(s=>s.id),['read-style','read-input','plan']);
 assert.deepEqual(recipeStepsForStage('keyframes').map(s=>s.id),['read-input','keyframes']);
 assert.deepEqual(recipeStepsForStage('production').map(s=>s.id),['read-style','read-input','code','self-check','render','review','deliver']);
 assert.deepEqual(recipeStepsForStage('review-repair').map(s=>s.id),['code','self-check','render','review','deliver']);
 assert.deepEqual(recipeStepsForStage('conversation').map(s=>s.id),[]);
 assert.equal(recipeStepsForStage('production').find(s=>s.id==='read-style').strength,'soft');
 assert.equal(recipeStepsForStage('production').find(s=>s.id==='self-check').strength,'hard');
});

test('节点只向前推进，不倒退，不编造完成时间',()=>{
 const job={};initRecipeJob(job,'plan');
 advanceRecipeStep(job,'read-input','done','t1','看过素材');
 assert.deepEqual(ids(job),['read-style:skipped','read-input:done','plan:waiting']);
 advanceRecipeStep(job,'plan','running','t2','写方案');
 advanceRecipeStep(job,'plan','done','t3','完成','creative-plan.json');
 assert.equal(job.recipe.steps[0].endedAt,undefined,'skipped 不写完成时间');
 advanceRecipeStep(job,'read-input','running','t4','回头补看');
 assert.deepEqual(ids(job),['read-style:skipped','read-input:done','plan:done'],'已完成不回退');
 assert.equal(job.recipe.steps[1].detail,'回头补看');
 finishRecipeJob(job,'t5');
 assert.equal(job.recipe.steps[1].state,'done');
 initRecipeJob(job,'production');advanceRecipeStep(job,'code','running','t6','写工程');
 failRecipeJob(job,'模型超时','t7');
 assert.equal(job.recipe.steps.find(s=>s.id==='code').state,'failed');
 assert.equal(job.recipe.steps.find(s=>s.id==='deliver').state,'skipped');
});

test('方案新鲜度：本 job 改写或显式批准才算产出',async t=>{
 const cwd=await mkdtemp(path.join(os.tmpdir(),'recipe-plan-'));t.after(()=>rm(cwd,{recursive:true,force:true}));
 assert.deepEqual(await planOutputFresh({cwd,baseline:undefined,explicitApproval:false,scriptFirst:false}),{ok:false,reason:'missing'});
 const plan={schemaVersion:2,understanding:{summary:'x'},style:{direction:''},assets:{existing:[],needs:[]},scenes:[],skillSources:[]};
 await writeFile(path.join(cwd,'creative-plan.json'),JSON.stringify(plan));
 let r=await planOutputFresh({cwd,baseline:undefined,explicitApproval:false,scriptFirst:false});
 assert.equal(r.ok,true);assert.equal(r.file,'creative-plan.json');
 const baseline=await planBaselineDigest(cwd);
 assert.equal((await planOutputFresh({cwd,baseline,explicitApproval:false,scriptFirst:false})).ok,false,'未改写且无显式批准不算');
 assert.equal((await planOutputFresh({cwd,baseline,explicitApproval:true,scriptFirst:false})).ok,true,'显式批准可复用既有文件');
 await writeFile(path.join(cwd,'creative-plan.json'),JSON.stringify({...plan,understanding:{summary:'y'}}));
 assert.equal((await planOutputFresh({cwd,baseline,explicitApproval:false,scriptFirst:false})).ok,true,'文件改写过算产出');
 assert.equal((await planOutputFresh({cwd,baseline,explicitApproval:false,scriptFirst:true})).ok,false,'scriptFirst 只认 creative-script.json');
 await writeFile(path.join(cwd,'creative-script.json'),JSON.stringify({source:'用户要求',format:'script',paragraphs:[]}));
 assert.equal((await planOutputFresh({cwd,baseline,explicitApproval:false,scriptFirst:true})).ok,true);
 await writeFile(path.join(cwd,'creative-script.json'),'{"bad":1}');
 assert.equal((await planOutputFresh({cwd,baseline,explicitApproval:false,scriptFirst:true})).ok,false,'未通过脚本校验不算');
});

test('BRIEF 列出任务、画幅、风格、素材、口播事实与工具',()=>{
 const text=buildRecipeBrief({title:'产品发布',brief:'做一个 30 秒开场，讲三件事',aspect:'9:16',preset:'chaipian-remake',assets:[{relativePath:'video-001/a.mp4'}],assetManifest:{assets:[{relativePath:'video-001/a.mp4',kind:'video',duration:3.2,width:1920,height:1080,fps:30,hasAudio:true}]},template:{style:{name:'Paper',nameCn:'纸质'}},script:{paragraphs:[{narration:'原话',startSeconds:0.5,endSeconds:2}]}},{skillManifest:[],motionLibrary:{cards:[{id:'kinetic-title'}]},styleContext:{dir:'skills_producer/context/style'}});
 for(const piece of ['产品发布','做一个 30 秒开场','9:16','1080×1920','video-001/a.mp4','3.2','1920×1080','纸质','skills_producer/context/style','不复制','已有口播','原话','studio.mjs','check-report.json','creative-plan.json','kinetic-title'])assert.match(text,new RegExp(piece.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')),`缺少：${piece}`);
 assert.match(text,/按内容定|时长/);
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `node --test test/recipe-brief.test.mjs`
Expected: FAIL（模块不存在）

- [ ] **Step 3: 实现 `apps/server/src/workflow/recipe.ts`**

按 Interfaces 导出。实现要点：
- `recipeMarkerFor` 与 `recipeApplies` 按 Global Constraints 的判定；`recipeApplies` 对非对象、非冻结、有 Skill 一律 `false`。
- `recipeStepsForStage` 返回中文 label（读风格/看素材/定方案/确认关键帧/写作品/自查/渲染/检查成片/交付）；未知阶段（如 `draft-update`/`plan-update`）映射到 `plan` 节点集，`review-repair`/`editor-apply`/`audio-review` 映射到 `['code','self-check','render','review','deliver']` 为默认，但 `recipeStepsForStage` 本身只按上面测试表返回，调用方传入已归一的键。
- `advanceRecipeStep` 单调规则：目标节点已 `done` 时保持 `done`，只更新 `detail`/`evidence`；推进到某节点（running/done/skipped/failed）时，其前面仍 `waiting` 且 `strength==='soft'` 的节点标 `skipped`（detail `未单独执行`，不写 `endedAt`）；`running` 写 `startedAt`（已有则保留），`done/skipped/failed` 写 `endedAt`。
- `finishRecipeJob` 只把仍 `waiting` 的节点标 `skipped`（detail `未执行`）；`failRecipeJob` 把 `running` 标 `failed`（detail=error）、`waiting` 标 `skipped`（detail `任务失败未执行`）。
- `planOutputFresh`：非 scriptFirst 时依次检查 `creative-plan.json`、`plan.json`、`skills_producer/context/creative-plan.json`，JSON 解析后 `validateCreativePlan`（来自 `packages/shared/src/contracts.ts`），失败记录 `reason:'invalid'`；scriptFirst 只检查 `creative-script.json` 并 `validateScript`。基线判定：用 `hash(文件内容文本)` 与 `baseline` 比较，不同则 ok（返回该文件相对路径）；未变时仅当 `explicitApproval===true` 才 ok（`reason:'explicit-approval'`）；无有效文件 → `{ok:false,reason:'missing'}`。
- `planBaselineDigest(cwd)`：对 `creative-plan.json`、`plan.json`、`skills_producer/context/creative-plan.json`、`creative-script.json` 中存在的文件按顺序拼 `name + '\0' + sha256(内容)` 再整体 sha256；都不存在时返回 `''`（空字符串表示 job 开始时没有方案文件）。
- `planOutputFresh` 需要 `scriptFirst` 从 `isScriptFirstProject(project)` 判定，但函数签名只收 `scriptFirst`，不 import project。
- `buildStudioCheckInput`：`stage` 抓 `input.stage`；`motionCardIds` 取 `prepared?.motionLibrary?.cards?.map(c=>String(c.id))||[]`；`assetPaths` 取 `(project.assets||[]).map((a:any)=>String(a.relativePath))`；`aspect: project.aspect||'16:9'`；`scriptFirst: isScriptFirstProject(project)`（从 `packages/shared/src/review.ts` 导入）。
- `buildRecipeBrief(project, prepared)` 返回 Markdown，包含设计列出的 10 项：标题/模式/创作要求；画幅与像素尺寸（16:9→1920×1080、9:16→1080×1920、1:1→1080×1080）、帧率 30、时长（默认“按内容定（由方案记录并说明）”）；风格（有 `project.template?.style` 时写名称、分类与 `skills_producer/context/style/` 位置，并写“不复制原 STYLE.md”；否则写“未指定风格（不用风格）”）；素材清单（从 `project.assetManifest?.assets` 取 `relativePath`、kind、duration、width×height、fps、`hasAudio`/音轨、来源与授权（有则写），没有清单时列 `project.assets[].relativePath`）；已有口播/字幕（`project.script?.paragraphs` 中带 `narration` 的段 → 写“已有口播/字幕，真实时间保持原文，不得把拟写口播称为逐字稿”，并附前几条原文与起止秒）；参考材料结论（`project.referenceBreakdown`/`referenceSource` 有则写“只借鉴做法与节奏，不进入成片”）；外部 Skill 入口（`prepared.skillManifest` 有 `root` 时列 `SKILL.md` 路径）；平台工具（`skills_producer/context/studio.mjs check`、`studio.mjs progress <节点> [说明]`、`check-input.json`、`check-report.json`、`check-input.json` 不进入源码摘要）；节点与产出要求（按 `project.recipe` 写通用要求：方案写 `creative-plan.json` 或 `creative-script.json`；作品登记真实入口 `studio-artifacts.json`；完成后跑 `studio check` 并生成 `check-report.json`；不代替平台渲染，审批由用户完成）；可用动效卡 ID（`prepared.motionLibrary.cards` 列 id，`kinetic-title` 等）与“平台写 agent 总结，不新增 REPORT.md”。

- [ ] **Step 4: 跑测试确认通过**

Run: `node --test test/recipe-brief.test.mjs`
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add apps/server/src/workflow/recipe.ts test/recipe-brief.test.mjs
git commit -m "feat: add builtin recipe definitions, node state and brief builder"
```

---

### Task 4: 冻结项目标记 + 上下文接线（BRIEF / check-input / studio 工具 / 提示词）

**Files:**
- Modify: `apps/server/src/workflow/project-ops.ts`（`create` 内、`skillIds` 计算之后写 `project.recipe`）
- Modify: `apps/server/src/workflow/creative-context.ts`
- Test: `test/recipe-context.test.mjs`

**Interfaces:**
- Consumes: Task 2 常量、Task 3 `recipeApplies/recipeMarkerFor/buildRecipeBrief/buildStudioCheckInput`
- Produces: `prepareCreativeContext` 返回对象增加 `recipe?: { briefFile: string; checkInput: string; studioCli: string }`；`task.json` 增加 `briefFile`、`tools`；recipe 项目上下文目录新增 `BRIEF.md`、`check-input.json`、`studio.mjs`。

- [ ] **Step 1: 写失败测试**

```js
// test/recipe-context.test.mjs
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm,access} from 'node:fs/promises';
import os from 'node:os';import path from 'node:path';
import {Store} from '../apps/server/src/database/store.ts';
import {Workflow} from '../apps/server/src/workflow/machine.ts';
import {IndexedArtifactAdapter} from '../apps/server/src/artifacts/collector.ts';
const plan={schemaVersion:2,understanding:{summary:'开场'},style:{direction:'亮'},assets:{existing:[],needs:[]},scenes:[{id:'s1',purpose:'开场',narration:'你好',visual:'标题',durationSeconds:1}],skillSources:[]};
async function setup(t,createInput){
 const root=await mkdtemp(path.join(os.tmpdir(),'recipe-ctx-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const store=new Store(root);t.after(()=>store.db.close());
 const seen=[];
 const agent={id:'replacement',check:async()=>{},execute:async(task,{cwd,prompt})=>{
  seen.push({task:JSON.parse(JSON.stringify(task)),prompt,cwd});
  if(task.stage==='plan')await writeFile(path.join(cwd,'creative-plan.json'),JSON.stringify(plan));
  return {workDir:cwd,summary:'完毕'};
 }};
 const renderer={check:async()=>{},render:async()=>{}};
 const w=new Workflow({store,root,uploadsRoot:path.join(root,'uploads'),agents:{replacement:agent},artifacts:{indexed:new IndexedArtifactAdapter()},renderer});
 const p=w.create(createInput);
 return {w,store,p,seen};
}
test('recipe 项目冻结标记、写 BRIEF/check-input/studio.mjs、提示词先读 BRIEF',async t=>{
 const {w,store,p,seen}=await setup(t,{title:'演示',brief:'做一个开场',aspect:'9:16',preset:'custom',config:{creation:{agent:'replacement',artifact:'indexed'}}});
 assert.equal(store.get(p.id).recipe,'builtin-nodes');
 w.start(p.id);await w.tick();await w.tick();
 const x=store.get(p.id);assert.equal(x.status,'PLAN_REVIEW',x.error);
 const cwd=w.projectDirFor(x);
 const ctxDir=path.join(cwd,'skills_producer','context');
 const brief=await readFile(path.join(ctxDir,'BRIEF.md'),'utf8');
 assert.match(brief,/演示/);assert.match(brief,/做一个开场/);assert.match(brief,/9:16/);
 const input=JSON.parse(await readFile(path.join(ctxDir,'check-input.json'),'utf8'));
 assert.equal(input.stage,'plan');assert.equal(input.aspect,'9:16');assert.ok(Array.isArray(input.motionCardIds));
 const cli=await readFile(path.join(ctxDir,'studio.mjs'),'utf8');
 assert.match(cli,/studio-check\.ts/);
 assert.equal(seen[0].task.briefFile,'skills_producer/context/BRIEF.md');
 assert.equal(seen[0].task.tools.studio,'skills_producer/context/studio.mjs');
 assert.match(seen[0].prompt,/BRIEF\.md/);assert.match(seen[0].prompt,/studio\.mjs/);
 await access(path.join(ctxDir,'studio.mjs'));
});

test('非 recipe 项目不写 BRIEF，提示词不含 BRIEF',async t=>{
 const {w,store,p,seen}=await setup(t,{title:'旧项目',brief:'做一个开场',config:{plan:{agent:'replacement',artifact:'indexed'},production:{agent:'replacement',artifact:'indexed'}}});
 assert.equal(store.get(p.id).recipe,undefined);
 w.start(p.id);await w.tick();await w.tick();
 const ctxDir=path.join(w.projectDirFor(store.get(p.id)),'skills_producer','context');
 await assert.rejects(access(path.join(ctxDir,'BRIEF.md')));
 assert.doesNotMatch(seen[0].prompt,/BRIEF\.md/);
 assert.equal(seen[0].task.briefFile,undefined);
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `node --test test/recipe-context.test.mjs`
Expected: FAIL（无 `recipe` 字段、无 BRIEF 等）

- [ ] **Step 3: 实现**

- `project-ops.ts:create`：在 `skillIds` 计算后 `const recipeMarker=recipeMarkerFor({presetId,hasCreationConfig:Boolean(input.config?.creation),skillIds});`，在创建的对象里 `...(recipeMarker?{recipe:recipeMarker}:{})`。
- `creative-context.ts`：
  - 导入 `recipeApplies,buildRecipeBrief,buildStudioCheckInput`、Studio 常量与 `pathToFileURL`。
  - `prepareCreativeContext` 末尾：若 `recipeApplies(project)`：
    - `writeChanged(contextPath(cwd,'BRIEF.md'), buildRecipeBrief(project, prepared))`
    - `writeChanged(contextPath(cwd,'check-input.json'), JSON.stringify(buildStudioCheckInput(project, prepared, job.stage), null, 2))`
    - 生成 `studio.mjs` 启动器（内嵌 `pathToFileURL(path.resolve(platformDir,'packages/shared/src/studio-check.ts')).href`）：
      ```js
      #!/usr/bin/env node
      import {main} from "<absolute file URL>";
      process.exitCode = await main(process.argv.slice(2), process.cwd());
      ```
    - 返回对象加 `recipe:{briefFile:'skills_producer/context/BRIEF.md',checkInput:'skills_producer/context/check-input.json',studioCli:'skills_producer/context/studio.mjs'}`。
  - `writeTaskContext`：recipe 时 `task.briefFile`、`task.tools={studio:'skills_producer/context/studio.mjs',checkInput:'skills_producer/context/check-input.json',checkReport:'skills_producer/context/check-report.json'}`；`contextResources` 追加 `BRIEF.md`、`check-input.json`、`studio.mjs`（存在时）。
  - `buildCreativePrompt`：仅 `recipeApplies(project)` 时改变/追加：
    - 非 resume 的 intro 改为：`先读任务单 skills_producer/context/BRIEF.md：它列出任务、素材、风格、工具与节点产出要求。`（有 Skill 入口时保留 Skill 入口句）。
    - plan/plan-update/draft-update 阶段追加：`本轮要交出可审核方案：写入通过校验的 creative-plan.json（脚本先行的项目写 creative-script.json 并符合脚本校验）；只回复摘要不算方案。`
    - production/keyframes/review-repair/editor-apply/audio-review/conversation（改作品）追加：`作品要有可识别的真实入口（如 studio-artifacts.json 指向的真实文件）。完成后运行 node skills_producer/context/studio.mjs check，修到 0 error 并保留 check-report.json；不要代替平台渲染、导出或调整审批。需要报告进度时用 node skills_producer/context/studio.mjs progress <节点> [说明]。`
  - 非 recipe 项目的提示词文本逐字不变。

- [ ] **Step 4: 跑测试**

Run: `node --test test/recipe-context.test.mjs && node --test test/plan-clarify.test.mjs test/material-production.test.mjs`
Expected: 前两项 PASS；`material-production` 此时可能通过（尚无硬闸门）——若失败记录原因，不在本任务修。

- [ ] **Step 5: 提交**

```bash
git add apps/server/src/workflow/project-ops.ts apps/server/src/workflow/creative-context.ts test/recipe-context.test.mjs
git commit -m "feat: freeze recipe marker and inject BRIEF, check input and studio tool"
```

---

### Task 5: 任务节点生命周期（初始化、进度轮询、平台节点、失败标记）

**Files:**
- Create: `apps/server/src/workflow/recipe-runtime.ts`
- Modify: `apps/server/src/workflow/creative-stage.ts`
- Modify: `apps/server/src/workflow/job-runner.ts`
- Test: `test/recipe-progress.test.mjs`

**Interfaces:**
- Produces（`recipe-runtime.ts`）:
  - `initRecipeRun({ctx, project, job, stage, cwd}): Promise<void>`（recipe 项目：`initRecipeJob(job, normalizedStage)`；写 `job.recipeBaseline = { plan: await planBaselineDigest(cwd) }`；清空/覆盖 `skills_producer/context/progress.json` 为 `{jobId: job.id, step: null, at}`）
  - `syncRecipeProgress(job: any, cwd: string): Promise<void>`（读 `skills_producer/context/progress.json`，仅当 `jobId === job.id` 且 `step` 是当前 steps 里的 id 时调用 `advanceRecipeStep(job, step, 'running', now, detail)`；不碰硬节点完成）
  - `startRecipeProgress(ctx: any, job: any, cwd: string): () => void`（定时 400ms 调 `syncRecipeProgress` 并 `ctx.store.job(job)`；返回 stop）
  - `markRecipeNode(ctx: any, job: any, id: RecipeNodeId, state: RecipeNodeState, detail?: string, evidence?: string): void`
  - `runRecipeTask(ctx, job, cwd, fn)`：包装 agent 调用，开始轮询、结束 `syncRecipeProgress` 一次并停表（供 `creative-stage.ts` 的 `executeCreativeAgent` 调用点使用；只包装 recipe 项目调用方）
- Consumes: Task 3 `recipeApplies/recipeStepsForStage/initRecipeJob/advanceRecipeStep/finishRecipeJob/failRecipeJob`

- [ ] **Step 1: 写失败测试**

```js
// test/recipe-progress.test.mjs
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm,mkdir} from 'node:fs/promises';
import os from 'node:os';import path from 'node:path';
import {Store} from '../apps/server/src/database/store.ts';
import {Workflow} from '../apps/server/src/workflow/machine.ts';
import {IndexedArtifactAdapter} from '../apps/server/src/artifacts/collector.ts';
const plan={schemaVersion:2,understanding:{summary:'开场'},style:{direction:'亮'},assets:{existing:[],needs:[]},scenes:[{id:'s1',purpose:'开场',narration:'你好',visual:'标题',durationSeconds:1}],skillSources:[]};
async function setup(t,execute){
 const root=await mkdtemp(path.join(os.tmpdir(),'recipe-prog-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const store=new Store(root);t.after(()=>store.db.close());
 const agent={id:'replacement',check:async()=>{},execute};
 const renderer={check:async()=>{},render:async()=>{}};
 const w=new Workflow({store,root,uploadsRoot:path.join(root,'uploads'),agents:{replacement:agent},artifacts:{indexed:new IndexedArtifactAdapter()},renderer});
 const p=w.create({title:'演示',brief:'开场',preset:'custom',config:{creation:{agent:'replacement',artifact:'indexed'}}});
 return {w,store,p};
}
const ctxWrite=async(cwd,obj)=>{await mkdir(path.join(cwd,'skills_producer/context'),{recursive:true});await writeFile(path.join(cwd,'skills_producer/context/progress.json'),JSON.stringify(obj))};

test('plan job：软步骤来自 progress.json，缺证据标 skipped，plan 完成',async t=>{
 const {w,store,p}=await setup(t,async(task,{cwd})=>{
  await ctxWrite(cwd,{jobId:task.id,step:'read-input',detail:'看素材',at:new Date().toISOString()});
  await new Promise(r=>setTimeout(r,500));
  await writeFile(path.join(cwd,'creative-plan.json'),JSON.stringify(plan));
  return {workDir:cwd,summary:'完成'};
 });
 w.start(p.id);await w.tick();await w.tick();
 const x=store.get(p.id);assert.equal(x.status,'PLAN_REVIEW',x.error);
 const job=store.jobs(p.id).find(j=>j.stage==='plan');
 assert.deepEqual(job.recipe.steps.map(s=>`${s.id}:${s.state}`),['read-style:skipped','read-input:done','plan:done']);
});

test('旧 progress.json（jobId 不匹配）被忽略',async t=>{
 const {w,store,p}=await setup(t,async(task,{cwd})=>{
  await ctxWrite(cwd,{jobId:'old-job',step:'code',detail:'旧',at:new Date().toISOString()});
  await writeFile(path.join(cwd,'creative-plan.json'),JSON.stringify(plan));
  return {workDir:cwd};
 });
 w.start(p.id);await w.tick();await w.tick();
 const job=store.jobs(p.id).find(j=>j.stage==='plan');
 assert.equal(job.recipe.steps.find(s=>s.id==='code'),undefined);
 assert.equal(job.recipe.steps.find(s=>s.id==='read-input').state,'skipped');
});

test('交互暂停不把 job 记为失败；失败时 running 节点标 failed',async t=>{
 const {w,store,p}=await setup(t,async(task,{cwd})=>{
  if(task.stage==='plan')return {workDir:cwd,interaction:{type:'question',interactionId:'q1',question:'选哪个方向？'}};
  return {workDir:cwd};
 });
 w.start(p.id);await w.tick();await w.tick();
 let x=store.get(p.id);assert.equal(x.status,'WAITING_INPUT');
 let job=store.jobs(p.id).find(j=>j.stage==='plan');
 assert.equal(job.recipe.steps.find(s=>s.id==='plan').state,'waiting');
 assert.equal(job.status,'waiting');
 // 失败路径：新项目，agent 抛错
 const {w:w2,store:s2,p:p2}=await setup(t,async(task,{cwd})=>{await ctxWrite(cwd,{jobId:task.id,step:'plan',detail:'写方案',at:new Date().toISOString()});await new Promise(r=>setTimeout(r,500));throw new Error('模型故障')});
 w2.start(p2.id);await w2.tick();await w2.tick();
 const j2=s2.jobs(p2.id).find(j=>j.stage==='plan');
 assert.equal(j2.status,'failed');
 assert.equal(j2.recipe.steps.find(s=>s.id==='plan').state,'failed');
 assert.match(j2.recipe.steps.find(s=>s.id==='plan').detail||'',/模型故障/);
});

test('非 recipe 项目 job 没有 recipe 字段',async t=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'recipe-prog-legacy-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const store=new Store(root);t.after(()=>store.db.close());
 const agent={id:'replacement',check:async()=>{},execute:async(task,{cwd})=>{await writeFile(path.join(cwd,'creative-plan.json'),JSON.stringify(plan));return {workDir:cwd}}};
 const w=new Workflow({store,root,uploadsRoot:path.join(root,'uploads'),agents:{replacement:agent},artifacts:{indexed:new IndexedArtifactAdapter()},renderer:{check:async()=>{},render:async()=>{}}});
 const p=w.create({title:'旧',brief:'开场',config:{plan:{agent:'replacement',artifact:'indexed'},production:{agent:'replacement',artifact:'indexed'}}});
 w.start(p.id);await w.tick();await w.tick();
 assert.equal(store.jobs(p.id).find(j=>j.stage==='plan').recipe,undefined);
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `node --test test/recipe-progress.test.mjs`
Expected: FAIL（无 `job.recipe`，`recipe-runtime.ts` 不存在）

- [ ] **Step 3: 实现**

- 新增 `recipe-runtime.ts`，实现 Interfaces 中函数（`planBaselineDigest` 从 `recipe.ts` 导入）。`initRecipeRun` 用归一化阶段：`draft-update`/`plan-update` → `'plan'`；`editor-apply`/`audio-review`/`review-repair` → `'review-repair'`；`conversation` → `'conversation'`；其余原样；`recipeStepsForStage` 为空时 `job.recipe` 设为 `{id, steps: []}` 或跳过（测试只要求 plan/production）。写 `progress.json` 前先 `mkdir(contextPath(cwd,''),{recursive:true})`（本函数在 `prepareCreativeContext` 之前运行，上下文目录可能尚未创建）。仅在 `recipeApplies(project)` 时设置 `job.recipe`，否则删除旧的 `job.recipe`。
- `job-runner.ts`：进入 `runCreativeStage` 前如果 `job.recipe` 存在且 job 失败，在 `catch` 中对 recipe job 调 `failRecipeJob(job, e.message, new Date().toISOString())`（在 `job.status='failed'` 设置前后皆可，确保 `ctx.store.job(job)` 最终保存）；取消也用 failed 标记或保持 running？按测试只需失败路径。
- `creative-stage.ts:runCreativeStage`：
  - 开头（阶段校验之后、`prepareCreativeContext` 之前）调用 `await initRecipeRun(...)`；`ctx.store.job(job)`。
  - 让 agent 执行期间轮询：在 `executeCreativeAgent` 的调用点（plan/production/audio-review 的主 turn）包一层：`const stop=recipeApplies(project)?startRecipeProgress(ctx,job,cwd):()=>{}; try{ result=await executeCreativeAgent(...) } finally { stop(); if(recipeApplies(project)){ await syncRecipeProgress(job,cwd); ctx.store.job(job) } }`。`executeCreativeRevision` 内部调用同理（可在 `executeCreativeAgent` 内统一包：只在 `job.recipe` 存在时启动轮询，避免每个调用点重复——实现者选该位置，确保 `cwd` 可用）。
  - 平台节点推进：
    - plan 分支保存 revision 成功后 `markRecipeNode(ctx,job,'plan','done','已生成方案',相对文件路径)`（Task 6 会更细，本任务先在 `savePlanRevision` 后统一标记）。
    - `saveLegacyKeyframesRevision` 成功后（keyframes 分支）标 `keyframes` done。
    - production：`collectArtifact` 成功后标 `code` done（`evidence` 用 manifest.entry 或 `studio-artifacts.json`）；在 `ensureReviewable` 调用前标 `render` running，返回后标 done（用现有 render 结果）；`saveWorkRevision` 后标 `review`、`deliver` done（`review` 在 save 前标 running→done，`deliver` 在打开检查点后 done）。`pauseForInteraction` 分支不调用 `finishRecipeJob`。
    - 正常返回前（包括 plan/keyframes/production/audio-review 等成功收尾路径）调用 `finishRecipeJob(job, now)` 并 `ctx.store.job(job)`。失败抛错由 job-runner 的 `failRecipeJob` 兜底。
- 修改 `stage` 归一：`const recipeStage=stage==='draft-update'||stage==='plan-update'?'plan':stage==='editor-apply'||stage==='audio-review'?'review-repair':stage;` 再 `initRecipeRun`。

- [ ] **Step 4: 跑测试**

Run: `node --test test/recipe-progress.test.mjs`
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add apps/server/src/workflow/recipe-runtime.ts apps/server/src/workflow/creative-stage.ts apps/server/src/workflow/job-runner.ts test/recipe-progress.test.mjs
git commit -m "feat: track recipe job nodes and progress"
```

---

### Task 6: `plan` 硬产出验收与一次定向补轮

**Files:**
- Modify: `apps/server/src/workflow/creative-stage.ts`
- Modify: `apps/server/src/workflow/recipe-runtime.ts`（导出 `enforceRecipePlanGate`）
- Test: `test/recipe-plan-gate.test.mjs`

**Interfaces:**
- Consumes: Task 3 `planOutputFresh`、Task 5 `markRecipeNode`
- Produces（`recipe-runtime.ts`）:
  - `explicitPlanApproval(interaction: any): boolean`（`interaction?.type==='approval' && interaction?.approvalScope==='plan' && Array.isArray(interaction.artifactRefs) && artifactRefs.some(ref => ['creative-plan.json','plan.json','skills_producer/context/creative-plan.json','creative-script.json'].includes(String(ref).replace(/^\.\//,'')))`）
  - `enforceRecipePlanGate({ ctx, project, job, cwd, agentResult, retry }): Promise<{ ok: boolean; file?: string }>`：非 recipe 或 `agentResult?.interaction && !explicitPlanApproval(agentResult.interaction)` → `{ok:true}` 不验收（交互暂停由原路径处理）；否则调 `planOutputFresh({cwd, baseline: job.recipeBaseline?.plan, explicitApproval: explicitPlanApproval(agentResult?.interaction), scriptFirst: isScriptFirstProject(project)})`；失败且尚未补轮时调用传入的 `retry(错误说明)` 重跑一次 agent（同一 job/session）再判定；仍失败抛出 `Error('未交出可审核方案：...')`。

- [ ] **Step 1: 写失败测试**

```js
// test/recipe-plan-gate.test.mjs
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import os from 'node:os';import path from 'node:path';
import {Store} from '../apps/server/src/database/store.ts';
import {Workflow} from '../apps/server/src/workflow/machine.ts';
import {IndexedArtifactAdapter} from '../apps/server/src/artifacts/collector.ts';
import {explicitPlanApproval} from '../apps/server/src/workflow/recipe-runtime.ts';
const plan={schemaVersion:2,understanding:{summary:'开场'},style:{direction:'亮'},assets:{existing:[],needs:[]},scenes:[{id:'s1',purpose:'开场',narration:'你好',visual:'标题',durationSeconds:1}],skillSources:[]};
async function setup(t,execute){
 const root=await mkdtemp(path.join(os.tmpdir(),'recipe-plangate-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const store=new Store(root);t.after(()=>store.db.close());
 const w=new Workflow({store,root,uploadsRoot:path.join(root,'uploads'),agents:{replacement:{id:'replacement',check:async()=>{},execute}},artifacts:{indexed:new IndexedArtifactAdapter()},renderer:{check:async()=>{},render:async()=>{}}});
 const p=w.create({title:'演示',brief:'开场',preset:'custom',config:{creation:{agent:'replacement',artifact:'indexed'}}});
 return {w,store,p};
}

test('只回复摘要不算方案：补轮一次后交出方案则成功',async t=>{
 const calls=[];
 const {w,store,p}=await setup(t,async(task,{cwd,prompt})=>{
  calls.push(prompt);
  if(calls.length===1)return {workDir:cwd,summary:'我想做一个开场'};
  assert.match(prompt,/creative-plan\.json/);
  await writeFile(path.join(cwd,'creative-plan.json'),JSON.stringify(plan));
  return {workDir:cwd,summary:'方案已写'};
 });
 w.start(p.id);await w.tick();await w.tick();
 const x=store.get(p.id);assert.equal(x.status,'PLAN_REVIEW',x.error);
 assert.equal(calls.length,2);
 assert.equal(store.jobs(p.id).find(j=>j.stage==='plan').recipe.steps.find(s=>s.id==='plan').state,'done');
});

test('两次都没有有效方案则 job 失败',async t=>{
 const calls=[];
 const {w,store,p}=await setup(t,async(task,{cwd})=>{calls.push(task.stage);await writeFile(path.join(cwd,'creative-plan.json'),'{"bad":true}');return {workDir:cwd,summary:'好了'}});
 w.start(p.id);await w.tick();await w.tick();
 const x=store.get(p.id);assert.equal(x.status,'FAILED');
 assert.equal(calls.length,2);
 assert.match(x.error,/方案/);
});

test('澄清提问暂停不触发补轮；显式批准请求算产出',async t=>{
 assert.equal(explicitPlanApproval({type:'question',interactionId:'q'}),false);
 assert.equal(explicitPlanApproval({type:'approval',approvalScope:'plan',artifactRefs:['creative-plan.json']}),true);
 const calls=[];
 const {w,store,p}=await setup(t,async(task,{cwd})=>{calls.push(task.stage);return {workDir:cwd,interaction:{type:'question',interactionId:'q1',question:'选哪个方向？'}}});
 w.start(p.id);await w.tick();await w.tick();
 assert.equal(store.get(p.id).status,'WAITING_INPUT');assert.equal(calls.length,1);
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `node --test test/recipe-plan-gate.test.mjs`
Expected: FAIL（`explicitPlanApproval` 不存在）

- [ ] **Step 3: 实现**

- `recipe-runtime.ts` 加 `explicitPlanApproval`、`enforceRecipePlanGate`。
- `creative-stage.ts` 的 plan 处理（`stage==='plan'` 的交互分支与非交互分支都要覆盖）：
  - 在 `executeCreativeAgent` 返回后、进入 `agentResult.interaction` 分支之前，对 recipe 项目调用 `enforceRecipePlanGate`，`retry` 回调形如 `async (reason)=>{ const again=await executeCreativeAgent({ctx,project,job,cwd,prompt:`本轮没有交出可审核方案：${reason}。请写入通过校验的 creative-plan.json（脚本先行项目写 creative-script.json），不要只回复摘要。`,fallbackPrompt:async()=>same,readDirs,onLog}); return again }`；把返回值 `agentResult` 替换为补轮结果（保留补轮里的 `interaction` 给后续分支处理）。
  - 补轮条件：`enforceRecipePlanGate` 内部最多补 1 次（传入 `retry` 谁调用谁做计数）。
  - 交互分支中：若 `agentResult.interaction` 是显式方案批准且方案文件通过，后续 `savePlanRevision` 走原有逻辑；若只是提问则原路 `pauseForInteraction` 返回 `false`，不验收。非 recipe 项目保持现有 `planRaw/planObjectFromContext` 兜底不变。
  - `markRecipeNode(ctx,job,'plan','done','已生成方案',file)` 放在保存方案之后。

- [ ] **Step 4: 跑测试**

Run: `node --test test/recipe-plan-gate.test.mjs && node --test test/recipe-progress.test.mjs test/plan-clarify.test.mjs`
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add apps/server/src/workflow/recipe-runtime.ts apps/server/src/workflow/creative-stage.ts test/recipe-plan-gate.test.mjs
git commit -m "feat: require real plan output for recipe projects"
```

---

### Task 7: `code` / `self-check` 硬验收与平台复跑（含最终预览与导出闸门）

**Files:**
- Modify: `apps/server/src/workflow/recipe-runtime.ts`（导出 `needsRecipeSelfCheck`、`enforceRecipeSelfCheck`、`readStudioCheckInput`）
- Modify: `apps/server/src/workflow/creative-stage.ts`（production 收尾、`ensureReviewable` 前）
- Modify: `apps/server/src/workflow/stage-handlers.ts`（`runExportStage`）
- Test: `test/recipe-production-gate.test.mjs`

**Interfaces:**
- Consumes: Task 2 `runStudioCheck/studioSourceDigest/CHECK_REPORT_REL/CHECK_INPUT_REL`、Task 3 `buildStudioCheckInput`
- Produces（`recipe-runtime.ts`）:
  - `needsRecipeSelfCheck(artifactInfo: any): boolean`：`const engine=artifactInfo?.manifest?.engine ?? artifactInfo?.artifact?.renderEngine;` 为 `'nmt'|'timeline'|'native'|'comp'` 返回 `true`（`collector.ts` 现有取值）；为 `'html'|'preview'|'none'` 返回 `false`；未知但有 `studio-artifacts.json` / `timeline.json` / `storyboard.json` 且不是纯 `previewPath` 时 `true`。
  - `readStudioCheckInput(cwd: string, fallback: StudioCheckInput): Promise<StudioCheckInput>`：优先读 `CHECK_INPUT_REL`，缺失/损坏回退 fallback。
  - `enforceRecipeSelfCheck({ cwd, project, prepared, job, stage, artifactInfo, corrective? }): Promise<StudioCheckReport>`：
    1. 仅在 recipe 分支调用；`!needsRecipeSelfCheck(artifactInfo)` → 返回 `{ok:true, sourceDigest:'', checkedAt:'', items:[]}` 且把 `self-check` 标 `skipped`（evidence `无源码工程`）。
    2. 平台自行运行 `runStudioCheck({cwd, input: buildStudioCheckInput(project, prepared, stage)})`；任何 `error` → 抛出 `Error('自查检查未通过：' + errors.join('；'))`（不信任 agent 报告里的 ok）。
    3. 读取 `CHECK_REPORT_REL`：不存在、解析失败、`ok!==true` 或 `sourceDigest !== report.sourceDigest` → 失败。
    4. 全部通过：`markRecipeNode(ctx,job,'self-check','done', ..., 'check-report.json')`；把 `{reportPath: CHECK_REPORT_REL, sourceDigest, ok:true, errorCount:0, warningCount}` 写入 `artifactInfo.quality.checkReport`；返回报告。
  - `recipeCorrectionPrompt(reason: string): string`：明确提示运行 `node skills_producer/context/studio.mjs check` 并写入与当前工程一致的 `check-report.json` 后结束。

- [ ] **Step 1: 写失败测试**

```js
// test/recipe-production-gate.test.mjs
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import os from 'node:os';import path from 'node:path';
import {Store} from '../apps/server/src/database/store.ts';
import {Workflow} from '../apps/server/src/workflow/machine.ts';
import {IndexedArtifactAdapter} from '../apps/server/src/artifacts/collector.ts';
import {enforceRecipeSelfCheck,needsRecipeSelfCheck,readStudioCheckInput} from '../apps/server/src/workflow/recipe-runtime.ts';
import {studioSourceDigest} from '../packages/shared/src/studio-check.ts';
import {RECIPE_ID} from '../apps/server/src/workflow/recipe.ts';
import {writePreviewVideo} from './fixtures/real-preview.mjs';
const plan={schemaVersion:2,understanding:{summary:'开场'},style:{direction:'亮'},assets:{existing:[],needs:[]},scenes:[{id:'s1',purpose:'开场',narration:'你好',visual:'标题',durationSeconds:1}],skillSources:[]};
const sb={schemaVersion:1,fps:12,width:320,height:180,scenes:[{id:'s1',startFrame:0,durationFrames:12,narration:'',design:'标题',assets:[]}]};
const fb={stage:'production',aspect:'16:9',motionCardIds:[],assetPaths:[]};
async function writeReport(cwd){const sourceDigest=await studioSourceDigest(cwd);await mkdir(path.join(cwd,'skills_producer/context'),{recursive:true});await writeFile(path.join(cwd,'skills_producer/context/check-report.json'),JSON.stringify({ok:true,sourceDigest,checkedAt:new Date().toISOString(),items:[]}));}
async function writeBaseProject(cwd){await writeFile(path.join(cwd,'storyboard.json'),JSON.stringify(sb));}

test('引擎判定：源码工程要自查，预览/网页/既成视频不要',()=>{
 for(const engine of ['nmt','timeline','native','comp'])assert.equal(needsRecipeSelfCheck({manifest:{engine}}),true,engine);
 for(const engine of ['html','preview','none'])assert.equal(needsRecipeSelfCheck({manifest:{engine}}),false,engine);
 assert.equal(needsRecipeSelfCheck({artifact:{renderEngine:'nmt'}}),true);
 assert.equal(needsRecipeSelfCheck({artifact:{previewPath:'previews/x.mp4'}}),false);
});

test('检查输入快照缺失或损坏时回退',async t=>{
 const cwd=await mkdtemp(path.join(os.tmpdir(),'recipe-input-'));t.after(()=>rm(cwd,{recursive:true,force:true}));
 assert.deepEqual(await readStudioCheckInput(cwd,fb),fb);
 await mkdir(path.join(cwd,'skills_producer/context'),{recursive:true});
 await writeFile(path.join(cwd,'skills_producer/context/check-input.json'),'{"broken"');
 assert.deepEqual(await readStudioCheckInput(cwd,fb),fb);
});

async function mk(t,agentWrite){
 const root=await mkdtemp(path.join(os.tmpdir(),'recipe-prodgate-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const store=new Store(root);t.after(()=>store.db.close());const calls=[];
 const agent={id:'replacement',check:async()=>{},execute:async(task,{cwd,prompt})=>{
  calls.push({stage:task.stage,prompt});
  if(task.stage==='plan')await writeFile(path.join(cwd,'creative-plan.json'),JSON.stringify(plan));
  else if(task.stage==='production')await agentWrite({task,cwd,prompt,round:calls.filter(c=>c.stage==='production').length});
  return {workDir:cwd,summary:'完成'};
 }};
 const renderer={check:async()=>{},render:async(cwd,a,output)=>{await writePreviewVideo(cwd,a,output,'preview')}};
 const w=new Workflow({store,root,uploadsRoot:path.join(root,'uploads'),agents:{replacement:agent},artifacts:{indexed:new IndexedArtifactAdapter()},renderer});
 const p=w.create({title:'素材片',brief:'用素材做片',preset:'chaipian-remake'});
 await mkdir(path.join(w.projectDirFor(store.get(p.id)),'audio'),{recursive:true});
 w.start(p.id);await w.tick();await w.tick();
 let x=store.get(p.id);assert.equal(x.status,'PLAN_REVIEW',x.error);
 w.approve(p.id,'plan',x.revisions.plan.hash,{confirmOpenNeeds:true,confirmRenderIssues:true});
 await w.tick();
 return {w,store,p,calls};
}

test('缺自查报告：一次补轮后通过，平台复跑并记录 checkReport',async t=>{
 const {store,p,calls}=await mk(t,async({cwd,round})=>{
  await writeBaseProject(cwd);
  if(round>=2)await writeReport(cwd);
 });
 const x=store.get(p.id);assert.equal(x.status,'DELIVERY_REVIEW',x.error);
 assert.equal(calls.filter(c=>c.stage==='production').length,2);
 assert.equal(x.revisions.production.quality.checkReport.ok,true);
 const job=store.jobs(p.id).find(j=>j.stage==='production');
 assert.equal(job.recipe.steps.find(s=>s.id==='code').state,'done');
 assert.equal(job.recipe.steps.find(s=>s.id==='self-check').state,'done');
});

test('报告写完后改源码：摘要过期，补轮仍不通过则 job 失败',async t=>{
 const {store,p,calls}=await mk(t,async({cwd})=>{
  await writeBaseProject(cwd);
  await writeReport(cwd);
  await writeFile(path.join(cwd,'storyboard.json'),JSON.stringify({...sb,scenes:[{...sb.scenes[0],design:'改过'}]}));
 });
 const x=store.get(p.id);assert.equal(x.status,'FAILED');
 assert.match(x.error,/自查|check-report/);
 assert.equal(calls.filter(c=>c.stage==='production').length,2);
});

test('平台不信任 agent 报告：报告 ok 但工程有 error 时失败',async t=>{
 const cwd=await mkdtemp(path.join(os.tmpdir(),'recipe-mask-'));t.after(()=>rm(cwd,{recursive:true,force:true}));
 await writeBaseProject(cwd);
 await writeFile(path.join(cwd,'studio-artifacts.json'),JSON.stringify({engine:'nmt',storyboard:'storyboard.json',nmt:{entry:'missing.html',scenes:{}}}));
 await writeReport(cwd);
 const project={id:'x',preset:'chaipian-remake',recipe:RECIPE_ID,aspect:'16:9',assets:[]};
 const job={id:'j'};const ctx={store:{job(){}}};
 await assert.rejects(enforceRecipeSelfCheck({ctx,project,prepared:{motionLibrary:{cards:[]}},job,stage:'production',artifactInfo:{manifest:{engine:'timeline'},artifact:{},quality:{}}}),/自查检查未通过/);
});
}
```

（若 `IndexedArtifactAdapter` 的 engine 名为其他值，按现有 `test/material-production.test.mjs` 夹具调整 `writeBaseProject`；`needsRecipeSelfCheck` 的引擎列表以实际 `manifest.engine` 为准，不得为过测试而放宽规则。）

- [ ] **Step 2: 跑测试确认失败**

Run: `node --test test/recipe-production-gate.test.mjs`
Expected: FAIL

- [ ] **Step 3: 实现**

- `recipe-runtime.ts` 实现 `needsRecipeSelfCheck`、`readStudioCheckInput`、`enforceRecipeSelfCheck`、`recipeCorrectionPrompt`。
- `creative-stage.ts`：
  - `collectArtifact` 成功且 recipe：`markRecipeNode(ctx,job,'code','done','已收集作品', entry或'studio-artifacts.json')`。
  - production 收尾（`ensureReviewable` 调用前）：若 recipe 且 `needsRecipeSelfCheck(artifactInfo)`：调 `enforceRecipeSelfCheck`；若抛错且未补轮：执行一次 `executeCreativeAgent`（prompt 含 `recipeCorrectionPrompt` 的错误）+ 重新 `publishFinalPreview`/`collectArtifact`，再调 `enforceRecipeSelfCheck`（仍失败抛出）。补轮只一次。用 `job.recipeCheckRetried` 标记。
  - `ensureReviewable` 前后：recipe 时标 `render` running/done；`saveWorkRevision` 后标 `review`、`deliver` done；`artifactInfo.quality.checkReport` 随 revision 保存。
- `stage-handlers.ts:runExportStage`：在 `verifyRevision` 之后、渲染/复制之前，若 `recipeApplies(project)` 且该 revision 是源码工程（`revision.artifact?.renderEngine` 或 `revision.artifactManifest?.engine` 命中 `needsRecipeSelfCheck` 的源引擎集合）：`const input=await readStudioCheckInput(revision.cwd, {stage:'production',aspect:project.aspect||'16:9',scriptFirst:isScriptFirstProject(project),motionCardIds:[],assetPaths:(project.assets||[]).map(a=>a.relativePath)}); const report=await runStudioCheck({cwd:revision.cwd,input}); assert(report.ok,'自查检查未通过：'+report.items.filter(i=>i.severity==='error').map(i=>i.message).join('；'));` 纯预览/既成视频跳过。
- 若 revision 来自 `acceptedDraft`/`recoveredManifest`（平台路径不调用 AI）：不要补轮、不要求 report；`enforceRecipeSelfCheck` 仅在这些路径下把 `self-check` 标 `skipped`（evidence `平台复用/恢复`）。实现时在调用点检测这两个分支并跳过调用。

- [ ] **Step 4: 跑测试**

Run: `node --test test/recipe-production-gate.test.mjs`
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add apps/server/src/workflow/recipe-runtime.ts apps/server/src/workflow/creative-stage.ts apps/server/src/workflow/stage-handlers.ts test/recipe-production-gate.test.mjs
git commit -m "feat: enforce self-check report and platform check for recipe projects"
```

---

### Task 8: 返修 / 工作台 / 音频校准的节点边界

**Files:**
- Modify: `apps/server/src/workflow/review-repair.ts`
- Modify: `apps/server/src/workflow/workbench-apply.ts`
- Modify: `apps/server/src/workflow/creative-stage.ts`（`audio-review` 分支）
- Modify: `apps/server/src/workflow/recipe-runtime.ts`（`recipeCheckRequiredForAudio`）
- Test: `test/recipe-repair-gate.test.mjs`

**Interfaces:**
- Produces: `recipeCheckRequiredForAudio({ project, beforeDigest, afterDigest }): boolean`（非 recipe → false；digest 相同 → false；不同 → true）
- Consumes: Task 7 `enforceRecipeSelfCheck/needsRecipeSelfCheck`、Task 3 `recipeApplies`

- [ ] **Step 1: 写失败测试**

```js
// test/recipe-repair-gate.test.mjs
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import os from 'node:os';import path from 'node:path';
import {enforceRecipeSelfCheck,recipeCheckRequiredForAudio} from '../apps/server/src/workflow/recipe-runtime.ts';
import {RECIPE_ID} from '../apps/server/src/workflow/recipe.ts';
import {studioSourceDigest} from '../packages/shared/src/studio-check.ts';
const sb={schemaVersion:1,fps:12,width:320,height:180,scenes:[{id:'s1',startFrame:0,durationFrames:12,narration:'',design:'标题',assets:[]}]};
const argsFor=cwd=>({cwd,ctx:{store:{job(){}}},project:{id:'x',preset:'chaipian-remake',recipe:RECIPE_ID,aspect:'16:9',assets:[]},prepared:{motionLibrary:{cards:[]}},job:{id:'j'},stage:'production',artifactInfo:{manifest:{engine:'timeline'},artifact:{},quality:{}}});
test('audio-review 仅混音变化不要求自查',()=>{
 const p={preset:'chaipian-remake',recipe:RECIPE_ID};
 assert.equal(recipeCheckRequiredForAudio({project:p,beforeDigest:'a',afterDigest:'a'}),false);
 assert.equal(recipeCheckRequiredForAudio({project:p,beforeDigest:'a',afterDigest:'b'}),true);
 assert.equal(recipeCheckRequiredForAudio({project:{preset:'chaipian-remake'},beforeDigest:'a',afterDigest:'b'}),false);
});
test('返修类：无报告失败，报告与当前工程一致则通过并写入 quality',async t=>{
 const cwd=await mkdtemp(path.join(os.tmpdir(),'recipe-repair-'));t.after(()=>rm(cwd,{recursive:true,force:true}));
 await writeFile(path.join(cwd,'storyboard.json'),JSON.stringify(sb));
 const a=argsFor(cwd);
 await assert.rejects(enforceRecipeSelfCheck(a),/自查|check-report/);
 const sourceDigest=await studioSourceDigest(cwd);
 await mkdir(path.join(cwd,'skills_producer/context'),{recursive:true});
 await writeFile(path.join(cwd,'skills_producer/context/check-report.json'),JSON.stringify({ok:true,sourceDigest,checkedAt:new Date().toISOString(),items:[]}));
 const r=await enforceRecipeSelfCheck(a);
 assert.equal(r.ok,true);
 assert.equal(a.artifactInfo.quality.checkReport.ok,true);
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `node --test test/recipe-repair-gate.test.mjs`
Expected: FAIL

- [ ] **Step 3: 实现**

- `review-repair.ts`：在 `const collected=await collectArtifact(...)` 之后、渲染/保存版本之前，若 `recipeApplies(project)`：`await enforceRecipeSelfCheck({cwd,project,prepared:collected.prepared,job,stage:'production',artifactInfo:collected})`（不提供补轮；抛错则 job 失败，错误信息带 error 清单）。`markRecipeNode` 标 `code`、`self-check`、`render`、`review`、`deliver` 按现有后处理完成后记录（render 在重渲后，review/deliver 在 `ctx.invalidate`/打开检查点后）。
- `workbench-apply.ts`：`collectArtifact` 之后、`ensureReviewable` 之前同样调用 `enforceRecipeSelfCheck`（无补轮），成功后标节点。
- `creative-stage.ts` 的 `audio-review` 分支：进入 `prepareAudioReview`/`finalizeUnifiedAudioReview` 前记录 `const beforeDigest=recipe?await studioSourceDigest(cwd):''`；在 `finalizeUnifiedAudioReview` 结束保存版本前记录 `afterDigest=await studioSourceDigest(cwd)`，若 `recipeCheckRequiredForAudio({project,beforeDigest,afterDigest})` 则 `enforceRecipeSelfCheck`（无补轮），否则 `markRecipeNode(ctx,job,'self-check','skipped','仅混音变化，未改源文件')`；`code` 对 audio-review 标 `skipped`（未改作品源码）。
- 暂停交互（`agentResult.interaction`）路径在 `review-repair`/`workbench-apply` 中已存在 `return`，不得在此前触发自查验收（先判断 interaction，再验收）。

- [ ] **Step 4: 跑测试**

Run: `node --test test/recipe-repair-gate.test.mjs`
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add apps/server/src/workflow/review-repair.ts apps/server/src/workflow/workbench-apply.ts apps/server/src/workflow/creative-stage.ts apps/server/src/workflow/recipe-runtime.ts test/recipe-repair-gate.test.mjs
git commit -m "feat: gate recipe repair, workbench and audio-review self-check"
```

---

### Task 9: `ProjectProgress` 展示 recipe 节点

**Files:**
- Modify: `apps/web/src/components/ProjectProgress.tsx`
- Modify: `apps/web/src/style.css`

**Interfaces:**
- Consumes: `job.recipe.steps: {id,label,state,detail?,evidence?}[]`（服务端 job 数据）
- Produces: 无新导出；界面新增节点子列表。

- [ ] **Step 1: 修改渲染**

在 `ProjectProgress` 中：
```tsx
const recipeJob=currentJob?.recipe?.steps?.length?currentJob:(jobs.filter((job:any)=>job.recipe?.steps?.length).at(-1)||null);
```
在当前任务块之后渲染（仅当 `recipeJob`）：
```tsx
{recipeJob&&<ol className="recipe-steps" aria-label="制作节点">
 {recipeJob.recipe.steps.map((step:any)=><li key={step.id} className={`recipe-step ${step.state}`} title={step.evidence||step.detail||''}>
  <span className="recipe-dot" aria-hidden="true"/><strong>{step.label}</strong>{step.detail&&<small>{step.detail}</small>}
 </li>)}
</ol>}
```
状态文案：`waiting` 待执行、`running` 进行中、`done` 完成、`skipped` 跳过、`failed` 失败（可在 `<span className="recipe-state">{...}</span>` 显示；用现有 `jobStatusLabels` 风格新增小映射）。

- [ ] **Step 2: 补样式**

在 `apps/web/src/style.css` 末尾追加 `.recipe-steps`（横向可换行列表、紧凑间距）、`.recipe-step` 四态颜色（done 绿、running 高亮、skipped 灰、failed 红，沿用现有 CSS 变量/色彩；注意仓库对 shell 样式隔离的历史要求，只加新类名不改现有规则）。

- [ ] **Step 3: 验证**

Run: `npm run build && npm run typecheck`
Expected: 通过；非 recipe 项目不渲染该列表（代码路径以 `recipeJob` 为条件）。

- [ ] **Step 4: 提交**

```bash
git add apps/web/src/components/ProjectProgress.tsx apps/web/src/style.css
git commit -m "feat: show recipe node steps in project progress"
```

---

### Task 10: 端到端合成测试、既有夹具更新与全量验证

**Files:**
- Create: `test/recipe-flow.test.mjs`
- Modify: 既有 recipe 项目的测试夹具（按 `npm test` 报错逐个处理；至少包括 `test/material-production.test.mjs` 及其它 `preset:'chaipian-remake'` 或 `preset:'custom'` + `config.creation` 的测试里的假 Agent：production 收尾前写出与最终工程摘要一致的 `skills_producer/context/check-report.json`，plan 假 Agent 写出 `creative-plan.json`）

**Interfaces:**
- Consumes: Tasks 1–9 全部

- [ ] **Step 1: 找出现有 recipe 项目夹具**

Run: `rg -l "chaipian-remake|preset:'custom'|preset:\"custom\"|config:\{creation:" test`
记录需要补 `check-report.json` / 方案文件的测试文件；只更新假 Agent 的产物，不关闭闸门、不改断言来迁就实现。

- [ ] **Step 2: 写端到端测试**

```js
// test/recipe-flow.test.mjs
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import os from 'node:os';import path from 'node:path';
import {Store} from '../apps/server/src/database/store.ts';
import {Workflow} from '../apps/server/src/workflow/machine.ts';
import {IndexedArtifactAdapter} from '../apps/server/src/artifacts/collector.ts';
import {studioSourceDigest} from '../packages/shared/src/studio-check.ts';
import {writePreviewVideo} from './fixtures/real-preview.mjs';
const plan={schemaVersion:2,understanding:{summary:'素材开场'},style:{direction:'现代'},assets:{existing:[],needs:[]},scenes:[{id:'s1',purpose:'开场',narration:'你好',visual:'标题',durationSeconds:1}],skillSources:[]};
const sb={schemaVersion:1,fps:12,width:320,height:180,scenes:[{id:'s1',startFrame:0,durationFrames:12,narration:'',design:'标题',assets:[]}]};
async function report(cwd){const sourceDigest=await studioSourceDigest(cwd);await mkdir(path.join(cwd,'skills_producer/context'),{recursive:true});await writeFile(path.join(cwd,'skills_producer/context/check-report.json'),JSON.stringify({ok:true,sourceDigest,checkedAt:new Date().toISOString(),items:[]}));}

test('素材创作 recipe 全流程：方案→制作自查→成片审核→导出',async t=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'recipe-flow-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const store=new Store(root);t.after(()=>store.db.close());
 const agent={id:'replacement',check:async()=>{},execute:async(task,{cwd})=>{
  if(task.stage==='plan'){await writeFile(path.join(cwd,'creative-plan.json'),JSON.stringify(plan))}
  else if(task.stage==='production'){
   await writeFile(path.join(cwd,'storyboard.json'),JSON.stringify(sb));
   await report(cwd);
  }
  return {workDir:cwd,summary:'完成'};
 }};
 const renderer={check:async()=>{},render:async(cwd,a,output,quality)=>{await writePreviewVideo(cwd,a,output,quality)}};
 const w=new Workflow({store,root,uploadsRoot:path.join(root,'uploads'),agents:{replacement:agent},artifacts:{indexed:new IndexedArtifactAdapter()},renderer});
 const p=w.create({title:'素材片',brief:'用素材做片',preset:'chaipian-remake'});
 await mkdir(path.join(w.projectDirFor(store.get(p.id)),'audio'),{recursive:true});
 w.start(p.id);await w.tick();await w.tick();
 let x=store.get(p.id);assert.equal(x.status,'PLAN_REVIEW',x.error);
 const planJob=store.jobs(p.id).find(j=>j.stage==='plan');
 assert.deepEqual(planJob.recipe.steps.map(s=>s.state),['skipped','skipped','done']);
 w.approve(p.id,'plan',x.revisions.plan.hash,{confirmOpenNeeds:true,confirmRenderIssues:true});
 await w.tick();
 x=store.get(p.id);assert.equal(x.status,'DELIVERY_REVIEW',x.error);
 const prodJob=store.jobs(p.id).find(j=>j.stage==='production');
 for(const id of ['code','self-check','render','review','deliver'])assert.equal(prodJob.recipe.steps.find(s=>s.id===id).state,'done',id);
 assert.equal(x.revisions.production.quality.checkReport.ok,true);
 w.approve(p.id,'production',x.revisions.production.hash);
 assert.equal(store.next()?.stage,'export');
 await w.tick();
 x=store.get(p.id);assert.equal(x.status,'COMPLETED',x.error);
});
```

（`storyboard.json` 由 collector 自动识别为 `timeline` 源工程，会被要求自查；若实现里 `writePreviewVideo` 需要额外音轨/字段，按 `test/material-production.test.mjs` 夹具补齐。）

- [ ] **Step 3: 更新既有夹具并跑全量测试**

逐个修改 Step 1 找出的夹具，使假 Agent 像真实 Agent 一样写方案文件和 `check-report.json`（使用 `studioSourceDigest` 生成）。运行：

Run: `npm test`
Expected: 全部通过。任何断言变化都必须能说明是设计允许的行为；不得为通过测试删除硬闸门或给非 recipe 项目加例外以外的新豁免。

- [ ] **Step 4: 构建与类型检查**

Run: `npm run build && npm run typecheck`
Expected: 均通过；报告任何阻塞与缺失。

- [ ] **Step 5: 提交**

```bash
git add test/ apps/server apps/web packages
git commit -m "test: add recipe flow coverage and update fixtures"
```

---

## 自审记录（写完计划后）

- **Spec 覆盖**：BRIEF（T3/T4）、节点模型与边界（T3/T5/T6/T7/T8）、`studio check` 与报告/摘要（T1/T2/T7）、进度与界面（T5/T9）、项目标记与兼容（T4）、验证（T6/T7/T8/T10）均有对应任务；无新依赖、无流程引擎引入。
- **类型一致**：`StudioCheckInput/Report/Item`、`RecipeNode/JobRecipe/RecipeNodeId`、`recipeApplies/recipeStepsForStage/initRecipeJob/advanceRecipeStep/finishRecipeJob/failRecipeJob/planOutputFresh/buildRecipeBrief/buildStudioCheckInput`、`initRecipeRun/syncRecipeProgress/startRecipeProgress/markRecipeNode/enforceRecipePlanGate/enforceRecipeSelfCheck/needsRecipeSelfCheck/readStudioCheckInput/recipeCheckRequiredForAudio` 在引入与消费任务间名称一致。
- **Review Focus 测试归属**：1→T4/T5；2→T6；3→T7/T10；4→T7；5→T1。
- **留给实现者**：`studio` 启动器分发方式、软节点是否额外推断日志（本计划只认 `progress.json`）、`quality.checkReport` 字段细节、是否顺带补 `timeline.json` schema（本计划 `runStudioCheck` 已调用现有 `validateTimeline`，schema 细化不阻塞）。
