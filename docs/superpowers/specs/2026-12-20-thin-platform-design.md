# 平台变薄 · 设计

日期：2026-12-20

## 平台的核心意义

平台不是“给 Skill 套一层 UI”，它只在直接使用 Skill 做不到或做起来很痛的地方存在：

1. **让用户当导演，不当操作者。** Agent 在终端里跑时人只看日志；平台应该把人的参与压缩到导演决策：看方案、看预览、圈注镜头、批准、导出。直接对话里用户只做了一次创意选择，这就是默认体验的目标。
2. **可靠的长任务执行。** 渲染/导出独立于 AI 会话：真实进度（帧数/worker/剩余时间）、无进展看门狗、硬超时、进程组清理、帧级续渲。**任何时候失败都必须保留现场并说清已经产出了什么**，绝不出现“跑了两三小时什么都没有”。渲染、导出、重渲一律不调用 AI。
3. **审批与交付完整性。** 批准绑定产物哈希，导出校验批准后的哈希，返修自动失效审批，Agent 不能替用户批准。直接对话里 Agent 可以悄悄改文件，没有审计链。
4. **共享工具箱，而不是共享规则。** 一份 runtime、浏览器、Python/ffmpeg、页面截图、素材检索、音效选材、公共素材库只解析一次，任何 Skill/Agent 都能用；平台不规定怎么用。
5. **跨项目沉淀。** 素材库、版本历史、审片意见、任务队列不随一条聊天线程结束而丢失。
6. **可脱离平台。** 项目目录保持 Skill 原生布局，原生命令与 Skill 脚本能直接运行；用户随时可以拿同一目录回 Codex 用同一个 Skill 继续。平台是附加控制面，不是中间商。

**反退化底线**（任何一条破了，就说明不如直接用 Skill）：

- 平台出问题时退化为与直连 Skill 持平：错误明确、已产出文件保留、可续跑、不要求重新读规则。
- 任何 AI 失败都保存 sessionId；重试优先 `resume` 同一会话；续跑提示不再重灌完整规则；不从头重新检查工程。
- 渲染全程可见：进度→真实帧数/worker/剩余时间；日志无新进展超过阈值自动中止并报告（无进展看门狗）；超时杀干净进程组；完整帧保留并续渲；失败错误里写明已完成的帧数。
- 阶段开始前预检 runtime/工具，不在任务中途才报 `Cannot find module`。
- 平台提示只包含：阶段边界、平台消费的适配产物契约、交互协议、工具位置。不包含 Skill 方法，不禁止 Skill 原生目录和状态文件。
- 在 `docs` 或运行记录里能对比每次运行的耗时、token、交互次数、重试次数，回退了看得见。

## 意图与为什么

用户的核心诉求：**平台不要干预 Skill 和 LLM 本身的能力**。平台的定位是治理与共享工具，不是替 Skill 写创作规则。

一次可直接对比的真实运行：

- **Codex 直连 + onetake**（`~/.codex/sessions/2026/12/20/rollout-...01a29147...jsonl`，10:28–10:59，25 分钟）：Agent 自己安装 Skill、用平台共享的 Python/Playwright 截图、用 `music_map.py` 选曲、按 `SKILL.md` 写 `film/comp.html` 和 `score.py`、调用 `render.py --workers 6` 5 分半渲完 30 秒 1080p 成片，1 次用户交互，1 个连续会话，`verify_promo.py` 全过。全程只有 Skill 一套规则。
- **平台运行**（`data/studio.db`）：`测试多Agent协作` 跑了 5 小时失败（keyframes 25 轮、106 万 token 后 API 502，session 未保存，重试变成新会话；storyboard 因 `@remotion/bundler` 找不到直接失败；另一次 sandbox 退出 143）。`协作` 成功但被切成 4 个 job，每个阶段重新灌一遍平台规则。onetake 渲染在平台里没传 `--workers`，在 macOS 桌面上 `auto_workers()` 退化到 1 个 worker，且没有帧级续渲与超时。

平台当前削弱了 Skill：

