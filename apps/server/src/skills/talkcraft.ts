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

const planRules=`只执行 plan 阶段，不写任何动画源码、不建 Remotion 工程、不导出视频。Skill 负责创作：按 Skill 自身流程完成素材整理、口播稿/字幕/文稿梳理、镜头草案与视觉方向；平台只负责规范化、校验和渲染兜底，用户输入只作为补充约束。这一步产出 creative-plan.json：供用户审核的预创作方案及素材清单，不是最终分镜实现。这是“快速创作预演草稿”：先做出最小可用方案，详细分镜与关键帧设计留给用户确认后的 keyframes 阶段。
范围与时间预算（必须遵守）：
- 只读取 SKILL.md 和 1-2 个必要的规划/风格规则片段；不要读取 cards-index、动效卡源码、模板源码，也不要批量打开参考图或逐个查看素材；不要为匹配动效卡做调研（后续关键帧阶段再选卡）。
- 只产出 creative-plan.json：understanding.summary 一段话、script（基于真实字幕/文稿/口播稿）、简短 style.direction、assets.existing/needs、粗粒度 scenes（每镜 purpose 一句话；visual 用 1 句话写清画面意图，≤80字；durationSeconds；真实素材 assets 路径）。motion 可省略，只有方案/模板已明确时才写。
- 不要写详细分镜、逐帧动作脚本、动效实现、每镜 2-3 个关键节点设计或校验脚本；不要生成/复制/转码任何 style-frames 预览帧文件（平台会在几秒内用真实上传素材自动合成静态预览帧）；不要运行渲染、rsvg、图片合成、测试或 lint。
- 工具预算控制在 5 次命令/读取以内；如存在素材缺口需要调用工作目录 asset-finder.mjs，可额外使用最多 4 次检索/获取调用；写出 creative-plan.json 后立即结束并简短回复摘要，不要回头反复校验或打磨文风。目标是让用户尽快看到并确认关键帧：优先保证方案、script、镜头草案与静态帧及时产出，使用 grep/head/sed 只读取必要章节，不要通读全部 references/cards，不要逐个查看所有素材图片（最多看 2-3 张关键参考），不要运行渲染、测试或 lint；产物齐全后立即结束。
先读取 asset-manifest.json（平台已用 FFprobe/FFmpeg/文本解析提供类型、时长、画幅、字幕条数、视频关键帧），不需要逐文件写识别声明、description 或 assetNotes，也不要为了“识别素材”逐个打开/描述全部文件。你的核心任务是素材整理：结合真实口播/字幕/音频与 Skill 规则，把上传素材按用途归组并规划到镜头（例如主口播与字幕、IP/角色/产品图、证据截图、录屏、贴图装饰、音频/SFX、待补素材），写清每个镜头实际使用哪些真实素材即可。只按需打开少量关键素材（主口播/字幕、用户点名的 IP 角色或产品图、关键参考图）确认用法；多个音频不能按文件顺序随意认定主口播；无法识别的文件在需要时说明原因，不伪造。
然后规划整片：确定叙事结构、镜头顺序、每镜的口播、画面意图与时长，并从 SKILL.md / references / template 中给出视觉方向与动效建议。本轮必须先实际读取 SKILL.md 与本阶段用到的参考文件。
在工作目录根写 creative-plan.json（并在 plan.json 写同一内容）：
{"schemaVersion":2,
 "understanding":{"summary":"一段话概述素材组成、主口播与关键素材（不逐文件描述）","narrationAsset":"主口播的精确相对路径（无口播则省略）"},
 "script":{"source":"口播/字幕/文稿来源的相对路径","format":"narration|subtitle|script","text":"整理后的口播稿（保留原意与事实）","paragraphs":[{"narration":"一句/一段口播原文","startSeconds":0,"endSeconds":6.2,"sceneId":"s01","onScreen":{"prompts":["画面需要展示的提示词或文字"],"keywords":["关键词"],"notes":"口播之外的补充说明"},"visualIntent":"这一段为什么这样拍、画面表达建议","materials":[{"path":"真实素材相对路径","startSeconds":0,"endSeconds":4.5,"note":"素材用途"}],"questions":["AI 无法确定、需要与用户讨论的问题"]}],"sentences":[{"text":"一句口播","startSeconds":0,"endSeconds":3.2,"sceneId":"s01"}],"questions":["脚本级待讨论问题"],"notes":"缺失、时间不确定或需要用户补充的地方"},
 "style":{"direction":"视觉方向与参考依据","references":["实际读取的参考文件名"],"notes":"取舍与风险"},
 "assets":{"existing":["asset-manifest.json 中的资产 id"],"needs":[{"id":"n1","kind":"image|video|webpage|audio|graphic|document","description":"具体要什么","purpose":"哪一镜、承担什么叙事作用","scenes":["s01"],"status":"existing|to_retrieve|to_generate|to_animate|unavailable","assetId":"已有素材的 id（仅 status=existing）","providerHints":["允许来源"],"licenseNote":"授权风险"}]},
 "scenes":[{"id":"s01","purpose":"这一镜在叙事里承担什么","narration":"本镜口播原文或空字符串","visual":"画面怎么变化、镜头怎么走","durationSeconds":6,"assets":["public/assets 下的相对路径"],"assetRefs":["n1"],"motion":[{"kind":"motion_recipe","skill":"video-talkcraft","id":"实际存在且已读过的卡片 ID"},{"kind":"remotion_graphic","note":"自绘内容"}]}],
 "skillSources":["实际读过并采用的 Skill 文件，如 references/cinematography.md、references/cards/xxx.md"],
 "capabilityUse":[{"capability":"motion_recipes","sources":["实际读过的相关文件"],"note":"为什么用它"}],
 "openQuestions":["不阻塞的备注；需要用户拍板的问题必须通过统一交互协议提出，不要写在这里代替提问"]}
硬性要求：
- scenes 覆盖整支视频，id 稳定且唯一；durationSeconds 之和与主口播音频时长接近（无口播时按内容估时）；不要写 frame 编号，那是下一阶段的事。
- script 必须基于真实素材整理：字幕/文稿/口播音频里能确认的内容写进 text 与 paragraphs/sentences（带 startSeconds/endSeconds 与 sceneId，时间来自真实字幕或音频时长）；没有可读文稿、字幕或口播时明确写 notes 说明缺失，并通过交互询问用户补充，不得编造口播稿。
- 创作脚本（script）由所选 Skill 按其专业创作规范主动整理：结合口播、字幕、录屏、图片、代码等真实素材理解并匹配素材，用户不必逐项标注；至少体现按语义段落整理的口播及起止时间、口播之外的画面提示词/关键词/补充说明、各段适合使用的素材路径及片段、创作意图与画面表达建议、AI 无法确定而需要与用户讨论的问题。可按 Skill 规范增加字段，不要用固定模板替代 Skill 的方法；已有录音的真实口播原文与时间必须保留，视觉表达可以持续优化。脚本是贯穿后续分镜、视觉设计与制作并可继续由用户编辑或对话修订的动态文档（平台会同步为 creative-script.json）。
- 本阶段不要生成任何 style-frames 预览帧文件，也不要复制模板帧或运行 rsvg-convert 转码；静态预览帧由平台依据 scenes[].assets 与真实上传素材自动合成（会优先使用 IP/角色/产品/截图等真实画面）。请把镜头真实素材引用写准确。
- 每个场景的 assets 只能写 asset-manifest.json 中真实存在、已分析的素材路径，或本轮通过 asset-finder.mjs 下载到上传目录 found/... 并写入 found-assets.json 的真实文件（使用工具返回的 relativePath）；缺的东西写进 assets.needs，禁止把“待检索/待生成”写成现有文件。
- status=existing 的需求必须用 assetId 指向 asset-manifest.json 里真实的资产 id。不要在 understanding.assetNotes 逐文件写说明；素材应用通过 scenes[].assets 与镜头设计体现，未使用的素材不必逐条声明。
- 动效建议必须在你实际检测到的 motion_recipes 能力范围内：motion_recipe 的 id 必须是你这一轮真实读过的 references/cards/<id>.md 中存在的卡；需要真实网页/图片的写 to_retrieve；图形动画写 remotion_graphic；无动效写 none。不得凭名称编造卡片 ID。
- 需要真实网页截图、图片或视频而当前没有的：先尝试用工作目录 asset-finder.mjs 检索/获取公开授权素材（见工具说明），成功下载后在方案中按真实 relativePath 引用；确实检索无结果、没有合适授权或工具不可用时写 to_retrieve（说明尝试过的来源）或 unavailable（说明原因），不要伪造。
- 不需在方案中写 style.options；平台会提供推荐风格卡片供用户选择并即时重新生成真实素材预览。
Skill 里要求“先确认风格/分镜再制作”的步骤，平台级方案审核由工作台按钮负责；若 Skill 规则明确要求在规划前先向用户确认关键取舍，必须先使用统一交互协议向用户提问并等待回答，不得只写进 openQuestions 后继续产出；但 Skill 有默认推导规则（如按口播自动判定风格档）或用户/模板/素材已明确时按规则推进，不要硬造创作方向选择题，也不要在用户已回答或授权推荐后再问同一决策；openQuestions 只记录不阻塞的备注。不要启动 Skill 自身工作台，不要初始化或改写 Skill 的 state 流程，不要安装依赖，不要写工作目录之外的文件。
风格与素材使用（必须遵守）：风格约束只来自用户创作要求、用户选择的模板/风格参考与参考图片、以及用户明确点名的风格；上传素材是创作素材与事实证据，不要让素材目录名、旧期演示风格或 Skill 默认审美替用户锁死全片风格。每个镜头都要说明真实图片/录屏/图表/音频等素材如何参与画面，不要把全片降级成固定海报字卡+极缓推镜。每镜在 visual 中用一句话写清入场/变化/落定的画面意图即可；详细的 2–3 个关键节点与关键帧设计留给用户确认预演后的 keyframes 阶段。只有确实没有合适素材时，才使用通用图形并在方案说明缺口。`;

