# onetake Skill 接入实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把 onetake 作为原生 Skill 接入平台：预设声明审核流程（方案 → 整片 → 成片），产物支持 `comp.html` 引擎并由 Skill 自带 `render.py` 渲染。

**Architecture:** 预设新增 `flow?: Stage[]`（缺省 `['plan','keyframes','storyboard','production']`），工作流按 flow 决定审批链、闸门、返修与作废范围；新增 `OnetakeAdapter`（继承 `NativeSkillAdapter`）生成 onetake 专属任务书；`studio-artifacts.json` 支持 `engine:'comp'` + `comp` + 可选 `audio`；`RemotionRenderer` 遇到 comp 产物调用 Skill 的 `scripts/render.py`（草稿 / `--final` 4K60），复用 `validateVideo` 与视觉 QA。

**Tech Stack:** Node 22+ TypeScript（直接运行 `.ts`，import 带扩展名）、`node:test`、React/Vite 前端、Python3 + Playwright 渲染脚本（外部 Skill 提供）。

**Spec:** `docs/superpowers/specs/2026-12-19-onetake-skill-integration-design.md`

## Global Constraints

- 工作流不得写死具体 Skill 名（除 `apps/server/src/skills/presets.ts` 与适配器文件外）；差异都通过预设 `flow` 与 Skill 适配器能力表达。
- 默认 flow `['plan','keyframes','storyboard','production']` 下，Talkcraft / Shotcraft / TableVideo / 拆片复刻的行为、提示词与现有测试不得变化。
- onetake 不被拷入仓库：适配器只定位 `ONETAKE_PATH` 或 `~/.claude/skills/onetake`、`~/.agents/skills/onetake`。
- 不修改 Skill 目录；Agent 只写任务目录。
- `PresetId` 增加 `'onetake-complete'`；`PresetDefinition.flow?: Stage[]`；`Stage = 'plan' | 'keyframes' | 'storyboard' | 'production'`。
- comp 产物索引契约：`studio-artifacts.json` 形如 `{"engine":"comp","storyboard":"storyboard.json","comp":"comp.html","audio":"mix.wav"}`（`audio` 可省略）。
- `render.py`：草稿 `python3 scripts/render.py comp.html --out <tmp>`；高清 `--final` 固定 3840×2160@60fps；有音频加 `--sfx <file>`；退出码非 0 即失败。
- comp 不支持按镜头单独重渲；审片意见转为整片 production 返修。
- 变更后必须运行 `npm test`、`npm run build`、`npm run typecheck`（`AGENTS.md`）。
- 不提交工作区里已有的未跟踪文件 `apps/server/src/workflow/stage-handlers.ts`（非本任务改动）。

## Review Focus

- **flow 中缺失的 stage 被直接调用**：对不在 flow 内的 stage 调用 `approve`/`revise` 应明确报错，而不是悄悄入队一个永远不会被验证的 job。
- **onetake 项目在 plan 未批准时入队 production**：`assertProductionGate` 必须拦住（返回「创作方案尚未批准」），不能因「prevStage 是 plan」就跳过。
- **comppreview 哈希变化**：comp 项目里修改 `comp.html`、`look.js`、`mix.wav` 后，旧审批必须失效（`fingerprint` 覆盖所有收集文件；approve 校验 hash）。
- **comp 产物 `comp` 路径越界或不存在**：收集器必须用 `safeFile` 拒绝 `../` 或缺失文件，不能渲染任意路径。
- **render.py 失败（含 `read_gate` 退出码 1）**：渲染器必须抛错并带上 stderr 摘要，不能把不存在的输出文件交给 `validateVideo` 或继续生成预览。
- **Review UI 在无 storyboard/keyframes revision 的流里**：onetake 项目不能卡在「关键帧」空视图，production 结果必须进入审片台并走 `final/approve`。
- **自定义 preset / 老项目缺 `preset`**：`flowFor` 返回默认 flow，不抛错。

---

## File Structure

- Create `apps/server/src/workflow/flow.ts`：flow 纯函数（`defaultFlow`、`flowFor`、`nextStage`、`prevStage`）。
- Modify `packages/shared/src/types.ts`：`PresetId` 增加 `'onetake-complete'`；`ProductionPreset.flow?: Stage[]`。
- Modify `apps/server/src/skills/presets.ts`：`PresetDefinition.flow?: Stage[]`；新增 `onetake-complete` 预设。
- Create `apps/server/src/skills/onetake.ts`：`OnetakeAdapter`（`id:'onetake'`、定位、能力检测、`compRenderer()`、`prepareTask`、phase/checkpoint）。
- Modify `config/adapters.json`：注册 `onetake` skill。
- Modify `apps/server/src/artifacts/collector.ts`：`engine:'comp'` 识别、`comp`/`audio` 字段。
- Modify `apps/server/src/artifacts/renderer.ts`：`renderComp`、构造函数可注入 `run`、`renderScene` 拒绝 comp、`describeRevision` 增加 comp、`validateVideo` 支持覆盖 fps/宽高。
- Modify `apps/server/src/workflow/production.ts`：按 flow 校验 production 前置检查点。
- Modify `apps/server/src/workflow/machine.ts`：`approve`/`revise`/`replan`/`invalidate`/`dispatchReviewNote`、tick 闸门与 comp 收集赋值、提示词 flow 适配。
- Modify `apps/web/src/pages/ProjectReview.tsx`：无 storyboard/keyframes 的流的 production 审片分支。
- Modify `AGENTS.md`、`README.md`：流程闸门与 onetake 说明。
- Create tests：`test/onetake.test.mjs`（适配器、收集器 comp、渲染器 comp）、`test/flow.test.mjs`（flow 与工作流）；或追加到现有 `test/adapters.test.mjs` / `test/artifacts.test.mjs` / `test/workflow.test.mjs`。本计划采用新文件 `test/onetake.test.mjs` 与 `test/flow.test.mjs`，避免动现有测试。

---

### Task 1: 预设 flow 字段与 flow 工具