1. `workflow/prompts.ts` 的 `workspaceGovernance` 禁止 Skill 独立版流程目录（`00_本期控制/`、`state.json`、`HANDOFF.md` 等），并要求“Skill 文档中的旧路径按这个映射理解，不要照搬”；`skills/native.ts` 与 `skills/table-video.ts` 也禁止 `init-project/workflow apply`。`table-video` 的 `SKILL.md` 恰恰依赖这些目录和命令。`workflow/hygiene.ts` 还把 Skill 原生目录记为“不在允许清单”的异常项。
2. `skills/talkcraft.ts`（39KB）、`skills/native.ts`（30KB）、`skills/onetake.ts`（14KB）在平台侧重写了 Skill 的创作方法（分镜规范、素材分配、动效卡适配、阶段检查），与 `SKILL.md` 重复甚至冲突；`creative-stage.ts` 再追加阶段说明、对话历史、素材策略等多段文字。
3. 各阶段是独立 job；任何非超时错误都丢弃 session（`job-runner.ts:40` 只处理 `ProcessTimeoutError`），重试 `retry()` 拿不到 sessionId。
4. 平台声称的“共享 runtime / 共享工具”没有真正打通：`talkcraft.ts` 与 `editors/talkcraft.ts` 默认指向 `~/.codex/skills/video-talkcraft`（runtime 不完整），`engine.ts` 指向 `~/.agents/...`（另一份），两份 runtime 已漂移；复制到项目的 `page-capture.mjs` 用 `createRequire(import.meta.url)` 在项目目录下找不到 `puppeteer-core`，因为 Agent 环境没有 `NODE_PATH`。

## 目标

- Skill 按自己的 `SKILL.md` 写自己的目录、状态文件、运行自己的脚本；平台只在需要审批、版本与渲染时读取平台适配产物。
- 平台提示只保留：当前阶段边界（不做什么）、平台消费的适配产物契约、审批/交互协议、共享工具在哪里。创作方法一律引用 `SKILL.md`，不在平台重写。
- 失败不丢上下文：任何 Agent 错误都保存 sessionId；重试/交互回答优先 `resume`，续跑时不再灌一遍完整规则；comp 渲染失败/超时保留完整帧并续渲，且过程可观测（真实帧数、worker、剩余时间）。
- 共享工具箱真正可用：一份 runtime、Node/Python/浏览器/ffmpeg/素材检索/页面截图/音效/公共素材库通过环境变量和只读脚本对任何 Skill/Agent 可用，不规定用法。
- 用真实失败和真实 onetake 渲染做回归，不再只靠单元测试。

## 架构改动（不是只改提示词）

### 1. 连续会话：一个项目一个 Agent 会话，而不是每个阶段重开

- 新增 `project.agentSession = {agent, skill, sessionId, stage, at}`：任何创意阶段记录到 sessionId 就立即写入（`onSession` 回调，进程被杀也不丢）。
- 下一阶段入队/启动时，若 agent 与 skill 未变，自动带上上一阶段的 sessionId。Agent 以 `resume` 运行，任务消息是**阶段切换短消息**（当前阶段边界 + 适配产物契约 + 本阶段任务 JSON），不重复灌 `SKILL.md` 规则、不重复解释已批准方案；只有无可用 session（首阶段、换 agent/skill、session 记录丢失）时才发完整任务书。
- 任何错误（超时、API 502、沙箱退出、模块缺失）都保存 `job.sessionId`/`resumeSessionId`；`retry()` 优先恢复同一 session。交互回答沿用 job.sessionId 并 `resume`。
- 这样平台从“4 个独立 job、每次从零解释”变成“1 个持续会话 + 4 个阶段闸门”，与 Codex 直连的上下文连续性一致。

### 2. 进度可观测与无进展看门狗