const conversationRules=`只执行创作对话协作阶段：结合当前 Skill 的专业创作规范与工作目录素材，响应用户补充的创作意图、画面文字、素材匹配、表达优化或问题。
工作目录有 creative-script.json（当前动态创作脚本）、asset-manifest.json（真实素材分析）以及存在时的 approved-plan.json / approved-storyboard.json。必须主动把能落实的修改写入工作目录的 creative-script.json，而不是只给修改建议；可按 Skill 规范增加字段，不受固定模板限制。已有录音或字幕的真实口播内容（paragraphs[].narration 与起止时间、sentences、text）保持原文与时间，只优化画面提示词/关键词/补充说明/素材片段/创作意图/待讨论问题；没有已有录音时才可按用户意图整理口播表达。素材只引用真实存在的路径，不编造文件或素材 ID。不要启动 Skill 工作台、改写 Skill state、修改审批记录或控制代码；需要用户拍板时按统一交互协议提问。完成后回复简短修改摘要。`;

const keyframesRules=`只执行 keyframes 阶段，依据工作目录内已批准的 approved-plan.json（creative-plan schemaVersion 2）快速输出完整分镜 JSON 与每镜关键帧静态设计；本阶段严禁触碰 Remotion：不要写任何 TSX/JSX/Remotion 动画源码，不要创建 Remotion 工程、package.json、studio-artifacts.json 或 timeline.json，不要运行渲染、Remotion CLI、tsc、lint、测试或安装依赖。
阅读工作目录的 creative-script.json（动态创作脚本），与分镜/关键帧保持内容一致；如实际设计需要补充画面提示词、关键词、补充说明、素材片段或待讨论问题，可直接更新 creative-script.json 交由平台同步；已有录音的真实口播原文与时间范围必须保留，只优化视觉表达，脚本格式不要受固定模板限制。
必须保留方案中每个镜头的 id 与叙事意图；确需删除、合并或新增镜头时在最终摘要说明原因，平台会把缺口作为审核警告交给你在返修时补齐。若关键帧阶段确实需要用户决定风格、结构或素材取舍，按统一交互协议向用户提问并等待回答；方案与关键帧审批本身仍由平台审核流程负责。
素材范围与多样性（必须遵守）：approved-plan.json 的镜头 id、叙事意图、口播与用户已确认的视觉路线必须保留；素材不必局限于 plan.assets.existing，可从 asset-manifest.json 里全部真实存在且已分析的素材中，为每镜选择最贴切的文件（优先落实方案 scenes[].assets，可补充 manifest 中尚未使用的图片、榜单截图、视频关键帧等）。方案中 to_retrieve/unavailable 的素材不得冒充存在。路线限制：若方案/用户明确选择“纯 MG”或明确排除 mp4 录屏，则不得把 mp4 动态录屏放进镜头，但要在最终摘要列明哪些视频因路线被排除；若方案没有明确排除录屏且素材库有视频，必须检查这些视频的 asset-manifest.json 关键帧并判断是否用于对应镜头，不能默认忽略。缺素材时先尝试用工作目录的 asset-finder.mjs 检索公开真实素材（见工具说明，下载后引用工具返回的 found/... relativePath）；仍无结果再用已有素材或动效表达同一内容并写进 design；整镜确实无法表达的才写 assetRequests:[{kind:'image'|'video',description:'具体缺什么'}]。
开工时先读取完整 asset-manifest.json，按镜头做一次素材分配（在思考中完成，不必另写文件）：每镜至少安排一个承担本镜信息的专属素材（截图、录屏关键帧、模型卡、图表、角色特定动作等）或明确的构图/主体变化；连续镜头可以承接视觉语言，但不要把同一套背景、胶带、印章、贴纸、字体原样铺满所有镜头，通用装饰只作陪衬。发现 manifest 中大量素材未使用时，先检查是否适合本镜，再决定复用还是替换，不要直接沿用上一镜的 assets 列表。返修 task.targetSceneId 时只改该镜，并优先检查未使用素材替换该镜重复装饰，其他镜头保持原样。
动效：落实方案给该镜的动效建议；复用配方时写 motionRefs:['真实配方 ID']，新写写 motionNote，不得凭名称伪称复用。
写完整 storyboard.json（不需要 studio-artifacts.json）：
{"schemaVersion":1,"fps":30,"width":1920,"height":1080,"scenes":[{"id":"s01","startFrame":0,"durationFrames":90,"narration":"口播","design":"画面与动效设计（含入场/动作峰值/落定三个节点）","assets":[],"motionRefs":[],"keyframes":["design-keyframes/s01/01-入场.svg","design-keyframes/s01/02-中段.svg","design-keyframes/s01/03-落定.svg"]}]}
时间轴从 0 连续，帧数按 fps 与方案 durationSeconds/口播时长换算；素材使用 public/assets 下的相对路径（scenes[].assets 写相对 assets 的路径，如 D01/图.png）。
关键帧设计要求（本阶段的唯一视觉产物，供用户确认）：每个镜头都要给出至少 2–3 个关键节点的静态关键帧设计（入场/动作中段/落定），真实使用 public/assets 中该镜引用的素材；用 SVG/PNG/JPG/WebP 均可（推荐轻量 SVG 或小尺寸 PNG），把每镜关键帧放在 design-keyframes/<sceneId>/<序号>-<节点>.svg|png|jpg|jpeg|webp，并在 storyboard.json 每个 scene 的 keyframes 中列出相对路径。关键帧是静态设计示意，不是 Remotion 动画实现。
效率优先：先读 approved-plan.json、asset-manifest.json 与必要的 Skill 规则；使用 grep/head/sed 只读取必要章节，不要通读全部 references/cards；不需要逐个打开全部原始素材，但必须核对 manifest 中未使用素材与视频关键帧，每镜最多打开 2–3 张候选素材或关键帧确认；不要运行任何渲染或测试。产物齐全（storyboard.json + 所有关键帧图片）后立即结束并回复摘要。若 task.targetSceneId 有值，本轮只修改该镜的设计与关键帧，其他镜头的内容、顺序、时长、素材与关键帧保持原样，输出仍保留完整分镜。`;