**Files:**
- Create: `apps/server/src/workflow/flow.ts`
- Modify: `packages/shared/src/types.ts:1,228-240`
- Modify: `apps/server/src/skills/presets.ts:5-20,80-90`
- Test: `test/flow.test.mjs`

**Interfaces:**
- Produces:
  - `export const defaultFlow:Stage[] = ['plan','keyframes','storyboard','production']`
  - `export function flowFor(project:any, presetLookup?:(id:string)=>PresetDefinition|undefined):Stage[]` — 用 `project?.preset` 查预设，取 `preset.flow`（复制数组），缺失/`'custom'`/未知/抛错返回 `defaultFlow` 副本。
  - `export function nextStage(flow:Stage[], stage:string):Stage|null`
  - `export function prevStage(flow:Stage[], stage:string):Stage|null`
  - `PresetDefinition.flow?:Stage[]` 与 `ProductionPreset.flow?:Stage[]`。

- [ ] **Step 1: Write the failing test**

`test/flow.test.mjs`：

```js
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {defaultFlow,flowFor,nextStage,prevStage} from '../apps/server/src/workflow/flow.ts';
import {presets,assertPreset} from '../apps/server/src/skills/presets.ts';

test('flow 工具按预设返回审批链，缺省与未知回退默认流',()=>{
 assert.deepEqual(defaultFlow,['plan','keyframes','storyboard','production']);
 assert.deepEqual(flowFor({preset:'talkcraft-complete'}),defaultFlow);
 assert.deepEqual(flowFor({preset:'custom'}),defaultFlow);
 assert.deepEqual(flowFor({}),defaultFlow);
 assert.deepEqual(flowFor({preset:'onetake-complete'}),['plan','production']);
 const copy=flowFor({preset:'onetake-complete'});copy.push('keyframes');
 assert.deepEqual(flowFor({preset:'onetake-complete'}),['plan','production'],'返回副本，不污染预设');
 assert.equal(nextStage(['plan','production'],'plan'),'production');
 assert.equal(nextStage(['plan','production'],'production'),null);
 assert.equal(prevStage(['plan','production'],'production'),'plan');
 assert.equal(prevStage(['plan','keyframes','storyboard','production'],'production'),'storyboard');
 assert.equal(nextStage(['plan','keyframes','storyboard','production'],'plan'),'keyframes');
});
test('onetake 预设注册并声明 flow',()=>{
 const preset=assertPreset('onetake-complete');
 assert.equal(preset.skillId,'onetake');
 assert.deepEqual(preset.flow,['plan','production']);
 assert.equal(preset.nativeEditor,'generic');
 assert.equal(presets['talkcraft-complete'].flow,undefined);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test test/flow.test.mjs`
Expected: FAIL — `flow.ts` 不存在。

- [ ] **Step 3: Implement**

`packages/shared/src/types.ts`：`PresetId` 加入 `'onetake-complete'`；`ProductionPreset` 增加 `flow?:Stage[]`。

`apps/server/src/skills/presets.ts`：`PresetDefinition` 增加 `flow?:Stage[]`；`presets` 增加：

```ts
'onetake-complete':{
 id:'onetake-complete',
 title:'onetake 一镜到底动效短片',
 skillId:'onetake',
 experimental:false,
 description:'用 onetake 的方法制作 10–30 秒产品/功能动效短片：一镜到底的连续镜头，草稿预览确认后再高清导出 4K60。',
 requires:['workflow','visual_design','storyboard','motion_recipes'],
 optional:['sound_design','asset_guidance'],
 nativeEditor:'generic',
 flow:['plan','production'],
 styleLibrary:null,
 guidance:['按 onetake 的 SKILL.md 与 references 推进：先出概念与节拍表，再写一个 HTML 合成文件','平台用自己的渲染器调用 Skill 自带 render.py 出预览与高清成片','该 Skill 许可证为 PolyForm Noncommercial：仅限非商业用途'],
},
```

`apps/server/src/workflow/flow.ts`：

```ts
import type {Stage} from '../../../../packages/shared/src/types.ts';
import {presets,type PresetDefinition} from '../skills/presets.ts';
export const defaultFlow:Stage[]=['plan','keyframes','storyboard','production'];
export function flowFor(project:any,lookup:(id:string)=>PresetDefinition|undefined=(id)=>presets[id]):Stage[]{
 const presetId=project?.preset;
 if(!presetId||presetId==='custom')return [...defaultFlow];
 try{const flow=lookup(presetId)?.flow;return Array.isArray(flow)&&flow.length?[...flow]:[...defaultFlow]}catch{return [...defaultFlow]}
}
export function nextStage(flow:Stage[],stage:string):Stage|null{const i=flow.indexOf(stage as Stage);return i>=0?flow[i+1]??null:null}
export function prevStage(flow:Stage[],stage:string):Stage|null{const i=flow.indexOf(stage as Stage);return i>0?flow[i-1]:null}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test test/flow.test.mjs`
Expected: PASS（2 tests）。

- [ ] **Step 5: Commit**

```bash
git add apps/server/src/workflow/flow.ts packages/shared/src/types.ts apps/server/src/skills/presets.ts test/flow.test.mjs
git commit -m "feat(flow): preset flow field and stage-order helpers"
```

---

### Task 2: OnetakeAdapter 与适配器注册

**Files:**
- Create: `apps/server/src/skills/onetake.ts`
- Modify: `config/adapters.json`（`skills` 数组追加）
- Test: `test/onetake.test.mjs`

