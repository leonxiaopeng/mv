# onetake Skill 接入设计

日期：2026-12-19

## 意图与为什么

把 GitHub 上的 `onetake`（`feitangyuan/onetake`）作为一个完整的制作 Skill 接进平台，让它在平台里按自己的原生流程出片，而不是被改写成 Remotion 工程或拆成逐镜模板。

onetake 的核心价值在于它自己的方法论与渲染栈：一个 HTML 合成文件（`window.__seek(t)` 纯函数）、`lib/motion.js` 44 个实测动作、Python + Playwright 逐帧截图 + 真实快门运动模糊（`scripts/render.py`）、以及 `probe.py` / `verify_promo.py` 的连贯性与节奏验收。这些能力只有在保持「一个 `comp.html` + Skill 自带渲染脚本」的产物形态时才能发挥出来；强行转成平台现有时时间轴/Remotion 工程会丢掉它的 carry 衔接、运动模糊与内置检查。

平台的核心功能保持不变：素材分析与清单、创作方案审核、成片审核、版本哈希与审批失效、返修、产物收集与校验、预览渲染、高清导出。变化的只是：**审核闸门由预设声明，不再强制所有 Skill 都走「关键帧/分镜 → 首镜 → 整片」**。onetake 的闸门是方案审核（含概念与节拍表）与成片审核。

## 目标

- 用户能在创建项目时选择「onetake」预设，上传素材、写创作要求后，由平台驱动 Agent 按 onetake 的 SKILL.md 完成方案、制作、草稿预览审核与 4K60 高清导出。
- 平台仍负责所有治理：方案审核、成片审核、版本哈希、返修作废审批、素材分析、产物收集、预览与导出产物落盘、视觉 QA。
- 工作流不写死 Skill 名：流程差异由预设的 `flow` 字段表达，默认预设行为零变化（Talkcraft / Shotcraft / TableVideo / 拆片复刻完全不变）。
- 不把 onetake 源码拷入本仓库：适配器只定位本机已安装的 Skill 目录（`ONETAKE_PATH` 或 `~/.claude/skills/onetake` / `~/.agents/skills/onetake`），与 Talkcraft/Shotcraft/TableVideo 一致。
- 不修改 onetake Skill 目录内的任何文件；Agent 只用平台现有沙箱权限在任务目录写文件。

## 非目标

- 不为 onetake 做逐镜/逐节拍的返修重渲（它是一镜到底的连续镜头，按节拍切片重渲没有意义）。
- 不实现 onetake Pro 的能力：`score.py`、`dump_events.py`、`music_id.py`、`real-takes.md` 等在公开版仓库中不存在；公开版缺失的脚本不伪造、不补写。
- 不把 `lib/motion.js` 接进平台共享动效库或 `motion-registry`（它服务于 onetake 自己的 HTML 合成，而不是平台 `timeline`/`native` 引擎）。
- 不做 onetake 的原生预览工作台（它没有 Workbench）。
- 不改变 Talkcraft / Shotcraft / TableVideo / 拆片复刻的行为、提示词与产物格式。
- 不做许可证合规审查以外的法律判断；许可证风险以检测提示与文档说明呈现。

## 约束与已知事实