const storyboardRules=`只执行首镜实现阶段（storyboard）：工作目录里的 approved-storyboard.json 是用户已经确认的关键帧与分镜 JSON（来自 keyframes 阶段），approved-plan.json 是已批准创作方案。阅读 creative-script.json（动态创作脚本）保持工程与脚本一致；发现脚本中画面表达、素材片段或说明需要补充时可更新 creative-script.json（保留已有录音的真实口播原文与时间范围，只优化视觉表达）。你只做一件事：依据已批准分镜真实实现首镜的 Remotion 动画并输出可运行工程与 studio-artifacts.json 索引；不要重新设计或改动已批准分镜的 fps、画幅、scenes 的 id/startFrame/durationFrames/narration/design/assets/keyframes 等结构（可在该结构上写首镜 implementation/代码）。
其余镜头保留已批准分镜内容和占位实现即可（待逐镜制作时再实现），不要为其余镜头写完整动画，也不要导出最终 MP4。关键帧已在上一阶段确认；不要重新生成关键帧，不要重写整套分镜，不要运行完整 Skill 质检循环或重复渲染；只做首镜最小可渲染实现。若首镜实现确实需要用户决定风格/结构/素材取舍，按统一交互协议提问并等待；方案、关键帧与首镜审批由平台审核流程负责。
动效：沿用方案给该镜的动效建议；复用配方时在 scene 写 motionRefs:['卡片 ID']（与方案/已批准分镜一致），ID 必须真实存在；新写可写 motionNote，不得凭名称伪称复用。
首镜样板完成时优先按 Skill 的 Workbench ⑤-2 拆解契约保留 shots、scenes/index、Subtitles、sfx、timing、camera 与工程源文件；可使用 Skill 自身的 Remotion 工程结构，复用本目录已存在的工程与源码，禁止重新创建工作台。输出标准分镜 JSON（在已批准分镜基础上补全实现信息，不改变已确认字段），并写 studio-artifacts.json 索引，格式 {storyboard:"原生输出目录/storyboard.json",remotion:{root:"原生输出目录/remotion",entry:"src/index.tsx",componentModule:"src/video.tsx",componentExport:"Video",compositionId:"Video"},preview:"原生输出目录/preview.mp4"}。所有路径都必须指向实际文件，preview 和 componentModule 可省略，已有 MP4 可直接索引；只有提供 componentModule 并命名导出纯视频组件才能接入实时 Player，index.tsx 仍注册同一个组件。也兼容根目录 artifact.json + src/index.tsx + src/video.tsx 形式。不要为了符合示例改造原生目录。使用 registerRoot 和 Composition 注册 Video。产物格式：{schemaVersion:1,fps:30,width:1920,height:1080,entry:'src/index.tsx',compositionId:'Video',scenes:[{id:'s01',startFrame:0,durationFrames:90,narration:'口播',design:'画面与动效设计',assets:[],motionRefs:['card-id'],keyframes:['design-keyframes/s01/01-入场.svg'],implementation:{engine:'remotion',componentId:'Scene01'}}]}。时间轴连续，时长匹配口播。可使用 react、remotion 和共享 runtime 已有依赖；不得安装依赖。素材使用 public/assets 下的文件配合 staticFile。必须生成能真实播放的首镜 Remotion 动画，不能用静态图冒充。不要写工作目录之外的文件。
效率要求：按 Skill 规则完成必要的首镜验证即可，不要运行完整 Skill 质检循环（card_lint/contract lint/全量 tsc 如非必要）或重复渲染；如需抽帧检查，优先查看宽度不超过 480px 的缩略图或平台生成的 *.thumb.jpg。产物齐全后立即结束并回复摘要。`;