- `run()`（`agents/process.ts`）增加 `onLine` 已有的基础上支持 `stall` 配置：每次子进程有输出刷新 `lastActivity`；可选的“进度解析器”从输出提取进度（对 comp 渲染解析 `done/N` 帧数）。超过阈值没有新输出/没有新帧时终止进程组并抛出带 `progress` 的错误（`ProcessStalledError`/`RenderStalledError`）。
- comp 渲染：`compRenderTimeoutMs` 保留硬超时；新增 `STUDIO_RENDER_STALL_MINUTES`（默认 15）作为无进展看门狗。错误信息写明“已渲染 done/total 帧，完整帧保留在 ai_runtime/comp-render/<key>/_frames”。
- 前端已有 `parseRenderProgress` 显示真实帧数/worker/预计剩余；API 继续通过 job.log 提供，无需新增推送通道。
- Agent 任务仍用 2 小时硬超时，但每收到一条模型/工具事件就更新 session，并在超时错误中带上 resume 信息。

### 3. 渲染续跑：无 AI 重试

- 渲染器错误统一为带 `renderRetryable: true` 的错误；`job-runner` 在 catch 时记录 `job.resumeSessionId`（若有）与 `renderRetryable`。
- `retry()` 对可续跑渲染（comp 超时/看门狗/中断）传 `resumeRenderFromJobId`；`creative-stage` 在该模式下核验检查点与当前收集的 manifest 摘要一致后**跳过 Agent**，直接调用渲染器；渲染器按内容哈希定位 `ai_runtime/comp-render/<key>/`，其中已有 `_frames/`，自动传 `--resume` 补齐剩余帧。
- 删除 `creative-stage` 中已失效的 `render-backup-*` 路径逻辑，改为单一事实来源：`render-checkpoint-<jobId>.json` + content-key 目录。
- 任务结束的临时目录清理只删 `.studio-*`，不删 `ai_runtime/comp-render/` 与 `ai_runtime/codex-state/`、`claude-state/`；续跑所需帧和会话因此天然保留。

### 4. 共享工具箱：一份解析、所有 Agent/Skill 共用

- 新增 `apps/server/src/runtime/paths.ts`：集中解析 `runtimeModules`（优先 `REMOTION_RUNTIME_PATH`，再 `~/.agents/skills/video-talkcraft/runtime/node_modules`（含 `@remotion/bundler` 校验）、repo `node_modules`、`~/.codex/...`）、Skill 根目录（`~/.agents/skills/<id>` 优先于 `~/.codex/skills/<id>`）、Chrome 路径、Node 模块搜索路径（runtime + repo + 各 Skill runtime/node_modules）。
- `engine.ts`、`legacy/runtime.ts`、`talkcraft.ts`、`editors/talkcraft.ts`、`sandbox.ts` 统一从这里取；不再各写一份默认路径（这正是 `@remotion/bundler` 消失的根因）。
- `toolEnvironment()` 注入 `NODE_PATH`（上述搜索路径，保留已有值）、`CHROME_PATH`；`page-capture.mjs` 显式按 `NODE_PATH` 查找 `puppeteer-core`，复制到项目目录后仍可运行。
- `doctor.mjs`/`engine-check` 输出每个工具的真实解析路径；缺失时报错包含修复方式（`npm run setup`）。启动时 `skillRegistry.refresh` 同款检查。

### 5. 脱离平台仍可继续

- 项目目录不做平台私有结构：Skill 原生目录/状态/脚本全部允许；平台产物只是追加的适配文件与 `ai_runtime/` 运行记录。
- 不在提示中禁止 Skill 的 `init-project`、`state.json`、`HANDOFF.md`；平台审计只做只读提示。
- 渲染缓存与运行态在 `ai_runtime/`，删除它不影响成片与 Skill 原生工程。

## 非目标

- 不改审批闸门、版本哈希、返修失效、产物收集与导出校验的语义。
- 不把 onetake 改成 Remotion，也不把 Talkcraft 改成时间轴。
- 不做 B（合并单阶段长会话）与 C（外部 Agent 工具化）的改造——A 里的“连续会话”已用 resume 达成同等上下文连续，不重做阶段与单镜返修语义。
- 不替 Agent 安装依赖，不修改 Skill 目录。

