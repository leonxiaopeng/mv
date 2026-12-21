# 素材创作（内置 AI 初稿流程）Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn preset `chaipian-remake` into a built-in「素材创作」flow that produces a complete HTML/NMT draft in one AI pass, lets the user review and request targeted updates, then renders, checks and exports.

**Architecture:** Platform-internal material flow (no skill at all; prompts live in `apps/server/src/material/`); the existing workflow gains a material plan-stage finisher, a `draft-update` stage, NMT partial-preview/unified-quality hooks, a project SFX cache module and deterministic QA. No external `SKILL.md` is read.

**Tech Stack:** Node 22 TypeScript (run directly), Node test runner, React + Vite, FFmpeg/ffprobe, puppeteer-core + Chrome (existing NMT).

**Spec:** `docs/superpowers/specs/2026-12-21-material-create-design.md`

## Global Constraints

- Preset id stays `chaipian-remake`; display title is `素材创作`; `skillId: null` (no skill is used; only LLM + platform capability); `flow: ['plan','production']`; `builtin: true`; `renderTarget: 'nmt'`; `nativeEditor: 'generic'`; `referenceMode: true`; `requiresReference: false`.
- Never read or require an external Skill directory / `SKILL.md` for this preset.
- No TTS dependency. Without user narration audio, drafts are silent (`requireAudio=false`), the narration gap is listed in issues, and audio-sync is never marked passed.
- Material preset render quality is `final` (CRF 18) for draft preview, `draft-update`, `production`, `preview-refresh`, `renderScene` and `export`. Other presets keep `preview`/`final` behavior. `motionBlurSamples` is forced to 1 for this preset.
- Approval gates: plan checkpoint before production; delivery checkpoint before export. Never auto-approve. Any change after approval invalidates approval and returns to `PLAN_REVIEW`.
- Agent writes only the project workdir; skills/tools are read-only. Preserve existing degraded behavior: missing optional tools record「未检查」and never pass.
- Run `npm test`, `npm run build`, `npm run typecheck` before claiming completion; report unrun real-AI validation honestly.

## Review Focus

- User uploads only text + images (no audio): draft must be reviewable, silent, with an issue noting the missing voiceover, and audio checks marked not-checked.
- One scene HTML throws a JS error or misses a dependency: the plan/draft-update job must still reach `PLAN_REVIEW` with a partial preview, failed-scene list in issues, and after backend fix only failed/changed scenes re-capture.
- Script paragraph edit on an approved material project: must trigger `draft-update`, invalidate plan approval, return to `PLAN_REVIEW`, re-capture only changed scenes, leave other scenes' cached captures and SFX cues intact.
- SFX instance edit in one scene: must not rewrite the shared `audio/sfx/<sfxId>` file or other scenes' cues; replacing a shared SFX must report affected scene instances before switching.
- Material preset delivery review note: must keep existing `review-repair` single-scene re-render semantics without dropping the approved plan or returning to `PLAN_REVIEW`.

---

### Task 1: Built-in preset + `MaterialCreateAdapter`

**Files:**
- Modify: `apps/server/src/skills/presets.ts`
- Create: `apps/server/src/skills/material.ts`
- Modify: `apps/server/src/skills/capability-planner.ts`
- Modify: `config/adapters.json`
- Modify: `packages/shared/src/types.ts` (add `builtin?: boolean; renderTarget?: 'nmt'` to `PresetDefinition` if typed there; otherwise only presets.ts)
- Test: `test/material.test.mjs` (new), `test/flow.test.mjs`, `test/remake.test.mjs`

**Interfaces:**
- Produces: `presets['chaipian-remake']` with `builtin: true, renderTarget: 'nmt', skillId: 'material-create', flow: ['plan','production'], requires: ['workflow','visual_design','storyboard','asset_guidance'], optional: ['sound_design']`.
- Produces: `isMaterialPreset(presetId?: string|null): boolean` exported from `apps/server/src/skills/presets.ts` (true iff `presets[presetId]?.builtin === true`).
- Produces: `MaterialCreateAdapter` (id `material-create`) implementing `check()`, `describe()`, `prepareTask(task)`, `prepareResumeTask(task)`, `readDirs()` → `[]`, `validatePlan`, `validateOutput`.

- [ ] **Step 1: Write the failing tests**

In `test/material.test.mjs`:
```js
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {assertPreset,isMaterialPreset} from '../apps/server/src/skills/presets.ts';
import {flowFor} from '../apps/server/src/workflow/flow.ts';
import {planCapabilities} from '../apps/server/src/skills/capability-planner.ts';
import {MaterialCreateAdapter} from '../apps/server/src/skills/material.ts';

test('素材创作预设：平台内置、NMT 唯一渲染、两步审批链',()=>{
 const preset=assertPreset('chaipian-remake');
 assert.equal(preset.title,'素材创作');
 assert.equal(preset.skillId,'material-create');
 assert.equal(preset.builtin,true);
 assert.equal(preset.renderTarget,'nmt');
 assert.equal(preset.requiresReference,false);
 assert.equal(isMaterialPreset('chaipian-remake'),true);
 assert.equal(isMaterialPreset('talkcraft-complete'),false);
 assert.deepEqual(flowFor({preset:'chaipian-remake'}),['plan','production']);
});
test('内置适配器不依赖外部 Skill 目录，任务书不要求 SKILL.md',async()=>{
 const adapter=new MaterialCreateAdapter();
 assert.equal(adapter.id,'material-create');
 assert.deepEqual(await adapter.readDirs(),[]);
 const report=await planCapabilities({presetId:'chaipian-remake',skills:{'material-create':adapter}});
 assert.equal(report.available,true,JSON.stringify(report.checks));
 assert.ok(report.checks.every(c=>!c.id.startsWith('capability:')));
 const planPrompt=await adapter.prepareTask({id:'j1',stage:'plan',brief:'做一支素材视频',preset:'chaipian-remake',aspect:'16:9',renderTarget:'nmt'});
 assert.doesNotMatch(planPrompt,/SKILL\.md/);
 assert.match(planPrompt,/creative-plan\.json/);
 assert.match(planPrompt,/creative-script\.json/);
 assert.match(planPrompt,/studio-artifacts\.json/);
 assert.match(planPrompt,/renderAt/);
 assert.match(planPrompt,/不要.*暂停|不要使用交互协议/);
 const updatePrompt=await adapter.prepareTask({id:'j2',stage:'draft-update',brief:'改第二镜',preset:'chaipian-remake',renderTarget:'nmt',feedback:[{stage:'plan',text:'第二镜换个颜色'}]});
 assert.match(updatePrompt,/局部|只修改/);
});
```
Update `test/remake.test.mjs` preset test to new expectations (title 素材创作, skillId material-create, builtin, renderTarget, requires) and remove old Talkcraft guidance assertions; existing project-creation tests in that file use a fixture `video-talkcraft` skill and config — update `setup` config skill id to `'material-create'` only after Task 4 removes the old material paths; until then keep old tests passing by leaving `setup` configs as-is where they test reference snapshots (they pass explicit `config` with `video-talkcraft`), and change only the preset assertion test.