- **许可证**：onetake 公开版为 PolyForm Noncommercial 1.0.0，仅限非商业用途。平台不随仓库分发它，只在 `check()`/能力面板与 README 中显式标注该限制。
- **公开版文件缺口**：`SKILL.md` 引用的 `scripts/score.py`、`scripts/dump_events.py`、`scripts/music_id.py`、`references/carry.md`、`references/camera.md`、`references/real-takes.md` 在公开仓不存在。适配器 `required` 只列真实存在的文件；任务书与能力检查提示这些缺口，声音设计按公开版 `scripts/sfx_palette.py` 与 `music_map.py` 做，缺失处由 Agent 在摘要如实说明。
- **渲染依赖**：Python 3 + `playwright`(Chromium) + `numpy` + `Pillow`；完整分析与检查还需要 `scipy`、`matplotlib`，参考片分析需要 `opencv-python`。本机当前缺 `scipy` 与 `opencv-python`。`check()` 用现有 `optionalToolNotes`/文件检测如实报告缺口，不阻塞渲染主路径。
- **渲染产物契约**：`comp.html` 必须定义 `window.__meta {dur,fps,w,h}`、`window.__ready`、`window.__seek(t)`；`render.py` 从 `__meta.dur` 读时长，`__meta.read` 阅读窗口不静止会以退出码 1 输出 `<out>.FAILED.mp4`。
- **工作流约束**：`AGENTS.md` 要求「分镜和首镜必须由用户审核后才能正式制作；成片必须由用户审核后才能高清导出」。onetake 预设下：方案审核（概念与节拍表）承担分镜审核，成片审核承担交付审核；不设首镜闸门。文档需同步说明该规则按预设 flow 落地。
- 平台阶段枚举 `Stage = 'plan' | 'keyframes' | 'storyboard' | 'production'`，`statusForStage` 与 `routes/projects.ts` 的 `phaseStatus` 以固定 stage 名为键；新增 `comp` 产物引擎不新增 stage 名，只是在预设 flow 中跳过 `keyframes`/`storyboard`。

## 考虑过的方案

### 方案 1：预设声明 `flow` + 现有渲染器新增 `comp` 引擎（选定）

- `PresetDefinition` 增加可选 `flow?: Stage[]`，缺省为 `['plan','keyframes','storyboard','production']`；onetake 预设为 `['plan','production']`。
- `workflow/machine.ts` 用 `flow` 决定 `approve(plan)` 的下一阶段、`assertProductionGate` 的上一闸门、`revise` 的返修/作废范围；`routes/projects.ts` 的 `phaseStatus` 与 `workflow.transitions` 不变。
- `studio-artifacts.json` 新增 `{"engine":"comp","comp":"skills_producer/comp/comp.html","audio":"skills_producer/comp/mix.wav"}`；`IndexedArtifactAdapter` 识别为 `comp` 引擎并用 `safeFile` 校验；`RemotionRenderer.render` 遇 `comp` 产物时调用 Skill 自带的 `scripts/render.py`（草稿默认、`--final` 为 4K60），复用 `validateVideo` 与 `runVisualQa`。
- 优点：改动集中在预设、适配器、收集器、渲染器与工作流闸门；默认预设行为逐字不变；onetake 原生能力（`__motion` 自适应采样、`--plate`、`read_gate`）原样保留。
- 缺点：渲染器类变成三种引擎的分派点；需要给 comp 产物补一套 `storyboard.json`（节拍表映射）。

### 方案 2：为 onetake 单独实现一个 Renderer 适配器（不选）

- `config/adapters.json` 只有一个 `renderer` 槽位，需要改成按预设挑选渲染器并同步改 `Workflow` 的 `renderer` 接线。隔离性略好，但增加配置复杂度，而现有渲染器本来就是 `timeline`/`native` 分派点。
- 不选原因：收益小、改动面反而大。

### 方案 3：把 onetake 的方法论接进平台共享时间轴引擎（不选）

- 把 `lib/motion.js` 动作翻译成 `packages/motion-library` 组件，产物走 `timeline.json`。
- 不选原因：丢掉 onetake 真正有价值的部分（一镜到底的 carry 设计、真实快门运动模糊、`probe/verify` 验收、Python 工具链），且本质上是重写它而不是接入它。

## 设计

### 1. 预设与免责声明

`apps/server/src/skills/presets.ts` 新增：

```ts
onetake-complete: {
  id:'onetake-complete', title:'onetake 一镜到底动效短片', skillId:'onetake',
  experimental:false,
  description:'…（说明：适合 10–30 s 产品/功能动效短片，一镜到底；方案审核后直接出草稿，成片审核后 4K60 导出）',
  requires:['workflow','visual_design','storyboard','motion_recipes'],
  optional:['sound_design','asset_guidance'],
  nativeEditor:'generic',
  flow:['plan','production'],
  styleLibrary:null,
  guidance:[…]
}
```

