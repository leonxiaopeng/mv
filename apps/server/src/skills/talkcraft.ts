import {access,readFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {createRequire} from 'node:module';
import {assert,validateArtifact,validatePlan} from '../../../../packages/shared/src/contracts.ts';
import type {MotionRecipe,SkillManifest} from '../../../../packages/shared/src/types.ts';
import {capability,composeManifest,detectCapability,exists,globFiles} from './detect.ts';
export const skillRoot=process.env.TALKCRAFT_PATH||path.join(os.homedir(),'.codex/skills/video-talkcraft');
export const runtimeRequire=createRequire(path.join(skillRoot,'runtime/package.json'));

const platformBoundary=`平台只负责规范流程、阶段审批、版本与产物适配；创作方法、执行标准与检查方式以 Talkcraft Skill 自身的 SKILL.md、references、scripts、template 和 workbench 为准。`;
const workbenchNote=`Skill 原生工作台（含多轨实时看板）由平台托管：不要自行运行 link-project.sh、启动/关闭 dev server 或改写 Skill 目录；按 SKILL.md ⑤-1/⑤-2 先把合成骨架与契约文件落盘并持续保存，平台会在骨架就绪后自动接入并打开 Skill 原生多轨工作台（?tracks），每次存盘后由 Skill 工作台自动刷新。不要写当前任务目录之外的文件，不要改写 Skill state、控制代码、审批记录或数据库。`;

const planRules=`本阶段由 Talkcraft Skill 主导：${platformBoundary}按 SKILL.md 及其 references/scripts/template 完成口播与字幕整理、语义与素材梳理、镜头草案和视觉方向；用户输入只作为补充约束。可按 SKILL.md 运行本阶段需要的 Skill 脚本和检查，中间产物只写在当前任务目录。
阶段边界：本阶段不写动画源码、不建 Remotion 工程、不导出成片；方案经用户批准后进入关键帧阶段。${workbenchNote}
先读取 skills_producer/context/asset-manifest.json（平台已用 FFprobe/FFmpeg/文本解析提供类型、时长、画幅、字幕条数、视频关键帧），不需要逐文件写识别声明、description 或 assetNotes。按 Skill 的素材整理方法，把真实上传素材按用途归组并规划到镜头（主口播与字幕、IP/角色/产品图、证据截图、录屏、贴图装饰、音频/SFX、待补素材），写清每个镜头实际使用哪些真实素材即可；多个音频不能按文件顺序随意认定主口播，无法识别的文件在需要时说明原因，不伪造。
平台审核适配产物：在工作目录根写 creative-plan.json，供平台方案审核页展示：
{"schemaVersion":2,
 "understanding":{"summary":"一段话概述素材组成、主口播与关键素材（不逐文件描述）","narrationAsset":"主口播的精确相对路径（无口播则省略）"},
 "script":{"source":"口播/字幕/文稿来源的相对路径","format":"narration|subtitle|script","text":"整理后的口播稿（保留原意与事实）","paragraphs":[{"narration":"一句/一段口播原文","startSeconds":0,"endSeconds":6.2,"sceneId":"s01","onScreen":{"prompts":["画面需要展示的提示词或文字"],"keywords":["关键词"],"notes":"口播之外的补充说明"},"visualIntent":"这一段为什么这样拍、画面表达建议","materials":[{"path":"真实素材相对路径","startSeconds":0,"endSeconds":4.5,"note":"素材用途"}],"questions":["AI 无法确定、需要与用户讨论的问题"]}],"sentences":[{"text":"一句口播","startSeconds":0,"endSeconds":3.2,"sceneId":"s01"}],"questions":["脚本级待讨论问题"],"notes":"缺失、时间不确定或需要用户补充的地方"},
 "style":{"direction":"视觉方向与参考依据","references":["实际读取的参考文件名"],"notes":"取舍与风险"},
 "assets":{"existing":["skills_producer/context/asset-manifest.json 中的资产 id"],"needs":[{"id":"n1","kind":"image|video|webpage|audio|graphic|document","description":"具体要什么","purpose":"哪一镜、承担什么叙事作用","scenes":["s01"],"status":"existing|to_retrieve|to_generate|to_animate|unavailable","assetId":"已有素材的 id（仅 status=existing）","providerHints":["允许来源"],"licenseNote":"授权风险"}]},
 "scenes":[{"id":"s01","purpose":"这一镜在叙事里承担什么","narration":"本镜口播原文或空字符串","visual":"画面怎么变化、镜头怎么走","durationSeconds":6,"assets":["public/assets 下的相对路径"],"assetRefs":["n1"],"motion":[{"kind":"motion_recipe","skill":"video-talkcraft","id":"实际存在且已读过的卡片 ID"},{"kind":"remotion_graphic","note":"自绘内容"}]}],
 "skillSources":["实际读过并采用的 Skill 文件，如 references/cinematography.md、references/cards/xxx.md"],
 "capabilityUse":[{"capability":"motion_recipes","sources":["实际读过的相关文件"],"note":"为什么用它"}],
 "openQuestions":["不阻塞的备注；需要用户拍板的问题必须通过统一交互协议提出，不要写在这里代替提问"]}
硬性要求（只约束平台适配字段，不替代 Skill 的创作方法）：
- skillSources 只列所选 Skill 自身目录下的资源（如 SKILL.md、references/cinematography.md、references/cards/<id>.md）；不要把工作目录里平台注入的文件（skills_producer/context/motion-registry.json、skills_producer/context/asset-manifest.json、creative-script.json、素材文件）写进 skillSources，这些写在 capabilityUse 或 script 字段中。
- scenes 覆盖整支视频，id 稳定且唯一；durationSeconds 之和与主口播音频时长接近（无口播时按内容估时）；不要写 frame 编号，那是下一阶段的事。
- script 必须基于真实素材整理：字幕/文稿/口播音频里能确认的内容写进 text 与 paragraphs/sentences（带 startSeconds/endSeconds 与 sceneId，时间来自真实字幕或音频时长）；没有可读文稿、字幕或口播时明确写 notes 说明缺失，并通过交互询问用户补充，不得编造口播稿。
- 创作脚本（script）由所选 Skill 按其专业创作规范主动整理：结合口播、字幕、录屏、图片、代码等真实素材理解并匹配素材，用户不必逐项标注；至少体现按语义段落整理的口播及起止时间、口播之外的画面提示词/关键词/补充说明、各段适合使用的素材路径及片段、创作意图与画面表达建议、AI 无法确定而需要与用户讨论的问题。可按 Skill 规范增加字段，不要用固定模板替代 Skill 的方法；已有录音的真实口播原文与时间必须保留，视觉表达可以持续优化。脚本是贯穿后续分镜、视觉设计与制作并可继续由用户编辑或对话修订的动态文档（平台会同步为 creative-script.json）。
- 静态预览设计产物以 Talkcraft Skill 自身的定义为准：若 SKILL.md/references 定义了预演或风格帧产物，按 Skill 规范产出即可，平台会自动适配发现 Skill 原生产物（也可在 creative-plan.json 的 style.frames 索引路径帮助平台定位）。若 Skill 未定义这类产物，本阶段不要复制模板帧或运行 rsvg-convert 转码；平台会依据 scenes[].assets 与真实上传素材合成静态预览帧，并在页面明确标注为平台兜底。请把镜头真实素材引用写准确。
- 每个场景的 assets 只能写 skills_producer/context/asset-manifest.json 中真实存在、已分析的素材路径，或本轮通过 skills_producer/context/asset-finder.mjs 下载到上传目录 found/... 并写入 skills_producer/context/found-assets.json 的真实文件（使用工具返回的 relativePath）；缺的东西写进 assets.needs，禁止把“待检索/待生成”写成现有文件。
- status=existing 的需求必须用 assetId 指向 skills_producer/context/asset-manifest.json 里真实的资产 id。不要在 understanding.assetNotes 逐文件写说明；素材应用通过 scenes[].assets 与镜头设计体现，未使用的素材不必逐条声明。
- 动效建议必须在你实际检测到的 motion_recipes 能力范围内：motion_recipe 的 id 必须真实存在于 references/cards-index.json（或本轮读过的 references/cards/<id>.md）；需要真实网页/图片的写 to_retrieve；图形动画写 remotion_graphic；无动效写 none。不得凭名称编造卡片 ID，不得写 kinetic-title/caption-stack 等平台时间轴组件名。
- 需要真实网页截图、图片或视频而当前没有的：先尝试用工作目录 skills_producer/context/asset-finder.mjs 检索/获取公开授权素材（见工具说明），成功下载后在方案中按真实 relativePath 引用；确实检索无结果、没有合适授权或工具不可用时写 to_retrieve（说明尝试过的来源）或 unavailable（说明原因），不要伪造。
- 不需在方案中写 style.options；平台会提供推荐风格卡片供用户选择并即时重新生成真实素材预览。
Skill 里要求“先确认风格/分镜再制作”的步骤由平台审核按钮承接；需要用户确认或补充时，可使用统一交互协议提问并等待回答，不必限于固定节点或固定问题；openQuestions 可用于记录不阻塞的备注。
风格与素材使用：风格约束来自用户创作要求、用户选择的模板/风格参考与参考图片、以及 Skill 按口播推导的默认规则；上传素材是创作素材与事实证据。每个镜头都要说明真实图片/录屏/图表/音频等素材如何参与画面；每镜在 visual 中用一句话写清入场/变化/落定的画面意图，详细关键帧设计留给用户确认预演后的 keyframes 阶段。只有确实没有合适素材时，才使用通用图形并在方案说明缺口。`;

const conversationRules=`只执行创作对话协作阶段：以 Talkcraft Skill 的创作规范与工作目录素材为依据，响应用户补充的创作意图、画面文字、素材匹配、表达优化或问题。
工作目录有 creative-script.json（当前动态创作脚本）、skills_producer/context/asset-manifest.json（真实素材分析）以及存在时的 creative-plan.json / skills_producer/context/approved-storyboard.json。必须主动把能落实的修改写入工作目录的 creative-script.json，而不是只给修改建议；可按 Skill 规范增加字段，不受固定模板限制。已有录音或字幕的真实口播内容（paragraphs[].narration 与起止时间、sentences、text）保持原文与时间，只优化画面提示词/关键词/补充说明/素材片段/创作意图/待讨论问题；没有已有录音时才可按用户意图整理口播表达。素材只引用真实存在的路径，不编造文件或素材 ID。${workbenchNote}需要用户拍板时按统一交互协议提问。完成后回复简短修改摘要。`;

const keyframesRules=`本阶段由 Talkcraft Skill 主导：${platformBoundary}依据已批准的 creative-plan.json（方案快照）执行 Skill 的关键帧/分镜设计流程，输出完整分镜 JSON、Skill 原生 SHOTBOOK 与每镜关键帧静态设计。可按 SKILL.md 使用它的 references、scripts 与静态检查工具；中间产物只写当前任务目录。
阶段边界（平台在此设置关键帧/分镜审核点）：本阶段不要写 TSX/JSX/Remotion 动画源码，不要创建 Remotion 工程、package.json、studio-artifacts.json 或 timeline.json，不要运行 Remotion 渲染或构建，也不要安装依赖。${workbenchNote}
阅读工作目录的 creative-script.json（动态创作脚本），与分镜/关键帧保持内容一致；如实际设计需要补充画面提示词、关键词、补充说明、素材片段或待讨论问题，可直接更新 creative-script.json 交由平台同步；已有录音的真实口播原文与时间范围必须保留，只优化视觉表达，脚本格式不要受固定模板限制。
必须保留方案中每个镜头的 id 与叙事意图；确需删除、合并或新增镜头时在最终摘要说明原因，平台会把缺口作为审核警告交给你在返修时补齐。若关键帧阶段确实需要用户决定风格、结构或素材取舍，按统一交互协议向用户提问并等待回答；方案与关键帧审批本身仍由平台审核流程负责。
素材范围与多样性：creative-plan.json（已批准方案副本）的镜头 id、叙事意图、口播与用户已确认的视觉路线必须保留；素材不必局限于 plan.assets.existing，可从 skills_producer/context/asset-manifest.json 里全部真实存在且已分析的素材中，为每镜选择最贴切的文件（优先落实方案 scenes[].assets，可补充 manifest 中尚未使用的图片、榜单截图、视频关键帧等）。方案中 to_retrieve/unavailable 的素材不得冒充存在。路线限制：若方案/用户明确选择“纯 MG”或明确排除 mp4 录屏，则不得把 mp4 动态录屏放进镜头，但要在最终摘要列明哪些视频因路线被排除；若方案没有明确排除录屏且素材库有视频，必须检查这些视频的 skills_producer/context/asset-manifest.json 关键帧并判断是否用于对应镜头，不能默认忽略。缺素材时按 Skill 指引并可使用工作目录的 skills_producer/context/asset-finder.mjs 检索公开真实素材（下载后引用工具返回的 found/... relativePath）；仍无结果再用已有素材或动效表达同一内容并写进 design；整镜确实无法表达的才写 assetRequests:[{kind:'image'|'video',description:'具体缺什么'}]。
按 SKILL.md 做素材分配：每镜至少安排一个承担本镜信息的专属素材（截图、录屏关键帧、模型卡、图表、角色特定动作等）或明确的构图/主体变化；连续镜头可以承接视觉语言，但不要把同一套背景、胶带、印章、贴纸、字体原样铺满所有镜头，通用装饰只作陪衬。返修 task.targetSceneId 时只改该镜并保留其他镜头原样。
SHOTBOOK（Skill 原生流程核心产物，必须产出）：按 references/shotbook-example.md 与 references/shot-design.md 在 skills_producer/ 下写 skills_producer/shotbook.md（可同时写 skills_producer/shotbook.json）：§0 写 G0 风格档、版式节奏表与全局系统；逐镜写层矩阵、节拍锚定、输入类型、选用卡片 ID 与蒙皮行（卡名 → 改了什么皮）。写完整 storyboard.json 时在顶层写 shotbook:'skills_producer/shotbook.md'（路径指向真实文件）。
动效：落实方案给该镜的动效建议；从 references/cards-index.json 选真实存在的卡片 ID（可读 references/cards/<id>.md 确认），在 scene.motionRefs 写卡片 slug；可另写 motionNote 说明蒙皮与组合。需要理解卡片结构时可按 Skill 规范读取对应卡片源码/说明。不得写 kinetic-title/caption-stack 等平台时间轴组件名，不得凭名称编造卡片 ID。
写完整 storyboard.json（平台审核适配格式；不需要 studio-artifacts.json；顶层需带 shotbook 字段）：
{"schemaVersion":1,"fps":30,"width":1920,"height":1080,"scenes":[{"id":"s01","startFrame":0,"durationFrames":90,"narration":"口播","design":"画面与动效设计（含入场/动作峰值/落定三个节点）","assets":[],"motionRefs":[],"keyframes":["skills_producer/design-keyframes/s01/01-入场.svg","skills_producer/design-keyframes/s01/02-中段.svg","skills_producer/design-keyframes/s01/03-落定.svg"]}]}
时间轴从 0 连续，帧数按 fps 与方案 durationSeconds/口播时长换算；素材使用 public/assets 下的相对路径（scenes[].assets 写相对 assets 的路径，如 D01/图.png）。
关键帧设计要求：每个镜头都要给出至少 2–3 个关键节点的静态关键帧设计（入场/动作中段/落定），真实使用 public/assets 中该镜引用的素材；用 SVG/PNG/JPG/WebP 均可，把每镜关键帧放在 skills_producer/design-keyframes/<sceneId>/<序号>-<节点>.svg|png|jpg|jpeg|webp，并在 storyboard.json 每个 scene 的 keyframes 中列出相对路径。关键帧是静态设计示意，不是 Remotion 动画实现。
按 SKILL.md 完成必要检查并产出全部产物（storyboard.json + 所有关键帧图片 + SHOTBOOK）后结束并回复摘要。若 task.targetSceneId 有值，本轮只修改该镜的设计与关键帧，其他镜头的内容、顺序、时长、素材与关键帧保持原样，输出仍保留完整分镜。`;

const storyboardRules=`本阶段由 Talkcraft Skill 主导：${platformBoundary}工作目录里的 skills_producer/context/approved-storyboard.json 是用户已经确认的关键帧与分镜 JSON（来自 keyframes 阶段），creative-plan.json（方案快照）是已批准创作方案。依据已批准分镜与 SHOTBOOK，按 SKILL.md ⑤-1/⑤-2 先搭好可运行的原生 Remotion 合成骨架与拆解契约文件，再实现首镜样板并输出可运行工程与 studio-artifacts.json 索引；必须交付原生 Remotion 工程，不允许用共享 timeline.json 占位替代。不要重新设计或改动已批准分镜的 fps、画幅、scenes 的 id/startFrame/durationFrames/narration/design/assets/keyframes 等结构（可在该结构上写首镜 implementation/代码）。
${workbenchNote}
其余镜头保留已批准分镜内容和占位实现即可（待整片制作时再补齐），不要为其余镜头写完整动画，也不要导出最终 MP4。关键帧已在上一阶段确认；不要重新生成关键帧或重写整套分镜。按 SKILL.md 完成必要的首镜验证；若首镜实现确实需要用户决定风格/结构/素材取舍，按统一交互协议提问并等待；方案、关键帧与首镜审批由平台审核流程负责。
合成骨架（SKILL.md ⑤-1/⑤-2）：至少落盘 shots.json、shots.ts、Main.tsx、scenes/index.ts、Subtitles.tsx、sfx.ts、timing.ts、camera.tsx 与 public/ 根配音文件，并持续保存；平台监听这些契约文件，骨架齐全后自动接入并打开 Skill 原生多轨工作台，之后你的每次存盘（shots/场景/sfx.ts/字幕）都会自动同步到工作台，你不需要也不能自行运行 link-project.sh 或 npm run dev。其余镜头用占位实现，缺 sfx.ts 等契约文件会导致工作台无法进入多轨。
动效：沿用已批准分镜与 SHOTBOOK 的选卡与蒙皮行；对 scene.motionRefs 中的每个卡片 ID，先读 references/cards/<id>.md 与 template/cards/<id>.tsx，理解动效结构和参数后复制到原生工程内按蒙皮行适配（保留运动命门与时序），并在 studio-artifacts.json 的 motionSources 写 {卡片ID: 工程内卡片源码相对路径}。没有合适卡片时才新写，并在 motionNote 说明；工作目录 skills_producer/context/motion-registry.json 的 motionSkill.cards 列出当前 Skill 的真实动效卡（ID、说明、源码相对路径 sourcePath）；platformComponents 只用于显式写 timeline.json 的共享时间轴引擎。不得写 kinetic-title/caption-stack 等平台时间轴组件名，不得只在 design 里写卡名冒充复用。
阅读 creative-script.json（动态创作脚本）保持工程与脚本一致；发现脚本中画面表达、素材片段或说明需要补充时可更新 creative-script.json（保留已有录音的真实口播原文与时间范围，只优化视觉表达）。
输出标准分镜 JSON（在已批准分镜基础上补全实现信息，不改变已确认字段），并写 studio-artifacts.json 索引，格式 {shotbook:"skills_producer/shotbook.md",storyboard:"原生输出目录/storyboard.json",remotion:{root:"原生输出目录/remotion",entry:"src/index.tsx",componentModule:"src/video.tsx",componentExport:"Video",compositionId:"Video"},motionSources:{"card-slug":"原生输出目录/remotion/src/cards/card-slug.tsx"},preview:"原生输出目录/preview.mp4"}。所有路径都必须指向实际文件，preview 和 componentModule 可省略，已有 MP4 可直接索引；只有提供 componentModule 并命名导出纯视频组件才能接入实时 Player，index.tsx 仍注册同一个组件。也兼容根目录 artifact.json + src/index.tsx + src/video.tsx 形式。使用 registerRoot 和 Composition 注册 Video。产物格式：{schemaVersion:1,fps:30,width:1920,height:1080,entry:'src/index.tsx',compositionId:'Video',scenes:[{id:'s01',startFrame:0,durationFrames:90,narration:'口播',design:'画面与动效设计',assets:[],motionRefs:['card-id'],keyframes:['skills_producer/design-keyframes/s01/01-入场.svg'],implementation:{engine:'remotion',componentId:'Scene01'}}]}。时间轴连续，时长匹配口播。可使用 react、remotion 和共享 runtime 已有依赖；不得安装依赖或创建 node_modules。素材使用 public/assets 下的文件配合 staticFile。必须生成能真实播放的首镜 Remotion 动画，不能用静态图冒充。不要写工作目录之外的文件。`;

const productionRules=`本阶段由 Talkcraft Skill 主导：${platformBoundary}基于工作目录内的 skills_producer/context/approved-storyboard.json 与 creative-plan.json（已批准方案快照），按 SKILL.md ⑤ 一次完成整片所有镜头的正式制作，不要逐镜分批、不要只处理首镜或把其余镜头留在待制作/占位状态。沿用已批准的工程结构、首镜风格与关键帧设计，复用已有源码与真实动效配方，一次补齐所有镜头的真实可渲染实现；保留已批准分镜的 fps、画幅及 scenes 中 id/startFrame/durationFrames/narration/design/assets 字段不变，不重新设计或改动已批准的结构。可按 SKILL.md 运行需要的渲染/检查脚本，但所有中间产物只写当前任务目录，不导出最终 MP4，不写工作目录之外的文件。
${workbenchNote}
阅读 creative-script.json（动态创作脚本），制作中如发现画面文字、素材片段或创作说明需要补充可更新 creative-script.json 保持与成片一致（已有录音的真实口播原文与时间范围必须保留，只优化视觉表达）。复用真实配方并记录来源：对每个 scene.motionRefs 中的卡片 ID 读取 references/cards/<id>.md 与 template/cards/<id>.tsx，沿用或按 SHOTBOOK 蒙皮行适配到原生工程（保留运动命门），并在 studio-artifacts.json 的 motionSources 登记工程内卡片源码相对路径；不得写平台时间轴组件名，不伪造素材或音频。若工程符合 Workbench 契约，保留其可编辑模块和 overrides.json，不覆盖用户在 Workbench 的参数修改。输出标准分镜 JSON 与 studio-artifacts.json 索引（格式同上一阶段，包含 shotbook 与 motionSources），时间轴连续，时长匹配口播。不得安装依赖或创建 node_modules，素材使用 public/assets 下的文件配合 staticFile。`;
const productionRepairRules=`本阶段只做 production 阶段的单镜返修（task.sceneId），按 Talkcraft Skill 的规范只修改实现这一镜所需的源码与素材引用，其他镜头的内容、实现、顺序、时长与素材保持原样，不要重做整片；工作目录里的 skills_producer/context/approved-storyboard.json 是整片的已批准结构。阅读 creative-script.json；如本镜返修补充了画面文字、素材片段或说明，可同步更新 creative-script.json（保留已有录音的真实口播原文与时间范围，只优化视觉表达）。保留已批准分镜的 fps、画幅及 scenes 中 id/startFrame/durationFrames/narration/design/assets 字段不变；不要重新设计或改动已批准的结构。复用真实配方并记录来源：若本镜涉及卡片，读取对应 references/cards/<id>.md 与 template/cards/<id>.tsx 并确认工程内卡片源码与 studio-artifacts.json.motionSources 一致；不得写平台时间轴组件名，不伪造素材或音频。沿用已批准工程结构与本目录已存在的源码；若工程符合 Workbench 契约，保留其可编辑模块和 overrides.json，不覆盖用户在 Workbench 的参数修改。输出仍保留完整分镜 JSON 与 studio-artifacts.json 索引（格式同上一阶段），时间轴连续，时长匹配口播。不得安装依赖或创建 node_modules，素材使用 public/assets 下的文件配合 staticFile，不导出最终 MP4，不写工作目录之外的文件。${workbenchNote}`;

// Rules are loaded on demand per stage; the prompt only points at the index
// files instead of inlining the whole rule library into every task.
const stageIndex={plan:['SKILL.md','references/design-language.md','references/cinematography.md','references/taxonomy.md','references/broll-sources.md','references/cards-index.json'],keyframes:['SKILL.md','references/shot-design.md','references/layout.md','references/shotbook-example.md','references/cards-index.json'],storyboard:['SKILL.md','references/shot-design.md','references/layout.md','references/shotbook-example.md','references/cards-index.json','template/cards/<选中的卡>.tsx','references/cards/<选中的卡>.md'],production:['SKILL.md','references/cinematography.md','references/cards-index.json','template/cards/<选中的卡>.tsx']};

export class TalkcraftAdapter {
 id='video-talkcraft';
 // Machine-readable workflow contract: Talkcraft produces a native Remotion
 // project with a SHOTBOOK and real card sources instead of timeline placeholders.
 nativeWorkflow={engine:'native' as const,requiresShotbook:true,enforceMotionCards:true,enforceMotionSources:true};
 options:any;
 root:string;
 constructor(options:any={}){this.options=options;this.root=path.resolve(options.root||skillRoot)}
 async locate(){await access(path.join(this.root,'SKILL.md'));return this.root}
 async cardFiles(){return globFiles(this.root,'references/cards',/\.md$/)}
 async manifest():Promise<SkillManifest>{
  const root=await this.locate();
  const workflow=await detectCapability(root,[['SKILL.md'],['references/shot-design.md','references/shotbook-example.md','references/cinematography.md']]);
  const visual=await detectCapability(root,[['references/design-language.md'],['template/motion-systems/theme.ts','template/motion-systems/backdrop.tsx']]);
  const storyboard=await detectCapability(root,[['references/shotbook-example.md','references/shot-design.md'],['references/cards-index.json']]);
  const assetGuidance=await detectCapability(root,[['references/broll-sources.md'],['references/host-footage.md']]);
  const cards=await this.cardFiles();
  const cardSources=cards.slice(0,2);
  const motion=capability(cards.length>0,cardSources,`references/cards 下 ${cards.length} 张动效卡`,{kind:'cards',count:cards.length});
  const sound=await detectCapability(root,[['scripts/sfx_check.py','references/review-protocol.md']]);
  const editor=await detectCapability(root,[['workbench/scripts/link-project.sh'],['scripts/workbench_contract_lint.py'],['workbench/src/App.tsx']]);
  const resources=[
   ...cards.map(file=>({path:file,kind:'card'})),
   ...(await globFiles(root,'references',/\.md$/)).filter(file=>!cards.includes(file)).map(file=>({path:file,kind:'reference'})),
   {path:'SKILL.md',kind:'entry'},
  ];
  const capabilities={
   workflow:capability(workflow.available,workflow.sources,workflow.detail),
   visual_design:capability(visual.available,visual.sources,visual.detail),
   storyboard:capability(storyboard.available,storyboard.sources,storyboard.detail),
   asset_guidance:capability(assetGuidance.available,assetGuidance.sources,assetGuidance.detail),
   motion_recipes:motion,
   sound_design:capability(sound.available,sound.sources,sound.detail),
   native_editor:capability(editor.available,editor.sources,editor.detail),
  };
  return composeManifest({
   id:this.id,name:'video-talkcraft',root,capabilities,resources,
   phases:[
    {id:'script',title:'① 文案',description:'口播稿与字幕/文稿核对，整理动态创作脚本',reads:['SKILL.md'],outputs:['creative-script.json'],platform:'plan',kind:'auto'},
    {id:'voice',title:'② 配音输入 + 字级时间戳',description:'使用成品配音或按 Skill 规则生成配音，并产出字级时间戳与 timing',reads:['SKILL.md'],outputs:['timing.json'],platform:'plan',kind:'auto'},
    {id:'assets',title:'③ 素材',description:'素材整理、语义标注、素材模式与素材体检',reads:['references/broll-sources.md','references/host-footage.md'],outputs:['skills_producer/context/asset-manifest.json'],platform:'plan',kind:'auto'},
    {id:'shotbook',title:'④ SHOTBOOK 层矩阵',description:'按镜头三面分层工作单与层矩阵产出 SHOTBOOK、选卡与蒙皮行',reads:['references/shot-design.md','references/shotbook-example.md','references/cards-index.json'],outputs:['skills_producer/shotbook.md','storyboard.json'],checkpoint:'platform:keyframes',platform:'keyframes',kind:'approval'},
    {id:'implementation',title:'⑤ 实现（全局系统 → 首镜先做先确认 → 其余镜头）',description:'先搭合成骨架与全局系统，首镜经用户确认后实现其余镜头',reads:['references/cinematography.md','template/cards/<选中的卡>.tsx'],outputs:['storyboard.json','shots.json','studio-artifacts.json'],checkpoint:'platform:storyboard',platform:'storyboard',kind:'approval'},
    {id:'render',title:'⑥ 渲染',description:'分段渲染、单镜预览、整片预览与抽帧检查',reads:['SKILL.md'],outputs:['preview.mp4'],platform:'production',kind:'auto'},
    {id:'review',title:'⑦ 三重验收（机器闸全过 + 1 轮审片修 P0/P1）',description:'执行 Skill 检查、机器闸与审片返修',reads:['references/review-protocol.md'],outputs:['review'],platform:'production',kind:'auto'},
    {id:'delivery',title:'⑧ 交付（可选续审 ≤3 轮）',description:'成片交付审核、可选续审与高清导出',reads:['SKILL.md'],outputs:['output/final.mp4'],checkpoint:'platform:delivery',platform:'export',kind:'approval'},
   ],
   checkpoints:[
    {id:'style-proof',title:'风格与首镜确认',stage:'storyboard',description:'Talkcraft 的首镜风格确认纳入平台分镜审核，由平台记录'},
    {id:'shot-approval',title:'SHOTBOOK 逐镜审核',stage:'storyboard',description:'SHOTBOOK 是分镜审核的输入，审批权在平台'},
    {id:'workbench-save',title:'Workbench 编辑结果回传',stage:'production',description:'Workbench 保存会失效成片审批并重新渲染预览'},
   ],
   detail:'流程规范、DESIGN 视觉语言、分镜规范与 108 张动效卡是主要能力；Workbench 是其原生编辑器。',
  });
 }
 async phases(){return (await this.manifest()).phases}
 async describe(){return this.manifest()}
 async cardIndex(){return JSON.parse(await readFile(path.join(await this.locate(),'references/cards-index.json'),'utf8'))}
 async motionLibrary():Promise<MotionRecipe[]>{
  const index=await this.cardIndex();
  return index.cards.map((card:any)=>({id:card.slug,name:card.title,category:card.category,description:card.oneliner,source:card.code,preview:true,previewKind:'html' as const,thumb:existsSync(path.join(this.root,'gallery/thumbs',card.slug+'.png')),inputs:(card.inputs||[]).map((input:any)=>input.type)}));
 }
 async motionPreview(id:string){if(!/^[a-z0-9-]+$/.test(id)||(await this.motionLibrary()).every(card=>card.id!==id))throw new Error('动效不存在');return {file:path.join(await this.locate(),'demos',id,'index.html'),mime:'text/html; charset=utf-8'}}
 async motionThumb(id:string){if(!/^[a-z0-9-]+$/.test(id)||(await this.motionLibrary()).every(card=>card.id!==id))throw new Error('动效不存在');const file=path.join(await this.locate(),'gallery/thumbs',id+'.png');if(!existsSync(file))throw new Error('该动效没有缩略图');return {file,mime:'image/png'}}
 async templateLabels(){return {cardTitle:'官方动效卡 / 风格示例',cardHint:'来自 Talkcraft Skill 自带 gallery 的动效配方卡与实时 demo；选择后作为动效气质与风格参考，复用时平台会要求 Agent 读取真实卡片。'}}
 async motionAsset(parts:string[]){if(!parts.length||parts.some(part=>!/^[a-z0-9.-]+$/.test(part)||part==='..'))throw new Error('无效动效资源');const ext=path.extname(parts.at(-1)||'');const mime={'.css':'text/css','.js':'application/javascript','.webm':'video/webm'}[ext];if(!mime)throw new Error('不支持的动效资源');return {file:path.join(await this.locate(),'demos/_lib',...parts),mime}}
 // The experimental preset claims Talkcraft cards can be dropped into another
 // Skill's Remotion project. That is only true if each card is self-contained:
 // no renderer-specific imports, no aliases, no external assets.
 async selfContainedCards(){
  const root=await this.locate();
  const files=await globFiles(root,'template/cards',/\.tsx$/);
  const offenders:string[]=[];
  for(const file of files){
   const source=await readFile(path.join(root,file),'utf8');
   const imports=[...source.matchAll(/^\s*import[^'"]*['"]([^'"]+)['"]/gm)].map(match=>match[1]);
   const bad=imports.filter(specifier=>!['react','remotion','react-dom'].includes(specifier)&&!specifier.startsWith('./')&&!specifier.startsWith('../'));
   if(bad.length)offenders.push(`${file} 依赖 ${bad.join('、')}`);
  }
  return {ok:offenders.length===0,detail:offenders.length?`${offenders.length} 张卡不能直接复用：${offenders.slice(0,3).join('；')}`:`${files.length} 张卡只依赖 react/remotion，可作为源码复制进其他 Remotion 工程`};
 }
 async check(){const manifest=await this.manifest();const missing=Object.entries(manifest.capabilities).filter(([,value]:any)=>!value.available).map(([key])=>key);return {id:this.id,stages:['plan','keyframes','storyboard','production'],path:await this.locate(),version:manifest.version,capabilities:Object.fromEntries(Object.entries(manifest.capabilities).map(([key,value]:any)=>[key,value.available])),...(missing.length?{notes:['缺少能力：'+missing.join('、')]}:{})}}
 stageIndex(stage:string){return (stageIndex as any)[stage]||stageIndex.plan}
 async prepareTask(task:any){
  const root=await this.locate();const manifest=await this.manifest();
  const rules=(task.stage==='conversation'?conversationRules:task.stage==='plan'?planRules:task.stage==='keyframes'?keyframesRules:task.stage==='storyboard'?storyboardRules:task.sceneId?productionRepairRules:productionRules)+'\n如果需要用户决定，必须立即发出统一交互协议并暂停当前轮；不要把阻塞问题写入摘要、openQuestions 或 creative-script.questions 后继续推进。只有不需要用户决定时，才回复完成摘要。';
  const styleNotes=[task.template?`用户从 Skill 官方资源中选择的风格参考：${JSON.stringify(task.template)}。请以 Skill 自身文件为准读取对应资源（若含 source 路径请打开该文件），再结合素材与用户要求适配，不要机械照搬演示内容。`:'',task.styleReferences?.length?`参考图片位于 ${task.styleReferences.map((ref:any)=>ref.path).join('、')}；仅用于配色、构图、字体或质感参考，不要当作成片素材直接插入。`:''].filter(Boolean).join('\n');
  return `读取 ${root}/SKILL.md，按当前阶段引用真实 references 和 template/cards 资源。你是创作执行器，外部程序管理审批；Skill 原生多轨工作台由平台托管，平台会在合成骨架就绪后自动接入并打开，不要自行启动、关闭或改写 Skill 目录与流程状态。需要用户决定时，可使用统一交互协议提出交互请求（question/choice/clarification/approval/revision_request，单个或多个问题、单选/多选/自由回答都可以），平台会暂停并在用户回答后继续当前阶段；问题与选项应基于当前项目真实内容；用户已回答或授权由你推荐的事项不要重复询问，也不要重复请求平台已有的方案/分镜/成片审核。
动效与渲染路径：工作目录 skills_producer/context/motion-registry.json 的 motionSkill.cards 列出当前 Skill 的真实动效卡（ID、说明、源码相对路径 sourcePath）；platformComponents 只用于显式写 timeline.json 的共享时间轴引擎。Talkcraft 制作走原生 Remotion 路径：在 scene.motionRefs 写真实卡片 slug，读取 references/cards/<id>.md 与 template/cards/<id>.tsx 后复制/适配进原生工程（按 SHOTBOOK 蒙皮行改皮，保留运动命门），并在 studio-artifacts.json.motionSources 登记工程内卡片源码相对路径；不得把 kinetic-title 等平台组件名当作 Skill 卡，不得凭名称伪称复用；没有合适卡片才新写并在 motionNote 说明。关键帧阶段按 SKILL.md ④/⑤流程产出 SHOTBOOK 与关键帧设计；卡片源码可按 Skill 规范读取，正式动画实现留到首镜/制作阶段。
\n当前任务：${JSON.stringify({...task,analysis:undefined,assetManifest:undefined,approvedPlan:undefined,approvedStoryboard:undefined,skillManifest:undefined,conversation:undefined})}\n技能能力（本地检测）：${JSON.stringify(Object.fromEntries(Object.entries(manifest.capabilities).map(([key,value]:any)=>[key,{available:value.available,count:value.count??value.sources.length}])))}\n本阶段可参考：${this.stageIndex(task.stage).join('、')}（按 Skill 流程自行决定实际读取范围）\n分镜与制作阶段优先查当前 Skill 的真实动效库与源码，再决定复用、组合或新写；复用时在 scene 写 motionRefs:['卡片 ID']，新写可写 motionNote，不得凭名称伪称复用。用户指定某镜动效时只调整该镜。\n若 task.targetSceneId 有值，本轮只修改该镜设计；其他镜头的内容、顺序、时长与素材保持原样，输出仍保留完整分镜。返修意见中的 sceneId 指定镜头，visualNotes 是口播没有提及但画面需要展示的内容，assets 是本次新加素材的相对路径；按镜头落实，并在本轮产物的 design 与素材引用中体现。不要把 visualNotes 冒充口播原文。\n${styleNotes}\n${rules}\n请按需读取工作目录中的 approved-plan.json、skills_producer/context/approved-storyboard.json 和 skills_producer/context/asset-manifest.json。\n最终只回复完成摘要：完成项、未完成项、缺失素材和已做的真实检查。`;
 }
 validateOutput(result,stage){return validateArtifact(result,stage)}
 validatePlan(result){return validatePlan(result)}
 // Claude Code confines file tools to the working directory; the Skill is outside it.
 async readDirs(){await this.locate();return [this.root]}
 async compatibility(){
  const manifest=await this.manifest();
  const checks=[
   {id:'skill-available',ok:true,detail:`${manifest.name} ${manifest.version}`},
   {id:'motion-recipes',ok:manifest.capabilities.motion_recipes.available,detail:manifest.capabilities.motion_recipes.detail},
   {id:'storyboard',ok:manifest.capabilities.storyboard.available,detail:manifest.capabilities.storyboard.detail},
   {id:'runtime',ok:await exists(path.join(manifest.root,'runtime/package.json')),detail:'Remotion 共享运行时'},
  ];
  return {compatible:checks.every(check=>check.ok),verified:true,checks,report:checks.map(check=>`${check.ok?'PASS':'FAIL'} ${check.id} · ${check.detail}`).join('\n'),generatedAt:new Date().toISOString()};
 }
}

export const __test={assert,skillRoot};