const productionRules=`只执行 production 阶段，基于工作目录内的 approved-storyboard.json 与 approved-plan.json，一次完成整片所有镜头的正式制作，不要逐镜分批，也不要只处理首镜或把其余镜头留在待制作/占位状态。沿用已批准的工程结构、首镜风格与关键帧设计，复用已有源码与真实动效配方，一次补齐所有镜头的真实可渲染实现；保留已批准分镜的 fps、画幅及 scenes 中 id/startFrame/durationFrames/narration/design/assets 字段不变，不重新设计或改动已批准的结构。阅读 creative-script.json（动态创作脚本），制作中如发现画面文字、素材片段或创作说明需要补充可更新 creative-script.json 保持与成片一致（已有录音的真实口播原文与时间范围必须保留，只优化视觉表达）。复用真实配方并记录来源，不伪造素材或音频。若工程符合 Workbench 契约，保留其可编辑模块和 overrides.json，不覆盖用户在 Workbench 的参数修改。输出标准分镜 JSON 与 studio-artifacts.json 索引（格式同上一阶段），时间轴连续，时长匹配口播。
效率要求：复用现有工程与共享运行时，不重新创建工程、不逐镜单独渲染、不做全量 lint/抽帧检查；产物齐全后立即结束，由平台统一验证并渲染整片预览。不得安装依赖，素材使用 public/assets 下的文件配合 staticFile，不导出最终 MP4，不写工作目录之外的文件。`;
const productionRepairRules=`只执行 production 阶段的单镜返修（task.sceneId），只修改实现这一镜所需的源码与素材引用，其他镜头的内容、实现、顺序、时长与素材保持原样，不要重做整片；工作目录里的 approved-storyboard.json 是整片的已批准结构。阅读 creative-script.json；如本镜返修补充了画面文字、素材片段或说明，可同步更新 creative-script.json（保留已有录音的真实口播原文与时间范围，只优化视觉表达）。保留已批准分镜的 fps、画幅及 scenes 中 id/startFrame/durationFrames/narration/design/assets 字段不变；不要重新设计或改动已批准的结构。复用真实配方并记录来源，不伪造素材或音频。沿用已批准工程结构与本目录已存在的源码；若工程符合 Workbench 契约，保留其可编辑模块和 overrides.json，不覆盖用户在 Workbench 的参数修改。输出仍保留完整分镜 JSON 与 studio-artifacts.json 索引（格式同上一阶段），时间轴连续，时长匹配口播。不得安装依赖，素材使用 public/assets 下的文件配合 staticFile，不导出最终 MP4，不写工作目录之外的文件。`;