`packages/shared/src/types.ts`：`PresetId` 加入 `'onetake-complete'`，`PresetDefinition.flow?: Stage[]`。`presetForSkill`/`assertPreset` 无需变化。

预设标题与描述面向非专业用户，用结果说话（「一镜到底的动效短片」），不暴露内部阶段名。

### 2. OnetakeAdapter

`apps/server/src/skills/onetake.ts`，继承 `NativeSkillAdapter`（`apps/server/src/skills/native.ts` 已提供定位、manifest、能力检测），但覆盖 `prepareTask`/`validateOutput`/`validatePlan`，生成 onetake 专属任务书而不套用 Remotion 的 `sharedRules` 与 `prepareWorkspace`。

- 定位：`id:'onetake'`，`env:'ONETAKE_PATH'`，候选 `~/.claude/skills/onetake`、`~/.agents/skills/onetake`。
- `required`（全部为公开仓真实存在）：`SKILL.md`、`lib/motion.js`、`lib/ui_kit.js`、`looks/looks.json`、`templates/comp.html`、`scripts/render.py`、`scripts/probe.py`、`scripts/stills.py`、`scripts/verify_promo.py`、`scripts/analyze_ref.py`、`scripts/music_map.py`、`scripts/sfx_palette.py`、`references/rhythm.md`、`references/reference-deconstruction.md`、`references/motion-library.md`、`references/composition.md`。
- `capabilities`（均由真实文件路径检测）：workflow (`SKILL.md`, `references/rhythm.md`), visual_design (`looks/looks.json`, `references/composition.md`), storyboard (`references/rhythm.md`, `references/reference-deconstruction.md`), motion_recipes (`lib/motion.js`, `references/motion-library.md`), sound_design (`scripts/sfx_palette.py`, `scripts/music_map.py`), asset_guidance (`scripts/record_footage.py`, `scripts/step_record.py`, `references/product-demo.md`)。
- 环境依赖检测放进 `check()` 的 `notes`：python3 可执行、ffmpeg 可执行、`python3 -c "import playwright, numpy, PIL"` 是否可用；缺 `scipy`/`opencv-python` 单独提示「部分分析与验收脚本不可用，Agent 须如实说明」。`notes` 同时包含许可证提示「PolyForm Noncommercial 1.0.0：仅限非商业用途」。
- `describe()`：`phases` 仅作进度展示：`plan`（概念与节拍表，`platform:'plan'`）、`compose`（合成 HTML 与草稿渲染，`platform:'production'`）、`delivery`（成片审核与高清导出，`platform:'export'`）。`checkpoints` 声明 `[{id:'delivery', title:'成片交付审核', stage:'production', description:'onetake 成片交付确认；平台负责最终审批与高清导出'}]`，避免默认的「首镜」措辞漏到 onetake 项目。`plan` 检查点沿用平台缺省标题「创作方案审核」或声明 `{id:'plan', title:'创作方案与节拍表确认', stage:'plan'}`。
- `runtime()`：返回 `{}` 或仅 `workbenchLabel` 缺省；不提供 Workbench 与 captureCommand（页面录制由 Skill 自带 `record_footage.py` 按需运行，Agent 在任务目录内调用）。
- `compRenderer()`：返回 `{script: <abs>/scripts/render.py, python:'python3'}`，供渲染器定位 Skill 自带脚本。

**任务书要点（各阶段）**：

- 平台边界统一：以 Skill 的 `SKILL.md`、`references/`、`scripts/`、`templates/comp.html` 为准；只写当前任务目录；不修改 Skill 目录、平台代码、数据库与审批记录；不代用户审批；不自启外部任务。
- 平台适配产物（必须产出，否则平台无法收集与审核）：
  - 规划阶段写 `creative-plan.json`（schemaVersion 2，满足现有 `validateCreativePlan`：understanding/style/scenes/skillSources/assets，scene 对应节拍表的段；可附加 `onetake` 字段承载三概念、所选概念、look、节拍表原文、参考片分析数字）。`script` 提供时按现有 `validateScript`。
  - 制作阶段写 `storyboard.json`（平台适配：`schemaVersion:1`、fps/宽高、`scenes[]` 按节拍表每拍一条 `id/startFrame/durationFrames/narration/design/assets`，`narration` 无口播时为空字符串）、`comp.html`（以及 `look.js`、`motion.js`、素材等全部在任务目录内）、可选 `mix.wav`/`sfx.wav` 音轨、以及 `studio-artifacts.json`：
    ```json
    {"engine":"comp","storyboard":"storyboard.json","comp":"comp.html","audio":"mix.wav"}
    ```
    `audio` 可省略。