**Interfaces:**
- Consumes: `NativeSkillAdapter`、`NativeSkillSpec`、`home`（`apps/server/src/skills/native.ts`）。
- Produces: `export class OnetakeAdapter extends NativeSkillAdapter`，实例：
  - `id === 'onetake'`
  - `async compRenderer(): Promise<{python:string;script:string}>` — `{python:'python3', script: path.join(await this.locate(),'scripts/render.py')}`。
  - 继承 `locate()`、`check()`、`describe()`、`readDirs()`、`validateOutput()`、`validatePlan()`。
  - 覆盖 `prepareTask(task)` 返回 onetake 专属任务书（不含 `Remotion`、`node_modules`、`motionRefs` 等 Remotion 规则；包含 `comp.html`、`studio-artifacts.json`、`render.py`、`creative-plan.json`、平台边界、统一交互协议、当前阶段要求）。
  - `spec.phases` 与 `spec.checkpoints` 用 onetake 自己的名称。

- [ ] **Step 1: Write the failing test**

追加到 `test/onetake.test.mjs`：

```js
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {OnetakeAdapter} from '../apps/server/src/skills/onetake.ts';
import {loadRegistry} from '../apps/server/src/config/registry.ts';

const onetakeFiles=['SKILL.md','lib/motion.js','lib/ui_kit.js','looks/looks.json','templates/comp.html','scripts/render.py','scripts/probe.py','scripts/stills.py','scripts/verify_promo.py','scripts/analyze_ref.py','scripts/music_map.py','scripts/sfx_palette.py','references/rhythm.md','references/reference-deconstruction.md','references/motion-library.md','references/composition.md'];
async function onetakeFixture(t){
 const root=await mkdtemp(path.join(os.tmpdir(),'onetake-skill-'));t.after(()=>rm(root,{recursive:true,force:true}));
 for(const file of onetakeFiles){await mkdir(path.dirname(path.join(root,file)),{recursive:true});await writeFile(path.join(root,file),`# ${file}`)}
 return root;
}
test('onetake 适配器定位真实文件、声明能力与独立检查点，并提供 compRenderer',async t=>{
 const root=await onetakeFixture(t);
 const adapter=new OnetakeAdapter({root});
 assert.equal(adapter.id,'onetake');
 const manifest=await adapter.describe();
 assert.equal(manifest.capabilities.workflow.available,true);
 assert.equal(manifest.capabilities.motion_recipes.available,true);
 assert.equal(manifest.capabilities.sound_design.available,true);
 assert.deepEqual(manifest.capabilities.motion_recipes.sources.sort(),['lib/motion.js','references/motion-library.md'].sort());
 const checkpoints=manifest.checkpoints.map(item=>item.title).join('、');
 assert.doesNotMatch(checkpoints,/首镜/);
 assert.equal(typeof manifest.phases[0].platform,'string');
 assert.deepEqual(await adapter.readDirs(),[root]);
 const comp=await adapter.compRenderer();
 assert.equal(comp.python,'python3');
 assert.equal(comp.script,path.join(root,'scripts/render.py'));
});
test('onetake 任务书按阶段要求 comp 产物且不套用 Remotion 规则',async t=>{
 const root=await onetakeFixture(t);
 const adapter=new OnetakeAdapter({root});
 const plan=await adapter.prepareTask({id:'j1',stage:'plan',brief:'做一个发布短片',assets:['a.mp4']});
 assert.match(plan,/SKILL\.md/);
 assert.match(plan,/creative-plan\.json/);
 assert.match(plan,/节拍表|beat sheet|概念/);
 assert.doesNotMatch(plan,/Remotion/);
 assert.doesNotMatch(plan,/motionRefs/);
 const prod=await adapter.prepareTask({id:'j2',stage:'production',brief:'做一个发布短片',assets:['a.mp4'],approvedPlan:{scenes:[{id:'b1',purpose:'开场',narration:'',visual:'点变成字',durationSeconds:3}]}});
 assert.match(prod,/comp\.html/);
 assert.match(prod,/studio-artifacts\.json/);
 assert.match(prod,/render\.py/);
 assert.match(prod,/不要运行.*--final|不要.*导出.*MP4|不要自行.*--final/);
 assert.match(prod,/一镜到底|整片返修/);
 assert.doesNotMatch(prod,/Remotion/);
 const repair=await adapter.prepareTask({id:'j3',stage:'production',brief:'x',feedback:[{stage:'plan',text:'把第三拍提前',at:'2026-12-19T00:00:00Z'}],approvedPlan:{scenes:[]}});
 assert.match(repair,/返修|修改意见/);
 assert.match(repair,/comp\.html/);
 const conv=await adapter.prepareTask({id:'j4',stage:'conversation',brief:'x',assets:[]});
 assert.match(conv,/creative-script\.json/);
});
test('onetake 注册到适配器配置',async()=>{
 const registry=await loadRegistry('config/adapters.json');
 assert.ok(registry.skills['onetake']);
 assert.equal(registry.skills['onetake'].id,'onetake');
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test test/onetake.test.mjs`
Expected: FAIL — 找不到 `apps/server/src/skills/onetake.ts`。

- [ ] **Step 3: Implement `OnetakeAdapter`**

`apps/server/src/skills/onetake.ts`：

- `export const onetakeSpec:NativeSkillSpec = { id:'onetake', env:'ONETAKE_PATH', candidates:[home('.claude/skills/onetake'),home('.agents/skills/onetake')], required: onetakeFiles 同测试列表, capabilities:{workflow:[['SKILL.md'],['references/rhythm.md']], visual_design:[['looks/looks.json'],['references/composition.md']], storyboard:[['references/rhythm.md'],['references/reference-deconstruction.md']], motion_recipes:[['lib/motion.js'],['references/motion-library.md']], sound_design:[['scripts/sfx_palette.py'],['scripts/music_map.py']], asset_guidance:[['scripts/record_footage.py'],['scripts/step_record.py','references/product-demo.md']]}, resources:[...references/templates/scripts 列表], detail:'一镜到底 HTML 合成 + Python/Playwright 渲染；PolyForm Noncommercial 1.0.0（仅限非商业用途）', intro: ... }`。
  - `phases`：`[{id:'plan',title:'概念与节拍表',description:'拆解参考、三概念、节拍表与 look',reads:['SKILL.md'],outputs:['creative-plan.json'],platform:'plan',kind:'approval'},{id:'compose',title:'合成与草稿',description:'写 HTML 合成、自检并发起草稿预览',reads:['SKILL.md','references/motion-library.md'],outputs:['comp.html','storyboard.json','studio-artifacts.json'],platform:'production',kind:'approval'},{id:'delivery',title:'成片审核与高清导出',description:'成片审核、返修与 4K60 导出',reads:['SKILL.md'],outputs:['output/final.mp4'],checkpoint:'platform:delivery',platform:'export',kind:'approval'}]`。
  - `checkpoints`：`[{id:'plan',title:'创作方案与节拍表确认',stage:'plan',description:'onetake 的三概念与节拍表确认'},{id:'delivery',title:'成片交付确认',stage:'production',description:'onetake 成片审核与 4K60 导出确认'}]`。
- 覆盖 `async compRenderer()`。
- 覆盖 `async prepareTask(task:any)`：
  - 读 `this.locate()`，拼公共段：读取 `SKILL.md` 及按需 `references/`/`scripts/`/`templates/comp.html`；平台边界（只写当前任务目录、不改 Skill 目录/控制代码/数据库/审批记录、不代审批、需要用户决定走统一交互协议，方案/成片审批由工作台按钮负责）；当前任务 JSON（同 `native.ts` 的裁剪方式：去掉 `analysis/assetManifest/approvedPlan/approvedStoryboard/skillManifest/conversation` 等大字段，保留 `approvedPlan` 摘要与 `feedback`）；素材入口 `skills_producer/context/asset-manifest.json`、`public/assets`；提示 `lib/motion.js`、`looks/`、`scripts/*.py` 的真实路径（`${root}/...`），并说明公开版 `score.py`/`dump_events.py`/`music_id.py` 可能不存在，缺失时如实说明，不要伪造。
  - 阶段段：
    - `plan`：按 SKILL.md §1–§3 与 look 选择产出 `creative-plan.json`（schemaVersion 2：understanding/style/scenes/`skillSources`/assets.needs/existing 必须满足平台 `validateCreativePlan`，场景对应节拍表段；可附加 `onetake:{concepts,chosenConcept,look,beatSheet,referenceAnalysis}`）；需要用户选概念时使用统一交互协议；不写 `comp.html`、不渲染。
    - `production`：有 `task.feedback` 且非空时视为返修（提示按修改意见改 `comp.html`/素材/音轨，保持一镜到底与已批准画幅时长，除非意见明确改时长；不要改无关部分；重跑自检）；否则首次制作：写 `comp.html` 与依赖（`look.js`、`motion.js`、`ui_kit.js`、字体/素材放任务目录并引用 `public/assets`），用 `stills.py`/`probe.py`/`verify_promo.py`/`legible.py` 自检（工具可用时；缺 `scipy`/`opencv-python` 时如实说明），声效按 `sfx_palette.py`/`music_map.py` 制作 `mix.wav`（公开版能力范围内，缺失处如实说明）；产出 `storyboard.json`（每节拍一条 scene，连续 startFrame/durationFrames/`narration`/`design`/`assets`）、`studio-artifacts.json`（`{"engine":"comp","storyboard":"storyboard.json","comp":"comp.html","audio":"mix.wav"}`，无音频省略 `audio`）；**不要运行 `render.py --final`、不要导出 MP4**，平台负责渲染 1080p30 草案并交用户审核，导出时平台加 `--final` 渲染 4K60。
    - `conversation`：按 `creative-script.json` 维护脚本，规则同 `native.ts` conversation 段（保留真实口播与时间、只引用真实素材、写回 JSON）。
- `config/adapters.json` 在 `skills` 数组追加 `{"id":"onetake","module":"../apps/server/src/skills/onetake.ts","export":"OnetakeAdapter"}`。

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test test/onetake.test.mjs`
Expected: PASS（3 tests）。

- [ ] **Step 5: Commit**

```bash
git add apps/server/src/skills/onetake.ts config/adapters.json test/onetake.test.mjs
git commit -m "feat(onetake): skill adapter, capabilities and stage prompts"
```

---

### Task 3: 收集器支持 comp 引擎

**Files:**
- Modify: `apps/server/src/artifacts/collector.ts:46-82`
- Test: `test/onetake.test.mjs`

**Interfaces:**
- Produces：`normalize()` 返回值增加 `comp: string|null`、`audio: string|null`；`engine === 'comp'` 时 `comp` 非空且通过 `safeFile`，`source`/`timeline` 为 null；断言放宽为 `preview || source || engine === 'timeline' || engine === 'comp'`。
- 消费：`studio-artifacts.json` 中 `engine:'comp'`、`comp`（相对路径）、`audio`（可选相对路径）、`storyboard`（相对路径）。

- [ ] **Step 1: Write the failing test**

追加 `test/onetake.test.mjs`：

```js
import {IndexedArtifactAdapter} from '../apps/server/src/artifacts/collector.ts';
async function compFixture(t,extra={}){
 const root=await mkdtemp(path.join(os.tmpdir(),'comp-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const storyboard={schemaVersion:1,fps:30,width:1920,height:1080,scenes:[{id:'b1',startFrame:0,durationFrames:90,narration:'',design:'点变成标题',assets:[]}]};
 await writeFile(path.join(root,'storyboard.json'),JSON.stringify(storyboard));
 await writeFile(path.join(root,'comp.html'),'<html></html>');
 const index={engine:'comp',storyboard:'storyboard.json',comp:'comp.html',...extra};
 await writeFile(path.join(root,'studio-artifacts.json'),JSON.stringify(index));
 return {root,storyboard,index};
}
test('收集器识别 comp 引擎并校验 comp 与 audio 路径',async t=>{
 const collector=new IndexedArtifactAdapter();
 const {root}=await compFixture(t);
 const result=await collector.collect(root,'production');
 assert.equal(result.engine,'comp');
 assert.equal(result.comp,'comp.html');
 assert.equal(result.audio,null);
 assert.equal(result.source,null);
 assert.equal(result.storyboard.scenes[0].id,'b1');
 const {root:withAudio}=await compFixture(t,{audio:'mix.wav'});
 await writeFile(path.join(withAudio,'mix.wav'),'wav');
 const audioResult=await collector.collect(withAudio,'production');
 assert.equal(audioResult.audio,'mix.wav');
 const {root:bad}=await compFixture(t,{comp:'../outside.html'});
 await assert.rejects(collector.collect(bad,'production'),/越界/);
 const {root:missing}=await compFixture(t,{comp:'missing.html'});
 await assert.rejects(collector.collect(missing,'production'));
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test test/onetake.test.mjs`
Expected: FAIL — engine 为 native 且缺少 Remotion 入口/comp 未被识别。

- [ ] **Step 3: Implement in `collector.ts`**

在 `normalize`：

- 引擎判断：`const engine=index.engine||(index.timeline?'timeline':index.remotion?'native':index.comp?'comp':has('storyboard.json')?'timeline':'native');`
- 在 `timelineIndex` 之后增加：
  ```ts
  let comp:string|null=null,audio:string|null=null;
  if(engine==='comp'){
   assert(typeof index.comp==='string'&&index.comp.trim(),'comp 引擎必须在 studio-artifacts.json 写 comp 路径');
   await safeFile(workDir,index.comp);
   comp=index.comp;
   if(index.audio!==undefined){assert(typeof index.audio==='string'&&index.audio.trim(),'audio 路径无效');await safeFile(workDir,index.audio);audio=index.audio}
  }
  ```
- preview 缺失分支的断言条件加上 `&&engine!=='comp'`（comp 可无 preview，由渲染器生成）。
- 最终断言：`assert(preview||source||engine==='timeline'||engine==='comp','没有可播放预览、可构建的 Remotion 工程、时间轴或 comp 合成');`
- 返回对象增加 `comp,audio`。

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test test/onetake.test.mjs`
Expected: PASS（4 tests）。

- [ ] **Step 5: Commit**

```bash
git add apps/server/src/artifacts/collector.ts test/onetake.test.mjs
git commit -m "feat(artifacts): accept comp engine in studio-artifacts index"
```

---

### Task 4: 渲染器 comp 分派

**Files:**
- Modify: `apps/server/src/artifacts/renderer.ts`
- Test: `test/onetake.test.mjs`

**Interfaces:**
- Consumes：`artifact.renderEngine === 'comp'`（或 `a.compPath`）、`a.compPath`（相对任务目录）、`a.compAudio`（相对路径|null）、`a.compRenderer = {python:string;script:string}`。
- Produces：
  - `constructor(options:{run?:typeof run}={})`（默认 `run`）；`this.run` 用于 comp 渲染。
  - `async renderComp(cwd,a,output,quality)`：在 `cwd/.studio-render` 下渲染临时文件 `preview-comp.mp4`/`final-comp.mp4`；命令 `[script, path.resolve(cwd,comp), '--out', tmp]`，`quality==='final'` 追加 `'--final'`，`a.compAudio` 存在追加 `['--sfx', path.resolve(cwd,a.compAudio)]`；`quality==='pilot'` 按 `preview` 处理；`this.run(python,args,{cwd,onLog:()=>{}})`；失败时抛 `new Error('comp 渲染失败：'+message)`；成功后 `cp(tmp,output)`；`validateVideo(output,a,undefined,{fps,width,height})`。
  - `validateVideo(file,a,expectedFrames?,override?:{fps?:number;width?:number;height?:number})`：`fps/width/height` 用覆盖值做流校验；时长仍用 `a.scenes` 总帧数 / `a.fps`（分镜 fps）。
  - `renderScene` 对 `a.renderEngine==='comp'` 抛 `new Error('一镜到底的 comp 成片不支持按镜头单独重渲')`。
  - `describeRevision`：`engine` 为 `a.timeline?'timeline':a.renderEngine==='comp'?'comp':a.source?'native':'none'`，`previewOnly` 排除 comp。
  - `check()` 的 `modes` 包含 `'comp'`。

- [ ] **Step 1: Write the failing test**

追加 `test/onetake.test.mjs`：

```js
import {RemotionRenderer} from '../apps/server/src/artifacts/renderer.ts';
import {readFile} from 'node:fs/promises';
test('comp 渲染调用 Skill 的 render.py 并传递 --final/--sfx',async t=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'comp-render-'));t.after(()=>rm(root,{recursive:true,force:true}));
 await mkdir(path.join(root,'.studio-render'),{recursive:true});
 await writeFile(path.join(root,'comp.html'),'<html></html>');
 const calls=[];
 const fakeRun=async(cmd,args,options)=>{calls.push({cmd,args,options});const out=args[args.indexOf('--out')+1];await writeFile(out,'mp4');return ''};
 const renderer=new RemotionRenderer({run:fakeRun});
 renderer.validateVideo=async()=>({info:{},warnings:[]});
 const artifact={renderEngine:'comp',compPath:'comp.html',compAudio:'mix.wav',fps:30,width:1920,height:1080,scenes:[{id:'b1',startFrame:0,durationFrames:90,narration:'',design:'',assets:[]}],compRenderer:{python:'python3',script:'/skill/scripts/render.py'}};
 await renderer.render(root,artifact,path.join(root,'out.mp4'),'preview');
 assert.equal(calls.length,1);
 assert.equal(calls[0].cmd,'python3');
 assert.deepEqual(calls[0].args.slice(0,2),['/skill/scripts/render.py',path.join(root,'comp.html')]);
 assert.ok(calls[0].args.includes('--sfx'));
 assert.ok(calls[0].args.includes('--final')===false);
 assert.equal(await readFile(path.join(root,'out.mp4'),'utf8'),'mp4');
 await renderer.render(root,artifact,path.join(root,'final.mp4'),'final');
 assert.ok(calls[1].args.includes('--final'));
 await assert.rejects(renderer.renderScene(root,artifact,path.join(root,'clip.mp4'),{sceneId:'b1'}),/不支持按镜头单独重渲/);
 assert.equal((await renderer.describeRevision(root,artifact)).engine,'comp');
});
test('comp 渲染失败时抛出 render.py 错误摘要',async t=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'comp-fail-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const renderer=new RemotionRenderer({run:async()=>{throw new Error('python3 退出 1: read window not still')}});
 const artifact={renderEngine:'comp',compPath:'comp.html',compAudio:null,fps:30,width:1920,height:1080,scenes:[{id:'b1',startFrame:0,durationFrames:30,narration:'',design:'',assets:[]}],compRenderer:{python:'python3',script:'/skill/scripts/render.py'}};
 await assert.rejects(renderer.render(root,artifact,path.join(root,'out.mp4'),'preview'),/comp 渲染失败.*read window not still/);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test test/onetake.test.mjs`
Expected: FAIL — `renderEngine` comp 未分派，走到 native 渲染。

- [ ] **Step 3: Implement in `renderer.ts`**

- 顶部 `import {cp,mkdir} from 'node:fs/promises';`（现有 import path/run/assert；按需补）。
- `constructor(options:{run?:typeof run}={}){if(options.run)this.run=options.run} run:typeof run=run;`（TS 允许字段与参数同名；用 `runner` 字段更清晰：`runner:typeof run=run`，在 `renderComp` 用 `this.runner`）。
- `render(cwd,a,output,quality)` 开头：`if(a.renderEngine==='comp'||a.compPath)return this.renderComp(cwd,a,output,quality);`
- `renderComp` 按 Interfaces 实现；渲染前 `await mkdir(path.join(cwd,'.studio-render'),{recursive:true})`；临时文件路径 `path.join(cwd,'.studio-render',quality==='final'?'final-comp.mp4':'preview-comp.mp4')`；`assert(a.compRenderer?.script&&a.compRenderer?.python,'comp 产物缺少 Skill 渲染脚本信息');`
- `validateVideo` 覆盖参数与 `renderComp` 调用：preview 用 `{fps:a.fps,width:a.width,height:a.height}`（与 storyboard 分镜一致），final 用 `{fps:60,width:3840,height:2160}`；时长比较保留用 `frames/a.fps`。
- `renderScene` 开头判断 comp。
- `describeRevision` 与 `check()` 的 `modes`。

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test test/onetake.test.mjs`
Expected: PASS（6 tests）。

- [ ] **Step 5: Commit**

```bash
git add apps/server/src/artifacts/renderer.ts test/onetake.test.mjs
git commit -m "feat(renderer): render comp engines through the skill render.py"
```

---

### Task 5: 工作流按 flow 执行审批、闸门、返修与作废

**Files:**
- Modify: `apps/server/src/workflow/production.ts`
- Modify: `apps/server/src/workflow/machine.ts`（`approve` 224、`revise` 256、`replan` 290、`invalidate` 304、tick 闸门 1532-1555、提示词 1653-1671、`prepareWorkspace` 1591）
- Test: `test/flow.test.mjs`

**Interfaces:**
- Consumes：`flowFor`/`nextStage`/`prevStage`（Task 1）、`presets`。
- Produces：
  - `assertProductionGate(project, stage)`：`stage==='plan'` 放行；否则要求 plan 已批且哈希一致；`stage==='production'` 时取 `prev=prevStage(flowFor(project),'production')`，若 `prev && prev!=='plan'` 要求 `checkpoints[prev]` 已批且哈希匹配 `revisions[prev]`（文案沿用原「首镜样片尚未批准，不能开始制作」「首镜样片已变化，必须重新审核」）。
  - `approve`：若 `stage` 不在 flow 中抛 `该阶段不在当前制作流程中：${stage}`；下一阶段用 `nextStage(flow, stage)` 入队（`plan`→next；`next==='production'` 直接 `enqueue('production')`；`keyframes`/`storyboard` 原逻辑）；`materialStrategyConfirmation` 只在 next 为 `keyframes` 时触发；`production` 批准→`export`。
  - `revise`：`visualNotes`/新增素材导致的 `stage='keyframes'` 提升只在 flow 含 `keyframes` 时；`downstreamToDrop` 用 flow 顺序（`flow.slice(index+1)`）；`invalidateApprovals` 的 `stages` 传 flow 映射后的 `['plan','keyframes','storyboard','delivery']` 过滤集合；comp 引擎（`project.revisions[stage]?.artifact?.renderEngine==='comp'`）或 flow 无 storyboard 时 `sceneId` 不作为单镜 repair（`repairOnly` 不传，忽略 `sceneId` 校验中的关键帧要求：仅当有 `revisions[stage].artifact.scenes` 时校验存在即可）。
  - `replan`：清理 `flow.slice(1)` 对应的 revisions（含 production）。
  - `invalidate(project, stage)`：只作废 flow 中 `stage` 及其后对应检查点（`plan→[plan,...flow 后续 checkpointId]`，`keyframes→...`，`storyboard→...`，`production→['delivery']`）；自定义 flow 时未知 stage 仍按原逻辑兜底。
  - `tick` 闸门：`keyframes` checkpoint 检查保持；`job.stage==='production'` 的 storyboard 审批检查改为「仅当 `prevStage(flow,'production')==='storyboard'`」。
  - `prepareWorkspace`：仅当 `flow` 含 `keyframes` 或 `storyboard` 时调用（默认 flow 行为不变）。
  - 提示词：`planGuidance` 在 `production` 且 flow 不含 `storyboard` 时使用通用整片制作措辞（不要求分镜适配 JSON / 不提及已批准分镜，改为「按所选 Skill 的流程与已批准方案完成整片制作…输出可渲染产物索引（studio-artifacts.json）与平台适配分镜 JSON（storyboard.json，按节拍映射）」）；`runtimeNote` 在 flow 不含 `storyboard` 时改为「当前阶段不需要 Remotion，也不要创建 node_modules 或安装依赖；按 Skill 自带脚本运行（工具可用时），缺失的工具如实说明」。

- [ ] **Step 1: Write the failing test**

追加 `test/flow.test.mjs`：复用 `test/workflow.test.mjs` 的 fixture 模式（`Store`、`Workflow`、`IndexedArtifactAdapter`），构造 `preset:'onetake-complete'` 项目并注册 skill `onetake`（fixture adapter：`id:'onetake'`、`prepareTask` 返回 prompt 记录调用、`validateOutput:validateArtifact`、`validatePlan`、`compRenderer:async()=>({python:'python3',script:'/fake/render.py'})`）、agent 在 `plan` 写合法 `creative-plan.json`，在 `production` 写 `storyboard.json` + `comp.html` + `studio-artifacts.json`。

测试：
- `onetake 预设：方案批准后直接进入整片制作，跳过关键帧与首镜`：
  - `start` + 两次 `tick` → `PLAN_REVIEW`，`checkpoints.plan` pending；
  - `approve(plan)` → `store.next().stage === 'production'`，且无 `materialStrategy` 交互（`store.interactions(id)` 为空）；
  - `tick()` → 项目 `DELIVERY_REVIEW`，`checkpoints.delivery.status==='pending'`，`revisions.production.artifact.renderEngine==='comp'`、`compPath==='comp.html'`、`compRenderer.script==='/fake/render.py'`，`revisions.keyframes`/`revisions.storyboard` 为 undefined；
  - 再 `approve('production', hash)` → `store.next().stage==='export'`；`tick()` → `COMPLETED`，`revisions.production` 被 `renderer.render(...,'final')` 调用（fixture renderer 记录 quality）；
  - 对 `approve('keyframes',... )` 或 `approve('storyboard',...)` 抛 `/不在当前制作流程/`；
  - `revise('production', '再亮一点')` 后 `revisions.production` 保留（正在返修 queued production），`checkpoints.delivery.status==='pending'`，且返修 job 不是 `repairOnly`（`store.next().sceneId===undefined`）；`revise('plan','改概念')` 清理 `revisions.production`。
- `onetake 预设：方案未批准不能进入 production`：直接 `enqueue(project,'production')` 并 `tick()` → `assertProductionGate` 拒绝（job failed，错误含 `创作方案尚未批准`）。
- `默认预设：flow 未声明时行为不变`：现有 `test/workflow.test.mjs` 即可覆盖，但补充 `flowFor({preset:'talkcraft-complete'})` 已由 Task 1 覆盖；此处断言 `presets['talkcraft-complete'].flow===undefined`。

fixture 中 `renderer` 记录调用并写假输出两字节，`validateMediaPlan`/`runVisualQa` 对假 mp4 会只产生警告不失败（如现有 workflow tests 的做法；可直接复用 `workflow.test.mjs` 的 fake renderer 方式）。comp 分支不调用 `buildTimelineProject`，collector 返回 comp 即可。

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test test/flow.test.mjs`
Expected: FAIL — 方案批准后进入 keyframes。

- [ ] **Step 3: Implement**

按 Interfaces 修改 `production.ts` 与 `machine.ts`。注意 `creativeStages` 常量保留；新增 `import {flowFor,nextStage,prevStage} from './flow.ts';`。在 `invalidate` 中构造 flow 映射：`const flow=flowFor(project); const creative=['plan','keyframes','storyboard','production'].filter((s, i, arr)=>flow.includes(s as any)); const checkpointsFor=(stage)=>stage==='production'?['delivery']:...`。具体规则以 Interfaces 为准。

- [ ] **Step 4: Run tests and verify pass**

Run: `node --test test/flow.test.mjs test/workflow.test.mjs`
Expected: 全部 PASS（现有 workflow 测试不改通过）。

- [ ] **Step 5: Commit**

```bash
git add apps/server/src/workflow/production.ts apps/server/src/workflow/machine.ts test/flow.test.mjs
git commit -m "feat(workflow): drive approvals and revision scopes from preset flow"
```

---

### Task 6: 工作流收集 comp 产物、审片意见转整片返修

**Files:**
- Modify: `apps/server/src/workflow/machine.ts`：收集分支（1825-1842 左右 `artifactManifest.engine` 判定）、`dispatchReviewNote`（640-665）、生产完成后的 note 状态（1890-1925 附近）、tick 错误处理（约 1928-1935）
- Test: `test/flow.test.mjs`

**Interfaces:**
- Consumes：Task 3 的 `manifest.comp`/`manifest.audio`、Task 4 的 `renderEngine:'comp'`。
- Produces：
  - 收集产物时 `artifactManifest.engine==='comp'`：`artifact.renderEngine='comp'; artifact.compPath=artifactManifest.comp; artifact.compAudio=artifactManifest.audio; artifact.compRenderer=typeof skill?.compRenderer==='function'?await skill.compRenderer():null;`（不调用 `buildTimelineProject`）；`artifact.requireAudio=Boolean(artifact.narrationAsset||artifact.compAudio)`；`artifact.source=artifactManifest.source; artifact.previewPath=artifactManifest.preview`。
  - `dispatchReviewNote`：若 `revision.artifact?.renderEngine==='comp'`：不调用 `review-repair`，改为：
    - `const noteText=[note.text, note.timeSeconds!==undefined?`（约 ${Number(note.timeSeconds).toFixed(2)} 秒 / 节拍 ${note.sceneId}）`:''].filter(Boolean).join(' ')`
    - `project.feedback.push({stage:'production',text:noteText,sceneId:null,visualNotes:'',assets:[],at:new Date().toISOString()})`
    - `project.outputJob` 删除；`this.invalidate(project,'production')`；状态置 `REVISION_REQUIRED`；`enqueue(project,'production',{noteId:note.id, previousStatus, repairOnly:false})`；note 置 `改中`、记录 log。返回 note。
  - production 成功后若 `job.noteId`：找到该 note 置 `status='待看'`、`progressStage='整片已重渲，等待人工复核'`、`doneAt`、push log。
  - tick 错误处理里 `job.stage==='production' && job.noteId`：note 置 `status='失败'`、记录错误摘要，恢复 `project.status=job.previousStatus||'PRODUCTION'`（避免把返修失败变成 FAILED 丢失原状态）。
  - `reviewCodeFiles`/审片 UI 的 comp 行为：`review/notes` 仍可创建；`dispatch` 时走上面路径。`preview/refresh` 对 comp revision 正常调用 `renderer.render(...,'preview')`（已可用）。

- [ ] **Step 1: Write failing test**（追加到 `test/flow.test.mjs`）：

```js
test('comp 产物审片意见转为整片 production 返修并更新意见状态',async t=>{
 // 复用同一 fixture：走到 delivery，创建审片 note（stage:'production', sceneId:'b1', text:'标题再亮一点', timeSeconds:1.2）
 // 断言：dispatchReviewNote 后 store.next().stage==='production'，job.sceneId 为 undefined，job.noteId===note.id，
 //      project.feedback 末尾 stage==='production' 且 text 含 '标题再亮一点' 与 '1.20'；
 //      tick() 完成后 delivery 回到 pending、note.status==='待看'、project.status==='DELIVERY_REVIEW'。
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test test/flow.test.mjs`
Expected: FAIL — dispatch 进入 `review-repair` 或 production 收集把 comp 当 native。

（收集分支的 comp 断言由 Task 5 测试已覆盖，这里补 note 流转。）

- [ ] **Step 3: Implement** 按 Interfaces 修改 `machine.ts`（注意 `runWorkbenchApply` 等处也有 `engine==='timeline'` 分支，comp 项目没有 Workbench，无需处理；`tick` 中 `workbench-preview` 无需 comp）。

- [ ] **Step 4: Run tests**

Run: `node --test test/flow.test.mjs test/workflow.test.mjs`
Expected: 全部 PASS。

- [ ] **Step 5: Commit**

```bash
git add apps/server/src/workflow/machine.ts test/flow.test.mjs
git commit -m "feat(workflow): collect comp artifacts and route comp review notes to whole-film repair"
```

---

### Task 7: 前端审片分支与文档

**Files:**
- Modify: `apps/web/src/pages/ProjectReview.tsx:20-56`
- Modify: `AGENTS.md`、`README.md`
- Test: `npm run typecheck`、`npm run build`（前端改动无现有单测；验证通过类型检查与构建）

**Interfaces:**
- `ProductionReview`：`stage` 推导增加直接 production 流：当 `!keyframesRevision && !storyboardRevision && !p.checkpoints?.storyboard && productionRevision` 时 `stage='production'`，checkpoint 取 `p.checkpoints?.delivery`；`hasDelivery` 逻辑保持（delivery checkpoint 存在即 production）。审片台 `stage` prop 传 `'production'`；`approveAction='final/approve'`。comp 产物时在 `ReviewWorkbench` 上方显示提示「该成片为一镜到底的整段合成：审片意见会触发整片重新渲染，不支持只重渲单个节拍；请在备注里写清时间点或节拍」，并隐藏/忽略 `previewStale` 分支不适用（comp 不会设置 previewStale）。`ProjectReview` 的 `showProduction` 条件补上：`planApproved && p.preset==='onetake-complete'` 已经由 `planApproved` 覆盖（planApproved 为 true 即显示），无需改。`ProjectProgress` 无需改。

- [ ] **Step 1: 修改 `ProjectReview.tsx`**：
  ```ts
  const directProduction=!keyframesRevision&&!storyboardRevision&&!p.checkpoints?.storyboard&&Boolean(productionRevision);
  let stage:'keyframes'|'storyboard'|'production'=hasDelivery?'production':storyboardRevision?'storyboard':(legacyFlow&&productionRevision)||directProduction?'production':'keyframes';
  ```
  （保留 `legacyFlow` 定义或合并；`directProduction` 覆盖 onetake：无 keyframes/storyboard checkpoint 且无这两 revision。）
  `const isComp=revision?.artifact?.renderEngine==='comp';` 在 `review-workbench-shell` 顶部渲染提示。

- [ ] **Step 2: 更新文档**
  - `AGENTS.md` 第 4 条：说明审核闸门由制作预设的流程声明：默认 `方案 → 分镜/首镜 → 成片 → 高清导出`；onetake 预设为 `方案（含概念与节拍表）→ 成片 → 高清导出`，不设首镜闸门。
  - `README.md`：预设列表加 onetake；说明 comp 产物索引与 `ONETAKE_PATH`、许可证（PolyForm Noncommercial，仅限非商业用途）、Python 依赖。

- [ ] **Step 3: 运行验证**

Run: `npm run typecheck && npm run build`
Expected: 0 错误。

- [ ] **Step 4: Commit**

```bash
git add apps/web/src/pages/ProjectReview.tsx AGENTS.md README.md
git commit -m "feat(ui): direct-production review stage for flow presets; document onetake"
```

---

### Task 8: 全量验证

- [ ] **Step 1: 运行全部检查**

Run: `npm test && npm run build && npm run typecheck`
Expected: 全部通过。若 `npm test` 中其他现有测试因 `adapters.json` 新增可选 skill 失败（例如 `adapters.test.mjs` 断言 skills 列表恰好三个），检查是否符合测试意图：该测试断言 `Object.keys(registry.skills)` 等于 `['video-talkcraft','video-shotcraft','table-video']`，需要更新为包含 `onetake`（这是预期的新 skill 注册，不是行为回归）。更新该断言并提交。

- [ ] **Step 2: 提交（如有修正）**

```bash
git add test/adapters.test.mjs
git commit -m "test(adapters): include onetake in registered skills"
```

- [ ] **Step 3: 报告**

如实报告：单测与构建结果、未运行的真实 onetake 渲染（本机未安装 onetake Skill 目录；如已安装可执行 `ONETAKE_PATH=...` 冒烟）以及公开版缺少 `score.py`/`dump_events.py`/`music_id.py` 的降级说明。