- [ ] **Step 2: Run tests to see them fail**

Run: `node --test test/material.test.mjs test/remake.test.mjs`
Expected: FAIL `isMaterialPreset` not exported / preset fields missing.

- [ ] **Step 3: Implement**

- `presets.ts`: extend `PresetDefinition` with `builtin?: boolean; renderTarget?: 'nmt';`; export `isMaterialPreset`; replace the `chaipian-remake` entry with the spec's title/description/guidance (guidance bullets must cover: 参考可选、完整初稿一次完成、HTML/NMT 唯一路径、每帧一次截图、优先复用音效缓存、不改写外部 Skill 指南、问题清单). Keep `styleLibrary: null`, `nativeEditor: 'generic'`.
- `material.ts`: `MaterialCreateAdapter` with `id='material-create'`. `describe()` returns a manifest without reading disk (`root: 'builtin:material-create'`, `version: '1'`, capabilities `workflow/visual_design/storyboard/asset_guidance/sound_design` all `available: true, sources: ['platform:builtin']`). `check()` checks `ffmpeg -version`, `ffprobe -version`, `python3 --version`, browser executable via `browserPath()` existence; optional notes for missing sound tools via `readFile(config/sound-tools.json)` root existence — never fail hard, return `{id, stages:['plan','production'], path:'builtin', notes}`. `prepareTask(task)` returns a platform prompt (no Skill method) containing: stage boundary, files contract (`creative-plan.json`, `creative-script.json`, `storyboard.json`, `studio-artifacts.json` NMT index with per-scene `entry`, `sound-plan.json`, `audio/sfx-index.json`, `draft-issues.json`, `reference-analysis.json` when reference exists), NMT HTML protocol (`ready`, `renderAt(t)`, `CUES`, deterministic, no external URLs, per-scene entries), sound tool registry note (read `skills_producer/context/sound-tools.json`, reuse `sound-library.json` / `audio/sfx-index.json` first), interaction protocol, and explicit「不要暂停等待确认；缺失写进 issues/needs」. `prepareResumeTask` = same +「继续当前项目会话；只修改受影响内容」. `validatePlan`/`validateOutput` delegate to shared `validatePlan`/`validateArtifact`.
- `capability-planner.ts`: when `preset.builtin`, check `skill` presence and call its `check()`; push a single `{id:'builtin', ok:true, detail:'平台内置流程'}` plus optional tool notes; skip `preset.requires` capability checks.
- `config/adapters.json`: add `{"id":"material-create","module":"../apps/server/src/skills/material.ts","export":"MaterialCreateAdapter"}` to skills.

- [ ] **Step 4: Run tests**

Run: `node --test test/material.test.mjs test/flow.test.mjs test/remake.test.mjs test/capabilities.test.mjs`
Expected: PASS (after updating removed assertions).

- [ ] **Step 5: Commit**

```bash
git add apps/server/src/skills/presets.ts apps/server/src/skills/material.ts apps/server/src/skills/capability-planner.ts config/adapters.json test/material.test.mjs test/remake.test.mjs
git commit -m "feat: built-in material-create preset and adapter"
```

---

### Task 2: Direct reference video upload + project creation

**Files:**
- Modify: `apps/server/src/routes/create-project.ts`
- Modify: `apps/server/src/workflow/project-ops.ts` (`create` around lines 82–162)
- Test: `test/material-reference.test.mjs` (new)

**Interfaces:**
- `createProjectInput` accepts `input.referenceVideoId` (a breakdown record id) and sets `input.referenceSource = {id, title, videoFile, subtitleFile, videoInfo}`; rejects if record missing or has no `videoFile`; rejects if both `referenceSource` and `referenceBreakdownId` given (client sends only one).
- `create()` copies `referenceSource` (plain object) to `project.referenceSource` and `referenceBreakdown` as before; if `preset.renderTarget === 'nmt'` and no `template.renderTarget`, set `template = {...(template||{}), renderTarget: 'nmt'}` and `project.template = template`.

- [ ] **Step 1: Write the failing test** in `test/material-reference.test.mjs`

```js
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createProjectInput} from '../apps/server/src/routes/create-project.ts';
import {Store} from '../apps/server/src/database/store.ts';
import {Workflow} from '../apps/server/src/workflow/machine.ts';

test('素材创作可上传参考视频：创建时冻结来源，预设固定 NMT 渲染目标',async t=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),'mat-ref-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const uploads=path.join(dir,'uploads');const assetFile=path.join(uploads,'clip/img.png');await mkdir(path.dirname(assetFile),{recursive:true});await writeFile(assetFile,'png');
 const breakdown={read:async(id)=>({id,title:'参考片',stage:'uploaded',videoFile:'原片.mp4',subtitleFile:'原字幕.srt',videoInfo:{width:1080,height:1920,aspect:'9:16'}})};
 const input=await createProjectInput({input:{preset:'chaipian-remake',assets:[{name:'img.png',relativePath:'clip/img.png',path:assetFile}],referenceVideoId:'ref-12345678'},uploadsRoot:uploads,presets:{'chaipian-remake':{id:'chaipian-remake'}},skills:{},breakdown});
 assert.equal(input.referenceSource.id,'ref-12345678');
 assert.equal(input.referenceSource.videoFile,'原片.mp4');
 await assert.rejects(()=>createProjectInput({input:{preset:'chaipian-remake',assets:[],referenceVideoId:'missing'},uploadsRoot:uploads,presets:{'chaipian-remake':{id:'chaipian-remake'}},skills:{},breakdown:{read:async()=>{throw new Error('拆片记录不存在')}}}),/拆片记录不存在/);
 const store=new Store(path.join(dir,'data'));t.after(()=>store.db.close());
 const w=new Workflow({store,root:path.join(dir,'projects'),uploadsRoot:uploads,agents:{},skills:{material:{id:'material-create',check:async()=>{},prepareTask:async()=>'',validateOutput:a=>a,validatePlan:p=>p}},artifacts:{},renderer:{}});
 const config=Object.fromEntries(['plan','production'].map(s=>[s,{agent:'a',skill:'material-create',artifact:'talkcraft-artifacts'}]));
 await assert.rejects(()=>Promise.resolve(w.create({title:'x',brief:'y',preset:'chaipian-remake',config,assets:[{name:'img.png',relativePath:'clip/img.png',path:assetFile}],referenceSource:{id:'r',videoFile:'原片.mp4'}})),/未知执行器|注册/);
 const p=w.create({title:'x',brief:'y',preset:'chaipian-remake',config:{plan:{...config.plan,agent:'replacement'},production:{...config.production,agent:'replacement'}},template:{renderTarget:'nmt'}});
 assert.equal(p.referenceSource??null,null);
});
```
(Simplify the workflow part: register a fake agent in the Workflow constructor so `w.create` succeeds; assert `project.template.renderTarget === 'nmt'` even when input had no template, and `project.referenceSource` is stored.)