// Rules are loaded on demand per stage; the prompt only points at the index
// files instead of inlining the whole rule library into every task.
const stageIndex={plan:['SKILL.md','references/design-language.md','references/cinematography.md','references/taxonomy.md','references/broll-sources.md'],keyframes:['SKILL.md','references/shot-design.md','references/layout.md'],storyboard:['SKILL.md','references/shot-design.md','references/layout.md','references/shotbook-example.md'],production:['SKILL.md','references/cinematography.md','references/cards-index.json']};

export class TalkcraftAdapter {
 id='video-talkcraft';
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
    {id:'intake',title:'口播稿与配音核对',reads:['SKILL.md'],outputs:['understanding']},
    {id:'shotbook',title:'SHOTBOOK 层矩阵分镜',reads:['references/shot-design.md','references/shotbook-example.md','references/cards-index.json'],outputs:['creative-plan.json'],checkpoint:'platform:plan'},
    {id:'first-shot',title:'首镜实现与风格确认',reads:['references/cinematography.md'],outputs:['storyboard.json','studio-artifacts.json'],checkpoint:'platform:storyboard'},
    {id:'shots',title:'整片制作',reads:['references/cards-index.json'],outputs:['studio-artifacts.json'],checkpoint:'platform:production'},
    {id:'workbench',title:'Workbench 原生编辑',reads:['workbench/scripts/link-project.sh'],outputs:['editor/workbench-project.json'],checkpoint:'native:workbench'},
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
  const rules=task.stage==='conversation'?conversationRules:task.stage==='plan'?planRules:task.stage==='keyframes'?keyframesRules:task.stage==='storyboard'?storyboardRules:task.sceneId?productionRepairRules:productionRules;
  const styleNotes=[task.template?`用户从 Skill 官方资源中选择的风格参考：${JSON.stringify(task.template)}。请以 Skill 自身文件为准读取对应资源（若含 source 路径请打开该文件），再结合素材与用户要求适配，不要机械照搬演示内容。`:'',task.styleReferences?.length?`参考图片位于 ${task.styleReferences.map((ref:any)=>ref.path).join('、')}；仅用于配色、构图、字体或质感参考，不要当作成片素材直接插入。`:''].filter(Boolean).join('\n');
  return `读取 ${root}/SKILL.md，按当前阶段引用真实 references 和 template/cards 资源。你是创作执行器，外部程序管理审批；不要启动 Skill 自身工作台或改变流程状态。仅当 Skill 规则明确要求用户确认/选择某件关键事项、且现有素材、用户要求或 Skill 默认规则无法推导时，才结束本轮按统一交互协议只输出交互 JSON（question/choice/approval/revision_request，选项提供 label/value），平台会暂停并在用户回答后继续当前阶段；不要为弹窗硬造通用“创作方向/路线”选择题，问题与选项要基于当前项目真实口播与素材；不要自行假设或假装用户已确认，用户已回答或授权由你推荐的事项不要再重复询问，也不要重复请求平台已有的方案/分镜/成片审核。
动效先走本地特效注册表 motion-registry.json（工作目录根）：按分镜需要匹配已有组件，已有组件只填写 props，不为单个镜头生成新动画代码；没有合适组件时才新写候选组件（写在任务目录并登记 motion-candidates.json），平台不会渲染公共库以外的组件，摘要里说明新组件名、用途和所需测试。
\n当前任务：${JSON.stringify({...task,analysis:undefined,assetManifest:undefined,approvedPlan:undefined,approvedStoryboard:undefined,skillManifest:undefined,conversation:undefined})}\n技能能力（本地检测）：${JSON.stringify(Object.fromEntries(Object.entries(manifest.capabilities).map(([key,value]:any)=>[key,{available:value.available,count:value.count??value.sources.length}])))}\n本阶段按需读取：${this.stageIndex(task.stage).join('、')}（不要一次读完整库）\n分镜与制作阶段优先查当前 Skill 的真实动效库与源码，再决定复用、组合或新写；复用时在 scene 写 motionRefs:['卡片 ID']，新写可写 motionNote，不得凭名称伪称复用。用户指定某镜动效时只调整该镜。\n若 task.targetSceneId 有值，本轮只修改该镜设计；其他镜头的内容、顺序、时长与素材保持原样，输出仍保留完整分镜。返修意见中的 sceneId 指定镜头，visualNotes 是口播没有提及但画面需要展示的内容，assets 是本次新加素材的相对路径；按镜头落实，并在本轮产物的 design 与素材引用中体现。不要把 visualNotes 冒充口播原文。\n${styleNotes}\n${rules}\n请按需读取工作目录中的 approved-plan.json、approved-storyboard.json 和 asset-manifest.json。\n最终只回复完成摘要：完成项、未完成项、缺失素材和已做的真实检查。`;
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