- 流程与 onetake 原生步骤一一对应：
  - **plan**：按 §1（有参考片先 `analyze_ref.py` 拆数字）→ §2 三概念（写进 `creative-plan.json` 并可在本轮用统一交互协议请用户选一个；用户授权则按 Skill 规则推荐）→ §3 节拍表（节奏与 carry）→ look 选择（`look.py list`/`from-shot`）→ 产出方案。不写 `comp.html`、不渲染成片。
  - **production（首次）**：写 `comp.html` 及 `comp` 依赖（`look.py apply` 生成 `look.js`、复制 `lib/motion.js`/`lib/ui_kit.js`、字体与素材引用项目 `public/assets`）；按 Skill 规则用 `stills.py`/`probe.py`/`verify_promo.py`/`legible.py` 自检（脚本可用时），声效按公开版工具（`sfx_palette.py`/`music_map.py`）制作并在缺失项如实说明；产出 `storyboard.json`、`studio-artifacts.json`、音轨。**不要运行 `render.py --final` 也不导出 MP4**，平台负责用 `render.py` 渲染 1080p30 预览并交用户审核，导出时平台以 `--final` 渲染 4K60。
  - **production（返修）**：按返修意见修改 `comp.html` 等，保持整片连续与已批准的时长/画幅（除非用户要求改时长）；重跑自检；如实说明改了什么。
  - **conversation**：复用平台创作对话规则（维护 `creative-script.json`），提示词中带上 onetake 的流程边界。
- `validateOutput(result, stage)`：委托 `validateArtifact`；`validatePlan` 委托 `validatePlan`（`creative-plan.json` 仍须满足平台方案结构）。`motion` 字段建议用 `none`（不注册 `motionLibrary`，避免动效卡校验误判）。

### 3. `studio-artifacts.json` 的 comp 引擎与收集器

`apps/server/src/artifacts/collector.ts` `normalize`：

- 引擎判定增加 `index.comp`：`engine = index.engine || (index.timeline?'timeline':index.remotion?'native':index.comp?'comp':has('storyboard.json')?'timeline':'native')`。显式 `engine:'comp'` 也可。
- comp 引擎要求：`studio-artifacts.json` 含 `comp` 相对路径，`safeFile(workDir, comp)` 通过；`audio` 若存在也 `safeFile`；`storyboard` 必须存在并通过 `validateArtifact`；`preview` 仍可选。
- 返回 `comp: <comp相对路径>`、`audio: <audio相对路径|null>`，并断言 `comp` 存在；`engine==='comp'` 时没有 `source`/`timeline`。
- `discover` 已收集任务目录内全部文件并算哈希（`comp.html`、`look.js`、`motion.js`、`mix.wav` 等自然进入指纹），无需改。`_frames/` 属于渲染输出，渲染器把输出写到 `.studio-render/` 下（已被 `excluded` 排除），不进入指纹。

### 4. 渲染器 comp 分派

`apps/server/src/artifacts/renderer.ts` `RemotionRenderer`：