- [ ] **Step 2: Run test → FAIL** (`referenceSource` missing / no template renderTarget).

- [ ] **Step 3: Implement** in `create-project.ts`: after breakdown snapshot handling, handle `referenceVideoId`:
```ts
if(input.referenceVideoId){
 const record=await breakdown.read(String(input.referenceVideoId));
 if(!record?.videoFile)throw new Error('参考视频尚未上传完成');
 input.referenceSource={id:String(record.id||input.referenceVideoId),title:String(record.title||'参考视频'),videoFile:record.videoFile,subtitleFile:record.subtitleFile||null,videoInfo:record.videoInfo||null};
} else if(input.referenceSource){ throw new Error('参考视频必须通过拆片上传记录选择'); }
```
In `project-ops.ts create()`: read `referenceSource` similarly, validate `typeof referenceSource.videoFile==='string'`, add to saved project `referenceSource: referenceSource||null`, and after template computation, if `preset?.renderTarget==='nmt'` set `template={...(template||{}),renderTarget:'nmt'}`.

- [ ] **Step 4: Run test → PASS**.

- [ ] **Step 5: Commit** `git add -A && git commit -m "feat: upload reference video directly in material creation"`.

---

### Task 3: Deterministic reference preprocessing + context injection

**Files:**
- Create: `apps/server/src/breakdown/study.ts`
- Modify: `apps/server/src/workflow/creative-stage.ts` (inject before agent when material preset)
- Test: `test/material-study.test.mjs` (new)

**Interfaces:**
- `runReferenceStudy({dir, videoFile, subtitleFile, skillRoot, runCommand, onLog}): Promise<{meta, cuts, transcript, frames: string[], warnings: string[]}>` — runs `python3 <skillRoot>/scripts/{transcribe,cuts,frames,sheet}.py` in `dir` only when outputs are missing; missing whisper is a warning and empty `逐字稿.json`; never runs the Agent and never writes outside `dir`.
- `injectReferenceStudy(cwd, study): Promise<string|null>` writes `skills_producer/context/reference/{meta.json,cuts.json,transcript.json,frames/...}` (copies `frames/` from the breakdown dir; frames are research only) and returns the dir.
- `prepareProjectReference({project, breakdown, cwd, runCommand, onLog})` in the same module: if `project.referenceSource` → `const record=await breakdown.read(id)` and run/inject study; if `hasReferenceBreakdown(project.referenceBreakdown)` → existing `injectReferenceBreakdown`. Returns `{injected:boolean; studyPath?:string}`.

- [ ] **Step 1: Write failing test** `test/material-study.test.mjs` using a fake `runCommand` that writes `逐字稿.json` / `切点.txt` / `frames/镜001-a.jpg` / `镜头表.json` / `总览-01.jpg` (mirror `test/breakdown.test.mjs` setup). Assert `runReferenceStudy` calls scripts in order `transcribe.py,cuts.py,frames.py,sheet.py`, missing whisper warns and writes `[]`, and `injectReferenceStudy` writes `meta.json` containing `视频: 原片.mp4`, `cuts.json`, `transcript.json`, copies frame files into `skills_producer/context/reference/frames/` and does not copy `原片.mp4`.
- [ ] **Step 2: Run → FAIL**.
- [ ] **Step 3: Implement `study.ts`** (reuse same script args as `BreakdownService.run`: transcribe `--srt 原字幕.srt -o 逐字稿.json` or `原片.mp4 -o 逐字稿.json` optional; cuts `原片.mp4`; frames `原片.mp4`; sheet `镜头表.json`; read `镜头表.json` → `transcript`/`cuts`; `meta = {title, videoFile, subtitleFile, ...videoInfo, durationSeconds?}`). In `creative-stage.ts`, before building prompt and only for `isMaterialPreset(project.preset)`, call `prepareProjectReference` with `ctx.breakdown` (pass `breakdown` into `Workflow` constructor in `index.ts` and `machine.ts`) and append a short note to the prompt when injected. Existing `validateReferenceShifts` only applies to non-material presets: change condition to `hasReferenceBreakdown(...) && !isMaterialPreset(project.preset)`; `referenceBreakdownNote` likewise only for non-material (material prompt mentions reference context via its own short note).
- [ ] **Step 4: Run test → PASS**; also run `node --test test/remake.test.mjs` (non-material reference tests still pass).
- [ ] **Step 5: Commit**.

---

### Task 4: Material plan stage — full draft in one pass

**Files:**
- Create: `apps/server/src/material/draft.ts` (draft finishing: contract validation, partial preview render, issue list, snapshot, revision)
- Create: `apps/server/src/material/quality.ts` (material render options)
- Modify: `apps/server/src/workflow/creative-stage.ts` (branch at top of `runCreativeStage` when `isMaterialPreset(project.preset)`: call `runMaterialStage`)
- Modify: `apps/server/src/runtime-workspace.ts`? no. Modify `apps/server/src/workflow/machine.ts` / `index.ts` to pass `breakdown` and material renderer helper.
- Test: `test/material-draft.test.mjs` (new)