## 反目标（出现即算失败）

- 平台提示里再次出现与 `SKILL.md` 重复的创作方法，或不允许 Skill 原生目录/状态的规则。
- 一次失败后又需要 Agent 重新读全部规则、从头检查工程。
- 渲染挂住时前端只显示转圈，或重渲必须重新调用 AI。

## 约束与已核实事实

- `table-video` 的 `SKILL.md` 要求运行 `init-project`、写 `00_本期控制/HANDOFF.md`；`readDirs()` 授予 Skill 根目录只读权限（prepare/execute 兄弟入口已删除并并回主入口，平台不再读取兄弟目录）。
- onetake `render.py` 支持 `--workers`、`--resume`（跳过已有 `_frames/`）、`: {N} frames on {nw} workers` 与 `  done/N  seconds` 进度输出；`--final` 固定 60fps ×2。
- 现有未提交改动已提供：`comp-resume.ts`（按内容哈希隔离帧目录、完整 PNG 校验、`--resume`、worker/超时计算）、`renderer.ts` 传 `--workers`/超时/进度日志、`apps/web/src/components/render-progress.ts` 解析进度、`codex-session.ts`（lease、writer 冲突恢复）、`process.ts` 进程组超时、`job-runner.ts` 超时保存 sessionId。
- 本机共享工具：`python3`（playwright、numpy、PIL、scipy、cv2）、`ffmpeg`/`ffprobe`、`node`、Chrome；repo `node_modules` 有 `puppeteer-core`；runtime 在 `~/.agents/skills/video-talkcraft/runtime/node_modules` 完整，`~/.codex/...` 副本不完整。

## 方案

三条路线已在对话里比较：A 薄壳（选定）、B 合并为单阶段长会话、C 平台退化为外部工具。选 A：改动集中在提示词、Skill 适配器、会话/渲染恢复与工具环境，不重做阶段与返修语义。

### 1. 归还 Skill 的目录与状态权

- `workflow/prompts.ts` 的 `workspaceGovernance` 重写为“平台边界 + 目录约定（推荐，不是禁止）”：平台自己的审批/版本记录只在数据库与 `.studio/`；平台消费的适配产物路径（`creative-plan.json`、`storyboard.json`、`studio-artifacts.json`、`comp` 等）按适配器约定；Skill 自己要求的目录、状态文件、脚本与命令（如 `00_本期控制/`、`state.json`、`HANDOFF.md`、`init-project`）允许并鼓励按其 `SKILL.md` 使用；只需不修改平台控制代码、数据库、审批记录，临时文件优先放 `.studio-tmp/`。删除“旧路径按这个映射理解，不要照搬”。
- `skills/native.ts` 的 `sharedRules` 删除禁止 Skill state 流程的命令限制，保留“不写平台控制代码/审批记录、Skill 目录只读、Skill 自带工作台由平台托管（Talkcraft/Shotcraft）”。
- `skills/table-video.ts` 的 intro 删除路径映射与禁用 `init-project/workflow apply` 的整段，改为：按 `SKILL.md` 推进，Skill 状态由其自己管理；平台审核适配产物写到哪里。
- `workflow/hygiene.ts` 的 `EXPECTED_ROOT_DIRS` 加入 Skill 原生目录模式（`00_本期控制/`、`01_稿件/` … `07_交付/`）与常见 Skill 原生文件（`state.json` 除外不再点名），`auditWorkspace` 不再把这些记为异常；仍只读审计，不删除。
- `test/cleanup.test.mjs` 相应更新。

### 2. 平台只给契约与边界，不给创作方法