- `render(cwd, a, output, quality)`：`a.renderEngine==='comp'`（或 `a.compPath` 存在）时走 `renderComp`。
- `renderComp`：
  - 读取 `a.compRenderer = {script, python}`（由工作流在收集后从 Skill 适配器 `compRenderer()` 注入，不写在用户产物里）。
  - 输出先写到 `path.join(cwd,'.studio-render', quality==='final'?'final-comp.mp4':'preview-comp.mp4')`，然后复制到调用方要求的 `output`（保证 `_frames/` 落在 `.studio-render/_frames`，不污染任务根目录）。
  - 参数：草稿 `[script, comp, '--out', tmp]`；成片 `[...,'--final']`；存在音频时加 `['--sfx', audio]`。cwd 为项目任务目录。`run()` 复用 `agents/process.ts`（超时可配）。
  - `render.py` 退出码非 0 时抛出带 stderr 摘要的错误（含 `read_gate` 失败原因）。
  - `validateVideo`：comp 预览按 `a.fps`/`a.width`/`a.height` 校验；comp 成片按 3840×2160@60 校验（`render.py --final` 固定 4K60），不再因与分镜 30fps 不同产生误报警告。产物时长仍与 `storyboard.json` 总帧数/fps 校验，容差沿用现有 0.15 s。
  - `styleFrames`：沿用现有从预览抽 3 帧。
  - `renderScene`：对 comp 产物明确抛错「一镜到底的 comp 成片不支持按镜头单独重渲」。
  - `describeRevision`：`engine` 增加 `'comp'`。
  - `check()`：现有 `checkEngine()`/native 检查不变；comp 依赖在 Skill 适配器 `check()` 报出。
- 工作流侧：
  - `tick()` 收集产物后，`artifactManifest.engine==='comp'` 时设置 `artifact.renderEngine='comp'`、`artifact.compPath=artifactManifest.comp`、`artifact.compAudio=artifactManifest.audio`、`artifact.compRenderer=await skill.compRenderer?.()`，不走 `buildTimelineProject` 与 `ensureNativePublicAssets`（无 Remotion 根）。
  - 复核/切换版本等分支（`machine.ts` 里现有 `timeline`/`native` 两分支处）增加 comp 对应赋值。
  - 其余 `runVisualQa`（按节拍 scenes 抽帧、黑帧/冻结检测）、预览复制、审批哈希逻辑保持通用。

### 5. 工作流按 flow 执行闸门

不写死 Skill 名，全部由 `assertPreset(project.preset).flow`（自定义配置回退默认 flow）：

- 工具函数 `flowFor(project)` 返回 `Stage[]`；`nextStage(flow, stage)`、`prevStage(flow, stage)`。
- `create`：config 仍为四个 stage 写入（避免破坏 `config.stage` 读取处），但 flow 之外的 stage 不会被入队。
- `approve(id, stage)`：
  - `plan` 批准后入队 `nextStage(flow,'plan')`：默认流为 `keyframes`，onetake 为 `production`；`materialStrategyConfirmation` 仅在下一阶段为 `keyframes` 时触发（该弹窗的语义是「生成关键帧前」，onetake 无关键帧阶段）。
  - `keyframes → storyboard`、`storyboard → production` 仅对包含这两个 stage 的流生效；`production → export` 不变。
  - 对不在 flow 中的 stage 调用 `approve` 抛错。
- 闸门 `assertProductionGate`（`workflow/production.ts`）：`stage==='plan'` 放行；任何后续 stage 都要求 `plan` 已批准且哈希一致；`production` 额外要求其前一个检查点（`prevStage(flow,'production')` 对应 checkpoint：storyboard 或 plan）已批准且哈希一致。对 onetake，`prevStage` 是 plan，plan 批准即放行 production。
- `revise(id, stage, …)`：
  - `stage==='production'` 的返修：存在 `sceneId` 时仍校验；但 comp 引擎（`revision.artifact?.renderEngine==='comp'`）或 flow 无关键帧/首镜时，整片返修直接入队 production（`repairOnly` 仅在支持单镜重渲的引擎下生效）；`visualNotes`/新增素材导致的 `stage='keyframes'` 提升仅当流含 keyframes。
  - `downstreamToDrop` 与 `invalidateApprovals` 的 stage 列表按 flow 过滤（onetake：返修 plan 作废 plan+delivery；返修 production 只作废 delivery）。
  - `replan` 同理按 flow 清理下游并重新入队 plan。