**Interfaces:**
- `materialQuality(project): 'final'|'preview'` in `material/quality.ts`: `'final'` when `isMaterialPreset(project.preset)` (used by plan finisher, draft-update, production, preview-refresh, export, renderScene); used by Task 6 call sites.
- `validateHtmlDraft(cwd, artifact, manifest): string[]` — returns warnings when: index engine !== 'nmt'; any scene lacks `nmt.scenes[scene.id].entry`; `nmt.motionBlurSamples > 1`; storyboard scene ids differ from nmt scene ids. (returns problems, not throws, so review opens).
- `finishMaterialDraft({ctx, project, projectDir, cwd, job, onLog}): Promise<void>` for stage `'plan'` or `'draft-update'`:
  - collect via `IndexedArtifactAdapter.collect(cwd,'production')` (must be nmt; on failure record issue `draft.artifactError` and still open plan review with empty preview)
  - validate `creative-plan.json` (validateCreativePlan fallback like existing plan branch), `creative-script.json` (ingest), storyboard warnings
  - render preview with `ctx.renderer.render(cwd, artifact, path.join(projectDir,'previews',job.id+'.mp4'), 'final', {manifest, allowPartial:true, forceSingleSample:true, onLog})`; copy to `.studio-render/preview.mp4`; on partial record `failedScenes`
  - refresh per-scene snapshot `draft.sceneSnapshots: Record<sceneId,{sceneHash,entryHash}>` using `hash(scene)` + `hash({entry, dependencies file hashes})`
  - build issues array: platform warnings + `draft-issues.json` items + render failures + html contract problems + narration gap (when no common audio asset and no `understanding.narrationAsset`, add `{kind:'voiceover',message:'未提供配音：初稿无口播，需补充配音音频后更新'}`)
  - sound summary via `readSfxIndex(cwd)` (Task 7; Task 4 can call helper returning null when module missing? No — implement minimal stub in Task 7 first? Ordering: Task 7 SFX before Task 4? Keep Task 4 reading `audio/sfx-index.json` JSON directly)
  - write `project.revisions.plan = {plan, script, artifact, artifactManifest, artifactAdapterId, cwd, jobId: job.id, hash: hash({plan, script, artifactManifestHash, artifact}), draft:{preview:'previews/'+job.id+'.mp4', playerUrl:'/player/'+project.id+'/'+job.id+'/index.html', issues, failedScenes, sceneSnapshots, renderedAt}, createdAt}` and forward script to `ctx.persistScript` if present
  - if previous plan was approved or downstream production exists: invalidate approvals and archive/delete downstream revisions (same as `ingestStagePlan` behavior), set status `PLAN_REVIEW`, `ctx.openCheckpoint(project,'plan')`
- Agent execution: reuse `creative-stage`'s message/session/prompt mechanics extracted to helper `runMaterialAgent({ctx,project,job,cwd,projectDir,onLog})` in `material/agent.ts` (calls `nmt` kinds, reads `skills_producer/context/task.json`, `resumeFromJobId` session handling identical to existing code, never pauses on interactions for plan/draft-update — records interaction in issues instead of `pauseForInteraction`).

- [ ] **Step 1: Write failing test** `test/material-draft.test.mjs`:
  - setup: temporary project with fake agent that on `plan` writes valid `creative-plan.json`, `creative-script.json`, `storyboard.json` (`fps:12,width:320,height:180, scenes s1/s2`), `s1.html`/`s2.html` (fixture from `test/fixtures/html-film.mjs`-style but 12fps), `studio-artifacts.json` nmt index, `sound-plan.json` empty, `draft-issues.json` `{issues:[{kind:'asset',sceneId:'s2',message:'缺一张图'}]}`; fake renderer that records `quality`, `allowPartial`, `forceSingleSample` and writes a preview file.
  - run `w.start(p.id); await w.tick(); await w.tick();` (analysis + plan)
  - assert status `PLAN_REVIEW`, `revisions.plan.draft.issues` includes the agent issue and playerUrl; renderer called with `quality:'final'`, `allowPartial:true`, `forceSingleSample:true`; no pending interactions; `sources` test: prompt passed to agent contains no `SKILL.md` and contains `不要暂停`.
  - another case: renderer throws `Object.assign(new Error('HTML 缺少确定性 renderAt(t)'),{failedScenes:['s2']})` — assert status still `PLAN_REVIEW`, `draft.failedScenes=['s2']`, issues contain the error; `w.approve(id,'plan',hash)` throws `/未成功渲染.*s1|s2/` unless `options.confirmRenderIssues===true`; with confirm passes.
  - another case: no audio assets + plan without narrationAsset → issues has `kind:'voiceover'`; `artifact.requireAudio===false`.