- 每个适配器 `prepareTask` 收敛为四段：
  1. **定位**：Skill 根目录、`SKILL.md` 入口、共享工具位置（一段短说明）。
  2. **阶段边界**：这一阶段不做什么（如方案阶段不写动画源码、不建完整工程、不导出成片；关键帧阶段不写 TSX/Remotion；制作阶段不导出最终 MP4、不安装依赖），以及当前阶段在 Skill 流程中的位置（引用章节，不展开方法）。
  3. **平台适配产物契约**：只保留平台真正消费的字段与最小 JSON 结构（`creative-plan.json` 的 `understanding/style/assets/scenes/skillSources`；`storyboard.json` 的 `scenes[]` 与 `shotbook`；`studio-artifacts.json` 的索引；comp 的 `engine/comp/audio`）。Skill 原生字段与格式不限制。
  4. **交互协议**：需要用户决定时输出 interaction JSON，不替用户审批。
- 删除适配器内重写的创作方法段落：Talkcraft 的素材多样性/逐镜设计方法/卡片适配步骤、Native 的长篇 plan/keyframes/storyboard 方法说明、onetake 的节拍表方法细节等；改为一行指针（如“分镜与关键帧按 `SKILL.md` §④ 执行；SHOTBOOK 与关键帧产物供平台审核页展示”）。
- `creative-stage.ts` 删除与适配器重复的 `planGuidance`/`planClarifyInline`（合并为一条 3–4 行的平台节点说明），保留：`resumeNote`（续跑更短）、answered interactions、素材策略（仅用户已确认时）、`outputDiscipline`、`sourceDiscipline`、重写后的 `workspaceGovernance`。`conversationNote` 压缩为一句。
- `skills/native.ts` 保留测试依赖的契约关键词（`creative-plan.json`、`统一交互协议`、`禁止安装或更新依赖`、关键帧边界、`approved-storyboard.json`），删除重复方法描述；同步更新 `test/adapters.test.mjs`、`test/onetake.test.mjs`、`test/creative-script.test.mjs` 中仅匹配旧措辞的断言。

### 3. 共享工具箱（平台的优势）

平台把“工具共享”做成一等能力，但不规定 Skill 怎么用：

- **统一 runtime 解析**：新增 `apps/server/src/runtime/paths.ts`（或复用 engine 导出）集中解析：Skill 根目录候选（`~/.agents/skills/<id>` 优先于 `~/.codex/skills/<id>`，环境变量覆盖）、`runtimeModules`（第一个含 `remotion/package.json` 与 `@remotion/bundler` 的目录）、repo `node_modules`、Chrome、python/ffmpeg 路径。`talkcraft.ts`、`editors/talkcraft.ts`、`native.ts`、`onetake.ts`（`compRenderer` 的 python）、`engine.ts`、`legacy/runtime.ts` 都从这里取，不再各自写默认路径。
- **Agent 环境注入**：`toolEnvironment()` 增加 `NODE_PATH`（runtimeModules + repo `node_modules` + 各 Skill 的 node_modules），使复制到项目的 `page-capture.mjs`/`asset-finder.mjs` 与 Skill 脚本解析共享依赖；继续传 `CHROME_PATH`、`SKILL_NODE_PATHS`。`page-capture.mjs` 的模块解析回退到 `process.env.NODE_PATH`；如本机只有 Python Playwright，不强行改写（记录为环境能力）。
- **共享工具说明只一行**：已有工具清单（共享 runtime 依赖、`skills_producer/context/asset-finder.mjs`、`page-capture.mjs`、`sfx-source.py`、`library-index.json`）以“可用工具（可选，按 Skill 需要）”短列表出现，不写成必须步骤；Skill 自己的脚本与平台工具由 Agent 按 `SKILL.md` 选择。
- **`npm run check`/启动预检**：校验 runtime 关键模块（`@remotion/bundler`、`@remotion/renderer`、`esbuild`）、Chrome、python 包、ffmpeg、`puppeteer-core`，缺失时给出修复命令（`npm run setup`），不再等任务跑到 storyboard 才失败。`talkcraft.ts` 未使用的 `runtimeRequire` 移除。

### 4. 不丢会话、不丢进度