- `tick()` 中 `job.stage==='keyframes'` 分支对 onetake 不会被触发；`job.stage==='production'` 的「首镜/分镜已批准」校验改为按 flow 的闸门；`targetSceneId` 校验仅在流含 keyframes/storyboard 时生效。
- 审片意见派发 `dispatchReviewNote`：comp 产物不支持单镜重渲，`renderScene` 抛错前拦截——对 comp 产物改为把意见（含节拍 id 与时间点）作为整片 `production` 返修入队，重渲整片草稿后回到待审；UI 的审片工作台仍显示节拍列表与整片预览，不提供「单镜版本重渲」。
- `routes/projects.ts` 的 `phaseStatus`：对 onetake manifest.phases 的 `platform` 仅用 `plan`/`production`/`export`，现有分支可正确推导（plan→revisions.plan；production→revisions.production 待审/已批；export→COMPLETED）；`plan/approve` 路由保留 `styleFrames` 风格帧确认逻辑不强制（无风格帧时跳过）。`preset` 切换路由的 stage 循环保持四 stage 写入但值一致。

### 6. UI 影响（最小）

- 创建页：预设列表来自 `/api/presets`，新预设自动出现；`presetCapabilities` 中能力检查、许可证与依赖 notes 显示在现有 `CapabilityPanel`/notes 位置。
- 项目页 `ProjectReview.tsx`：`ProductionReview` 现有逻辑在 `keyframesRevision` 不存在且无 `storyboardRevision` 时 `stage='keyframes'` 会落入关键帧视图——需改为：当 `p.checkpoints?.storyboard` 不存在且无 `keyframes`/`storyboard` revision、仅有 `plan` 批准（即流无首镜闸门）时，等待 `production` 结果，并直接以 `production` revision 进入审片（`stage='production'`，审批动作 `final/approve`，标题取 `delivery` 检查点）。不新增页面，不改 ReviewWorkbench 主体；comp 产物审片时禁用单镜返修/重渲按钮并显示「整片返修」文案。
- `ProjectProgress`：`statusText` 中「等待制作结果」文案自然适配；`jobStageLabels` 不变（onetake production 显示「整片制作」）。
- 其余页面（CreativeAnalysis 方案审核、CreativeScript、AgentConversation、Assets）沿用现有接口，无需分 Skill 分支。

### 7. 文档

- `AGENTS.md` 与 `README.md`：说明审核闸门按预设 flow 执行；onetake 预设为「方案审核 → 成片审核 → 高清导出」，其余预设保持方案 → 分镜/首镜 → 成片 → 导出；补充 onetake 许可证与依赖说明、`ONETAKE_PATH` 环境变量。

## 验证

- 单元测试（`test/`，无需真实 Skill/Agent）：
  - 适配器：注册表含 `onetake`；定位与必要文件校验（用临时目录 fixture）；`check()` 报告缺失依赖与许可证提示；`compRenderer()` 返回真实脚本路径；`prepareTask` 产出不包含 Remotion 规则且包含 comp 产物契约。
  - 收集器：`engine:'comp'` 索引被接受，`comp` 缺失/越界被拒，`storyboard.json` 仍被 `validateArtifact` 校验。
  - 工作流 flow：onetake 预设下 `approve(plan)` 直接入队 `production`、不触发 `materialStrategy`、`production` 在 plan 未批时被拒；`production` 完成后开 `delivery` 检查点；返修 plan 作废 delivery；`keyframes/approve` 被拒；默认预设行为与现有测试逐项一致（现有测试不改通过）。
  - 渲染器 comp 分派：用假的 `compRenderer` 脚本（或 mock `run`）验证参数拼装（`--final`、`--sfx`、输出路径位于 `.studio-render/`）、失败退出码抛错、`renderScene` 明确拒绝；`validateVideo` 对 4K60 成片不误报帧率警告。
  - 前端构建与类型检查通过。
- 真实冒烟（可选、需本机安装 onetake 与 Python 依赖）：用一个最小 `comp.html`（纯色/一段文字，`__meta` + `__seek`）跑 `render.py` 经平台收集器与 `RemotionRenderer` 渲染 2 秒草稿，验证 ffprobe 与视觉 QA。未执行时如实标注，不把单元测试说成真实 Skill 成片验收。
- 按项目要求运行 `npm test`、`npm run build`、`npm run typecheck`。