- [ ] **Step 2: Run → FAIL**.
- [ ] **Step 3: Implement** `material/quality.ts`, `material/agent.ts`, `material/draft.ts`; in `creative-stage.ts` first lines (before every gate in `runCreativeStage`):
```ts
if(isMaterialPreset(project.preset))return runMaterialStage(ctx,project,job,projectDir,cwd,metaDir,onLog);
```
`runMaterialStage` accepts stage 'plan' → `runMaterialAgent` + `finishMaterialDraft`; 'draft-update' → where `job.feedbackItem` etc.; 'production' → Task 9 hook. For Task 4, handle only 'plan'; for draft-update/production fall back later. `approve()` in project-ops for material plan: require `options.confirmRenderIssues===true` when `revision.draft.failedScenes?.length`.
- [ ] **Step 4: Run test → PASS**. Also run `node --test test/remake.test.mjs` to see old tests with fixture config (they use `preset:'chaipian-remake'` + configured `video-talkcraft` skill; they'll now take material path because preset is builtin — update those old tests to use a non-material preset for snapshot tests or adapt; list exactly: tests in `remake.test.mjs` that create projects with `preset:'chaipian-remake'` must either pass `preset:'custom'` or be rewritten in Task 11).
- [ ] **Step 5: Commit**.

---

### Task 5: NMT renderer — partial preview, single-sample guard, scene cache helpers

**Files:**
- Modify: `apps/renderer/src/nmt.ts`
- Modify: `apps/server/src/artifacts/renderer.ts`
- Test: `test/nmt-material.test.mjs` (new)

**Interfaces:**
- `renderHtml({..., partial?: boolean, forceSingleSample?: boolean, onlyScenes?: string[]})`:
  - `forceSingleSample` → `samples = 1` ignoring `spec.motionBlurSamples`.
  - when `partial` and a scene fails during page load/render: record `failed.push({sceneId, error})`, close page, continue to next scene; if zero clips rendered, still throw; otherwise concat only successful clips and return `{..., partial:true, failedScenes: failed.map(f=>f.sceneId), renderErrors: failed}`.
  - `onlyScenes` restricts scene loop to listed ids (used by backend "continue failed scenes" and by partial fix).
- `RemotionRenderer.render(cwd, artifact, output, quality, options)` forwards `partial`, `forceSingleSample`, `onlyScenes` to `renderHtml` when `a.renderEngine==='nmt'||a.nmt` and skips the Remotion fallback when `options.partial` is set and some clips rendered (return `result`), throwing only if nothing rendered.
- Export `sceneCacheKeyFromDisk`? No — script snapshot uses `sceneSnapshot` helper in `apps/server/src/artifacts/nmt-cache.ts`:
  - `sceneContentHashes(cwd, artifact): Promise<Record<string,string>>` — for each scene compute `hash({scene, entry, dependencies: [entry, ...nmt.dependencies, ...nmt.scenes[id].dependencies].sort().map(file=>({file, sha256: fileHash(safeFile(cwd,file))}))})`.
  - `changedMaterialScenes(previousHashes, currentHashes): string[]` — ids added/removed/changed.

- [ ] **Step 1: Write failing test** `test/nmt-material.test.mjs` (real Chrome if `browserPath()` exists; else skip with `t.skip`, mirroring `nmt-render.test.mjs` browser guard):
  - fixture two scenes (`s1` good, `s2` has `throw new Error('boom')` in script); `renderHtml({cwd, artifact:a, output, quality:'final', partial:true, forceSingleSample:true})` → `result.partial===true`, `result.failedScenes` deepEqual `['s2']`, `result.captures===8`, output exists and ffprobe duration ≈ 8/12s.
  - fixture `motionBlurSamples:4` on artifact with `forceSingleSample:true` → `captures === totalFrames` (not 4×).
  - `sceneContentHashes`: change `s2.html` → only `s2` hash changes; add dependency → that scene changes.
- [ ] **Step 2: Run → FAIL**.
- [ ] **Step 3: Implement** in `nmt.ts`: change loop to `for(const scene of scenes)` with per-scene `try/catch` when `partial`; wrap page creation/seek in try, push failure, `continue`, keep `clips`. In concat/subtitle final output when partial: duration is from rendered scenes only (concat handles it); `muxAudio` use rendered scenes' frames. Pass `quality` as given (no change to CRF mapping). In `renderer.ts` pass options through; implement `nmt-cache.ts`.
- [ ] **Step 4: Run tests → PASS** (`node --test test/nmt-material.test.mjs test/nmt-render.test.mjs`).
- [ ] **Step 5: Commit**.

---

### Task 6: Material preset render quality scope (draft/production/export/review all `final`)

**Files:**
- Modify: `apps/server/src/artifacts/renderer.ts` (helper `qualityFor(artifact/options)`? Better: call sites pass quality)
- Modify: `apps/server/src/workflow/stage-handlers.ts` (`runPreviewRefreshStage`, `runExportStage`), `apps/server/src/workflow/creative-stage.ts` export of `materialQuality`, `apps/server/src/workflow/review-repair.ts` (`renderScene` quality), `apps/server/src/artifacts/renderer.ts` `renderScene`
- Test: `test/material-quality.test.mjs` (new)

**Interfaces:**
- `materialQuality(project): 'final'|'preview'` in `material/quality.ts`: material preset → `'final'`, else passed-in default.
- `renderPreviewRefresh` stage for material: call renderer with quality `'final'` and `forceSingleSample:true`.
- `runExportStage`: for material projects quality `'final'`, render options `{manifest: revision.artifactManifest, onLog, signal, forceSingleSample:true}`.
- `renderScene(cwd, artifact, output, {sceneId, quality})`: in `renderer.ts` for nmt pass `forceSingleSample:true` only when `artifact.materialPreset===true`? Simpler: pass `quality:'final'` from `review-repair.ts` when `isMaterialPreset(project.preset)` and add optional `forceSingleSample` forwarded from `renderScene` options.

- [ ] **Step 1: Write failing test** asserting:
  - with a workflow project using material preset (`preset:'chaipian-remake'`, fake renderer), `runPreviewRefreshStage`/`refreshPreview` enqueues preview-refresh and fake renderer sees `quality==='final'` and `forceSingleSample:true`;
  - after delivery approve, export job calls fake renderer with `quality==='final'` and `forceSingleSample:true`;
  - review-repair `renderScene` on material project calls fake renderer `renderScene` with `quality:'final'` and `forceSingleSample:true`;
  - an `onetake-complete` / standard project still calls with `'preview'` (unchanged).
- [ ] **Step 2: Run → FAIL**.
- [ ] **Step 3: Implement** pass-through in each call site guarded by `isMaterialPreset(project.preset)`.
- [ ] **Step 4: Run test → PASS**; run `node --test test/remake.test.mjs test/flow.test.mjs test/onetake.test.mjs`.
- [ ] **Step 5: Commit**.

---

### Task 7: `draft-update` stage and modification routing

**Files:**
- Modify: `apps/server/src/workflow/creative-stage.ts` (dispatch stage `'draft-update'` to `runMaterialDraftUpdate`)
- Modify: `apps/server/src/workflow/project-ops.ts` (`postScriptParagraph`, `postMessage`, `revise`, `replan`, new `submitDraftFeedback`, `editScript`/`script/save`)
- Modify: `apps/server/src/routes/projects.ts` (route `script/save` for material; `draft/feedback` action; keep `script/paragraph`, `conversation/message`)
- Modify: `apps/server/src/workflow/transitions.ts` (`statusForStage['draft-update']='PRODUCTION'`, `reviewForStage['draft-update']='PLAN_REVIEW'`)
- Modify: `apps/server/src/workflow/job-runner.ts`? Not needed if creative-stage handles it; ensure `project.config['draft-update']` not required (use `project.config.plan`).
- Create: `apps/server/src/material/update.ts` (`runMaterialDraftUpdate`)
- Test: `test/material-update.test.mjs` (new)

**Interfaces:**
- `submitDraftFeedback(ctx, id, {text, sceneId?})` (project-ops): requires material preset and status `PLAN_REVIEW`; stores `project.feedback.push({stage:'plan', text, sceneId||null, at, draft:true })`; enqueues job `'draft-update'` with `{feedbackId/feedback text, sceneId, previousStatus}`; returns job.
- Routing rules for material preset:
  - `postScriptParagraph`: instead of enqueueing `conversation`, enqueue `'draft-update'` with `{scriptParagraph:{index,paragraphId,sceneId,instruction}, targetParagraph...}` — still record message.
  - `postMessage`: enqueue `'draft-update'` instead of `conversation`.
  - `revise(plan)` while `PLAN_REVIEW`: for material → enqueue `'draft-update'` (not full plan rebuild); `revise(stage production/storyboard)` for material → normal `revise` behavior but routed to `draft-update` for plan? Spec says plan/draft review feedback + approve-stage revise route to draft-update; `DELIVERY_REVIEW` notes stay `review-repair` (Task 11). So material & status `PLAN_REVIEW`: all revise → draft-update; `replan` stays full plan run.
  - Direct `script/save`: `editScript` for material after persisting enqueues `draft-update` with `{scriptEdited:true}` when no job running (if job running, keep existing error).
- `runMaterialDraftUpdate`: executes a material Agent task (`stage:'draft-update'`) with prompt including feedback/script paragraph/edited script change; session resumes `project.agentSession`; after agent: `ingestStageScript`, then `finishMaterialDraft` with `changedSceneIds` computed by comparing `revisions.plan.draft.sceneSnapshots` to current `sceneContentHashes`; render preview with `onlyScenes: changedSceneIds`? No — preview needs full concat; render with `partial:true, forceSingleSample:true` and existing cache makes unchanged scenes 0 captures; update snapshot; update SFX for changed scenes only (Task 8 `syncSoundForScenes`); invalidate approvals + downstream; set `PLAN_REVIEW`, open `plan` checkpoint. Feedback entry marked applied (`feedback[last].appliedAt`).

- [ ] **Step 1: Write failing test**:
  - set up project at `PLAN_REVIEW` via Task 4 fixture (plan agent + fake renderer recording `{captures, reusedScenes, renderedScenes}` keyed by artifact cache; use fake renderer that returns based on changed scenes: simplest fake renderer with `render` returning `{reusedScenes, renderedScenes}` based on changed artifact hash stored in project).
  - submit script paragraph via `w.postScriptParagraph(id,{index:0,instruction:'改第一段'})` → job stage `'draft-update'`; agent called with `task.stage==='draft-update'` and prompt contains instruction; agent modifies `s1.html` only; after tick: status `PLAN_REVIEW`, `revisions.plan.draft.issues` refreshed; renderer called with `quality:'final','partial':true,forceSingleSample:true`; sound update function receives `changedSceneIds` `['s1']` (inject via project artifact/ctx mock or check `.studio/draft-update.json` log written with changedSceneIds).
  - approve plan then `w.submitDraftFeedback(id,{text:'第二镜换色',sceneId:'s2'})` → job `'draft-update'`, plan approval invalidated (`checkpoints.plan.status==='pending'`), status `PLAN_REVIEW`.
  - `w.revise(id,'plan','整体重写')` at PLAN_REVIEW → job `'draft-update'` not `'plan'`.
  - `w.replan(id,'完全重做')` → job `'plan'`.
  - `w.editScript(id, script2)` → enqueues `'draft-update'` (or reject if busy).
- [ ] **Step 2: Run → FAIL**.
- [ ] **Step 3: Implement** `material/update.ts`; hook routing in project-ops & routes (`case 'draft/feedback': result=workflow.submitDraftFeedback(id,input)`); transitions entries; `creative-stage.ts` dispatch.
- [ ] **Step 4: Run test → PASS**; run `node --test test/creative-script.test.mjs test/workflow.test.mjs`.
- [ ] **Step 5: Commit**.

---

### Task 8: Project SFX cache (shared assets vs scene instances)

**Files:**
- Create: `apps/server/src/material/sfx.ts`
- Modify: `apps/server/src/skills/sound-events.ts` (resolve cues from `sfxId` / `audio/sfx-index.json`, keep `changedSceneIds` semantics)
- Modify: `apps/server/src/routes/projects.ts` (`GET /api/projects/:id/sfx`, `POST .../sfx/replace`, `POST .../sfx/cue`)
- Modify: `apps/web/src/components/...` later Task 10.
- Test: `test/material-sfx.test.mjs` (new)

**Interfaces:**
- Index file `audio/sfx-index.json`:
```json
{"schemaVersion":1,"assets":{"<sfxId>":{"id":"sfx-xxxx","file":"audio/sfx/<sha8>.wav","title":"...","description":"","tags":[],"durationSeconds":1.2,"sha256":"...","source":{"kind":"library|generated|user","tool":"lumina-sfx","version":"","command":"","parameters":{},"url":"","author":"","license":"","licenseNote":""},"createdAt":"..."}}}
```
- `readSfxIndex(cwd): Promise<SfxIndex|null>`
- `resolveSfx({cwd, library, request:{description,tags,sceneId,eventId,role}}): Promise<{sfxId, reused:boolean, candidates:any[]}>` — searches project `audio/sfx-index.json` (by description/tags substring) then `library.list({kind:'sfx'|'audio'})` (by title/description/tags) ; if hit: copy library file to `audio/sfx/<sha>.ext` if not present, add index entry with source `{kind:'library', id, license, url}` and return; if no hit leaves placeholder `{sfxId:null,reused:false,candidates}` (agent/tool will generate and call `registerSfx`).
- `registerSfx({cwd,file,meta}): Promise<sfxId>` — copies/uses file under `audio/sfx/<sha>.<ext>`, dedupes by sha256 (same sha → same sfxId), records source/license/tool params, optional `library` ingest into shared library (`library.ingestFile` kind `sfx`) with metadata `sound:{...}`.
- `setCueInstance({cwd,sceneId,eventId,sfxId,patch})` updates only matching cue in `audio/sfx-cues.json`/`sound-plan.json` (frame/offset/gain/duration).
- `replaceSfxAsset({cwd, oldSfxId, file, meta, confirm}): Promise<{affected:Array<{sceneId,eventId}>}>` — returns affected instances; without `confirm:true` does not switch references, only lists them; with confirm adds new `sfxId`, rewrites references in cues for affected instances, keeps old asset file until unreferenced.
- `syncMaterialSound({cwd, artifact, changedSceneIds, library}): Promise<{events, warnings}>` — runs after rendering: reads `sound-plan.json`/`audio/sfx-cues.json`, keeps unchanged scene cues untouched, validates files exist in `audio/sfx/`, writes `.runtime/sound/sfx-cues.json`. Renderer mix already uses `prepareSoundEvents`.
- API: `GET /api/projects/:id/sfx` → `{assets: Object.values(index.assets).map(a=>({...a,fileUrl:'/project-sfx/'+project.id+'/'+encodeURIComponent(a.id)})), instances: cues grouped by sceneId}`; `GET /project-sfx/:project/:sfxId` serves audio file; `POST /api/projects/:id/sfx/replace {sfxId,libraryAssetId?,confirm?}`; `POST /api/projects/:id/sfx/cue {sceneId,eventId,sfxId?,gainDb?,sourceOffsetSeconds?,durationFrames?}` — cue edit invalidates approvals only if project approved (mark plan/delivery pending, status PLAN_REVIEW or DELIVERY_REVIEW based on stage? For material, edits while PLAN_REVIEW update revision hash without invalidation; after approval invalidate and set PLAN_REVIEW).

- [ ] **Step 1: Write failing test** `test/material-sfx.test.mjs`:
  - create temp cwd, write two dummy wav files (different bytes), `registerSfx` twice same content → one asset entry and same id; register second → two entries; write `sound-plan.json` with two scenes referencing same `sfxId` → assert shared file single, two instances; `setCueInstance` scene `s1` gain → `s2` instance unchanged; `replaceSfxAsset` without confirm returns affected `[s1,s2]` and references unchanged; with confirm switches both, old file still exists; `resolveSfx` with library stub containing matching sfx returns `reused:true` and copies file into `audio/sfx/`; `syncMaterialSound` with `changedSceneIds:['s1']` keeps `s2` cue identical object.
  - API route test: build minimal route invocation like other route tests if pattern exists (else test pure functions + direct `libraryRoutes` style; acceptable to test handlers via fake req/res).
- [ ] **Step 2: Run → FAIL**.
- [ ] **Step 3: Implement** `material/sfx.ts`, extend `sound-events.ts` resolution to accept file as relative to `cwd` (already `safeFile`) and not require file in `sound-plan` when `sfxId` resolves via index (set `cue.file = asset.file`); add routes in `projects.ts` and `index.ts` `/project-sfx/` serve.
- [ ] **Step 4: Run test → PASS**; run `node --test test/sound-tools.test.mjs test/nmt-render.test.mjs`.
- [ ] **Step 5: Commit**.

---

### Task 9: Material `production` stage — render from cache then earshot on actual mix, deterministic QA

**Files:**
- Modify: `apps/server/src/material/draft.ts` (add `runMaterialProduction`)
- Modify: `apps/server/src/workflow/creative-stage.ts` (branch `stage==='production'` for material)
- Create: `apps/server/src/material/qa.ts`
- Test: `test/material-production.test.mjs` (new)

**Interfaces:**
- `runMaterialQa({cwd, artifact, previewFile, sfxFile?, reportFile?}): Promise<QaReport>` where
```ts
interface QaReport { generatedAt:string; items:Array<{id:string;status:'passed'|'warning'|'not_checked';detail:string;evidence?:string}> }
```
  checks: `av-sync`(only if narrationAsset or voice audio present; checks start-end alignment from `sound-plan`/`sfx-cues` frame within scene + subtitle cues, else `not_checked` with reason), `subtitles`(if artifact.scenes narrations and subtitles present compare timing bounds; no subtitle data → `not_checked`), `sfx-files`(each resolved cue file exists under cwd; none → `not_checked`), `sfx-sync`(each cue frame within its scene start..end; if none `not_checked`), `sfx-review`(from `audio/sound-review.json` produced by earshot on actual mix: requires `reviewedFile` sha256 equal current mixed audio file sha; else `not_checked`), plus reuse `runVisualQa` results into `visual` item.
- `runMaterialProduction({ctx, project, job, projectDir, cwd, onLog})`:
  1. collect artifact (nmt), validate contract; render full preview with `quality:'final', partial:false, forceSingleSample:true` (reuses scene cache from plan) into `.studio-render/preview.mp4`; copy to `previews/<job.id>.mp4`; extract mixed audio reference file `.studio-render/preview-audio.wav` (or m4a) for earshot; write `audio/mix-manifest.json {file, sha256, at}`.
  2. run material agent task stage `production` with session resume; prompt asks: read `skills_producer/context/sound-tools.json`, run earshot against the actual mixed preview (file path), write `audio/sound-review.json` including `reviewedFile` relative path + `reviewedSha256`; fix cues by calling `POST /sfx/cue`-equivalent or editing `sound-plan.json`/`audio/sfx-cues.json`; if audio changes, platform re-mixes affected scenes only (call renderer render again with `partial:true`/cache + `syncMaterialSound` changed scenes from agent report `changedSceneIds` in `draft-update-report.json`).
  3. write qa report via `runMaterialQa` to `projectDir/qa-report.json`; attach to `revisions.production = {artifactManifest, artifact, cwd, jobId, hash, draft:{qa: report, preview}}`, open `delivery` checkpoint, status `DELIVERY_REVIEW`.
- if agent is unavailable / fails: record issue `{kind:'sound-review', status:'not_checked'}` and continue with deterministic QA; never mark earshot passed.

- [ ] **Step 1: Write failing test**:
  - workflow test with material project reaching `PLAN_REVIEW`, approve plan (fake renderer returns preview + records render options), next tick production: fake agent for production writes `audio/sound-review.json` with `reviewedFile` pointing to mix-manifest file and matching sha (compute from fake renderer-written file) plus `{overall:'passed'}`; assert `revisions.production.draft.qa.items` contains `sfx-review` `passed`; fake renderer called with `quality:'final',forceSingleSample:true,partial:false`.
  - without `audio/sound-review.json` (no earshot): item `sfx-review` is `not_checked` (not passed); status still `DELIVERY_REVIEW`; approval of production allowed with confirm? Keep allowed but warnings visible.
  - no narration → `av-sync` is `not_checked`.
- [ ] **Step 2: Run → FAIL**.
- [ ] **Step 3: Implement** qa.ts + runMaterialProduction; ensure prompt says inspect actual mix file (sha) and not to claim passed when tool missing. Export stage already uses `quality:'final'` from Task 6 + NMT cache. Add confirm gate in approve for `not_checked`? Keep approval allowed (warnings shown), matching spec no silent pass.
- [ ] **Step 4: Run test → PASS**.
- [ ] **Step 5: Commit**.

---

### Task 10: Create page + material review UI

**Files:**
- Modify: `apps/web/src/pages/CreateProject.tsx`
- Modify: `apps/web/src/pages/CreativeAnalysis.tsx` (material draft review panel: preview video, HTML live player link, issues, sound list with audio preview, feedback box)
- Modify: `apps/web/src/api/client.ts` (add `uploadReferenceVideo` helper)
- Modify: `apps/web/src/style.css` (minimal classes)
- Test: build + typecheck (no browser unit tests in repo; verify compiled).

**Interfaces:**
- CreateProject when preset `builtin`:
  - hide 渲染方式 select; send `template: {...template, renderTarget: 'nmt'}` automatically (server also sets it).
  - reference section: radio options「不使用参考」「上传参考视频」「已有拆片」; when uploading video: upload file to `POST /api/breakdowns` create + `POST /api/breakdowns/:id/video` (and optional `/subtitle`) using new client helper; send `referenceVideoId` instead of `referenceBreakdownId`. Show filename, optional subtitle file input, and 画幅 auto from probed `videoInfo` if present (else keep current aspect selector).
  - text: title「素材创作」; no forcing `referenceMode` title suffix; brief placeholder「说说你想做什么、讲给谁、重点素材与节奏偏好（可选）」.
- CreativeAnalysis material branch (`project.preset==='chaipian-remake'` or `preset?.builtin`):
  - Show「初稿预览」section with `<video controls src={/media/${project.id}/${project.revisions.plan.jobId}}>` and link `<a href={draft.playerUrl}>打开 HTML 实时预览</a>`, `failedScenes` warning.
  - Show「问题清单」list (`draft.issues`: kind, sceneId, message; status indicators),「声音」list from `GET /api/projects/:id/sfx` with `<audio controls src={asset.fileUrl}>` and instances per scene.
  - Feedback form: textarea + optional scene select (from plan scenes) → `action('draft/feedback', {text, sceneId})`.
  - Approve button: when `draft.failedScenes?.length` require checkbox confirm `renderIssuesConfirmed` and pass `confirmRenderIssues:true`.
  - Keep script tab (CreativeScript) for paragraph edits.
- ProjectReview: for material preset at `DELIVERY_REVIEW`, show `revisions.production.draft.qa` report list (status chips passed/warning/not_checked).

- [ ] **Step 1: Implement UI changes.**
- [ ] **Step 2: Run `npm run build` and `npm run typecheck`** → PASS.
- [ ] **Step 3: Commit**.

---

### Task 11: Routing of delivery review notes, cleanup, and legacy tests

**Files:**
- Modify: `apps/server/src/workflow/review-notes.ts` (`dispatchReviewNote`: for material preset keep `review-repair`; ensure `refreshPreview` uses material quality Task 6)
- Modify: `apps/server/src/workflow/review-repair.ts` (prompt for nmt material: mention `audio/sfx-index.json`, cue edits only for the scene, keep other scenes)
- Modify: `test/remake.test.mjs` (update old preset assertions; tests that used `preset:'chaipian-remake'` with fixture talkcraft config should switch to `preset:'custom'` or a non-builtin preset while testing snapshot/alignment functions)
- Modify: `test/flow.test.mjs` (add material flow assertion), `test/style-library.test.mjs` (no change expected except title; verify)
- Test: `test/review-repair.test.mjs` (existing passes), plus add material delivery note test in `test/material-update.test.mjs` or new `test/material-review.test.mjs`.

**Interfaces:**
- `dispatchReviewNote` for material at `DELIVERY_REVIEW` uses `review-repair` with `reviewStage:'production'`, `reviewAgent` from config; renderScene called with quality `'final'` + `forceSingleSample:true` (Task 6). Plan not invalidated. (Verify existing code: `ctx.invalidate(project, stage)` where stage='production' invalidates production/delivery; status set `REVISION_REQUIRED` then after repair `DELIVERY_REVIEW`.) Add assertion for material.
- `replan` on material → full `plan` rebuild that resets snapshot and renders full preview again.
- `refreshPreview` for material works from `revisions.production` and plan.

- [ ] **Step 1: Write failing test** `test/material-review.test.mjs`: material project at `DELIVERY_REVIEW` (reuse fixture from material-production test); `createReviewNote` scene s2 + `dispatchReviewNote(noteId,'replacement')` → job stage `'review-repair'`, after tick status `DELIVERY_REVIEW`, `checkpoints.plan.status==='approved'` still approved, `checkpoints.delivery.status==='pending'`, fake `renderScene` got `quality:'final'`, `forceSingleSample:true`, `sceneId:'s2'`.
- [ ] **Step 2: Run → FAIL** (quality/options in review-repair renderScene call).
- [ ] **Step 3: Implement** options pass in `review-repair.ts` `renderScene` call; add material prompt lines; fix old tests in `remake.test.mjs`.
- [ ] **Step 4: Run `node --test test/material-*.test.mjs test/review-repair.test.mjs test/remake.test.mjs test/flow.test.mjs test/style-library.test.mjs` → PASS**.
- [ ] **Step 5: Commit**.

---

### Task 12: Docs + full verification

**Files:**
- Modify: `README.md` (preset list: 素材创作 built-in; workflow brief)
- Modify: `docs/material-creation-sound.md` (add new built-in flow paragraph + sfx shared/instance model + no-TTS note)
- Test: full `npm test`, `npm run build`, `npm run typecheck`.

- [ ] **Step 1: Update docs** (concise; reference spec).
- [ ] **Step 2: Run `npm test`** → all pass (report actual count; if any pre-existing unrelated failure, list it).
- [ ] **Step 3: Run `npm run build` and `npm run typecheck`** → PASS.
- [ ] **Step 4: Commit** `git add -A && git commit -m "docs: material creation built-in flow"`.

---

## Self-Review Notes

- Spec coverage: preset/adapter (T1), reference upload & study (T2–T3), one-pass draft + partial preview + issues + approval gate (T4), NMT partial/single-sample/cache (T5), unified final quality (T6), draft-update routing/local update (T7), SFX cache/instances/API (T8), production + earshot on actual mix + QA (T9), UI (T10), review-repair semantics + legacy tests (T11), docs/verification (T12).
- Type consistency: `finishMaterialDraft` used in T4/T7; `sceneContentHashes`/`changedMaterialScenes` T5→T7; `readSfxIndex`/`syncMaterialSound`/`replaceSfxAsset` T8→T4/T7; `materialQuality`/`isMaterialPreset` T1→T6.
- Left to implementer: exact prompt copy, CSS classes, file layouts inside `material/`.