- **任何错误都保存 session**：
  - `codex-runner`：`attempt` 中 `onLine` 捕获到 sessionId 时通过 `ctx.onSession?.(sessionId)` 立即落库（控制器被杀也能恢复）；抛出任何错误时 `Object.assign(error,{sessionId})`（不只是超时）。`claude-runner` 同样处理。
  - `job-runner`：catch 中 `if(typeof e.sessionId==='string') job.resumeSessionId=e.sessionId`，并且若 `job.sessionId` 已存在也写入 `resumeSessionId`。
  - `retry()`：`sessionId` 取 `failed.resumeSessionId || failed.sessionId`。
- **续跑不重灌规则**：`creative-stage` 检测到 `job.sessionId && job.resumeFromJobId` 时，提示词改为短续跑消息（任务 JSON 摘要 + “检查已有文件，从上次进度继续，遵守已读的 Skill 规则，不要重复已完成工作”），不再拼接完整 `prepareTask` 文本；没有可恢复 session 时仍发完整任务书（带 `resumeNote`）。
- **渲染进度与续渲**（沿用现有未提交改动并补齐）：路由把当前 job 的 `log` 已有进度暴露给前端（`render-progress.ts` 已解析 onetake 的 `N frames on M workers` / `done/N  seconds`）；`renderComp` 失败/超时后保留帧目录，`retry()` 的 `resumeRenderFromJobId` 路径跳过 Agent、核验产物与渲染脚本哈希后 `--resume`，不重新调用 AI。清理任务不得删除带 `_frames` 的渲染缓存目录（`.runtime/comp-render/<hash>` 不在 `JOB_TEMP_DIRS` 内，已满足）。检查 `creative-stage.ts:202-218` 的 `render-backup-*` 路径与实际失败路径一致，补测试覆盖。

### 5. 真实回归

- **异常路径回归**（基于 `测试多Agent协作` 的真实失败模式）：
  - 假 Agent 在 `keyframes` 抛带 sessionId 的非超时错误（模拟 API 502）→ `job.resumeSessionId` 保存 → `retry()` 带 `sessionId` → 续跑提示为短消息且不再包含完整规则。
  - runtime 缺模块时 `checkEngine` 在启动/任务前给出明确错误与路径（而非仅 `Cannot find module`）。
  - 假 Agent 产出最小 comp 工程 + 假 renderer 第一次超时、第二次收到 `resumeFrames` 与 `--resume` → 不再次调用 Agent。
- **真实工具回归**（不调用 AI）：用最小 `comp.html`（`window.__meta {dur:0.5,fps:10,w:320,h:180}`, `window.__ready`, `window.__seek`, `window.__motion`）调用真实 onetake `render.py --workers 2` 生成 5 帧短片并校验文件；验证平台 `renderComp` 传参、进度解析、中断后续渲。标记为需要本机 Python/Playwright，缺失时跳过并说明。
- **单元测试更新**：`cleanup.test.mjs`（Skill 原生目录不再报异常）、`adapters.test.mjs`（契约关键词保留、方法重复词删除）、`flow.test.mjs`、`onetake.test.mjs`。

## 需要做的文件清单

- `apps/server/src/workflow/prompts.ts`、`hygiene.ts`、`creative-stage.ts`、`job-runner.ts`、`project-ops.ts`
- `apps/server/src/skills/native.ts`、`talkcraft.ts`、`table-video.ts`、`onetake.ts`（提示词收敛）
- `apps/server/src/editors/talkcraft.ts`（runtime 根目录统一）
- `apps/server/src/agents/codex-runner.ts`、`claude-runner.ts`、`sandbox.ts`（session 保存、NODE_PATH）
- `apps/server/src/runtime/paths.ts`（新增）或 `apps/renderer/src/engine.ts` 导出扩展
- `scripts/page-capture.mjs`（NODE_PATH 解析）、`scripts/doctor.mjs` 或 `engine-check.ts`（预检）
- `test/cleanup.test.mjs`、`test/adapters.test.mjs`、`test/flow.test.mjs`、`test/onetake.test.mjs`、新增 `test/session-resume.test.mjs`、`test/onetake-render.test.mjs`（或合并到现有测试）

## 验收标准

- 平台提示中不再出现禁止 Skill 原生目录/状态或替代 Skill 方法的段落；Talkcraft/TableVideo 适配器任务书显著变短（目标：native 30KB → 契约与边界，不包含可执行的创作方法）。
- 任何错误后重试都带原 sessionId 续跑，续跑提示不含完整规则；失败重试不会让 Agent 重新读一遍所有规则。
- comp 渲染中断后重试不调用 AI、续渲剩余帧；前端显示真实帧数与剩余时间。
- `npm run check`、`npm run typecheck`、`npm run build`、`npm test` 全部通过；真实 onetake 最小 comp 渲染测试通过（或明确报告本机缺项）。
- 保留所有现有审批/版本/单镜返修测试不回归。

## 明确的取舍与留给实现的决定

- `workspaceGovernance` 仍保留“不要写平台控制代码/数据库/审批记录”和 `.studio-tmp/` 建议；不强制目录结构。认为这是治理边界，不是创作干预。
- Talkcraft/Shotcraft 的 Workbench 仍由平台启动与托管（现有集成能力），Skill 不会自己启动 dev server；提示只说明“骨架就绪后平台自动接入”，不展开操作步骤。
- 共享工具只有清单与环境变量，不强制调用顺序；素材检索工具不再用“先运行 --help”等长文占据任务书，改为一行路径与用途。
- 渲染进度依赖 onetake `render.py` 的日志格式；若 Skill 升级改动日志格式，`parseRenderProgress` 返回 null 时退回现有日志显示，不报错。
- `page-capture.mjs` 只用 puppeteee-core（本机已有）；Python Playwright 由 Skill 自己调用，不桥接。

## 追加原则：平台不限制创作本身（2026-12-20）

既然流程、方法、画面设计都来自 Skill，平台只保留四类硬失败，其余一律降级为审核提示（`reviewWarnings` / 返修意见 `hints` / 项目 `capabilityWarnings`），不中断制作：

**保留硬失败**
1. 审批、版本与哈希完整性：未批准不能制作/导出，批准后文件或版本变化，状态机检查点门禁（方案必审、成片必审、预设 flow 声明的门禁）。
2. 安全边界：路径越界/符号链接越界、上传目录限制、公开 http/https 下载限制、禁用内网地址。
3. 运行设施：共享 runtime 缺模块、Agent 执行器/渲染器报错、Agent 没产出任何可渲染产物、用户取消、配置项非法。
4. 平台控制面：不修改平台控制代码、数据库与审批记录；已有录音的真实口播原文不被覆盖。

**降级为提示**
- 契约兼容：`validatePlan`/`validateCreativePlan`/`validateScript`/`validateArtifact` 对 Skill 原生形状做补齐和修正（重复/缺失 ID 自动重编号、重叠/缺失 startFrame 自动重排、非法字段丢弃、非法补充链接过滤、缺 fps/画幅用默认值），不再抛错阻断。
- 创作偏差：画幅与项目比例不一致、方案无镜头、缺少关键帧、缺少 SHOTBOOK、未知动效配方（保留引用不剥离）、未登记素材、拆片对齐表不完整、单镜/全片返修改动其他镜头或时长、返修未套用所选素材/动效卡、时间轴编译回退、工作台预览画幅/帧率偏差。
- 流程弹窗与限制：方案批准后的素材策略弹窗移除（由 Skill 与对话处理）；同一阶段重试次数上限移除；Skill 声明的未建模创作模式可创建并记录 `creationModeNotice`；整片风格库允许任意预设选用；模板与当前 Skill 不一致仅提示。
- 技能包组织：`locate()` 只要求 `SKILL.md`，`required` 中缺失文件作为检查备注；`studio-artifacts.json` 中缺失的 SHOTBOOK / motionSources 条目仅提示；工作目录根下 Skill 原生条目仅记录日志。
- 审批界面：占位镜头、旧预览未刷新不再阻止用户批准，仍显示在审核页上由用户判断。

**取舍**：提示不代替用户判断，审核页持续展示 `reviewWarnings`、能力检查提示和返修 `hints`；审批与哈希完整性不放松。
