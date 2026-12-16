import {access} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {createRequire} from 'node:module';
import {validateArtifact,validatePlan} from '../../../../packages/shared/src/contracts.ts';
import type {MotionRecipe,SkillCheckpoint,SkillManifest,SkillPhase,SkillResource} from '../../../../packages/shared/src/types.ts';
import {capability,composeManifest,detectCapability,exists} from './detect.ts';

const localRequire=createRequire(import.meta.url);
const installed=(name:string,roots:string[])=>{
  for(const root of roots){
    try{createRequire(path.join(root,'package.json')).resolve(name);return true}catch{}
  }
  try{localRequire.resolve(name);return true}catch{return false}
};

export interface NativeSkillSpec {
  id:string;
  env:string;
  candidates:string[];
  required:string[];
  optional?:Record<string,string>;
  intro:string;
  capabilities?:Record<string,string[][]>;
  resources?:string[];
  phases?:SkillPhase[];
  checkpoints?:SkillCheckpoint[];
  detail?:string;
  motionRecipes?:(root:string)=>Promise<MotionRecipe[]>;
  soundFiles?:string[];
  nativeEditor?:string[];
}

const styleNotes=(task:any)=>[task.template?`用户从 Skill 官方资源中选择的风格参考：${JSON.stringify(task.template)}。请以 Skill 自身文件为准读取对应资源（若含 source 路径请打开该文件），再结合素材与用户要求适配，不要机械照搬演示内容。`:'',task.styleReferences?.length?`参考图片位于 ${task.styleReferences.map((ref:any)=>ref.path).join('、')}；仅用于配色、构图、字体或质感参考，不要当作成片素材直接插入。`:''].filter(Boolean).join('\n');
const sharedRules=(task:any,root:string)=>`读取 ${root}/SKILL.md，并按 SKILL.md 的要求只读取当前阶段需要的 references、模板和示例；以实际返回的正文为准，长文被截断时补读。不要一次读完整库。
动效先走本地特效注册表 motion-registry.json：按分镜需要匹配已有组件（kinetic-title、lower-third、count-up、caption-stack、progress-bar、bar-chart、code-block、terminal-type、logo-lockup、callout-badge），已有组件只填写 props，不要为单个镜头生成新的动画代码。确实没有合适组件时，可以把候选组件写在工作目录（实现文件 + motion-candidates.json 列出 id/文件/用途），但不要声称它已可用：平台不会渲染公共库以外的组件，需先加入公共动效库并测试。在摘要说明新组件名、用途和需要的测试。
你是创作执行器。外部程序负责审批、版本控制和导出；不要启动 Skill 自带工作台，不要初始化或改写 Skill 的 state 流程（例如 00_本期控制/state.json），不要调用会改变流程状态或替用户提交外部任务的命令，也不要改变本工作台的流程状态。
与用户确认：仅当 Skill 规则明确规定必须由用户选择关键事项（如分段、DESIGN 方向、素材取舍）且现有要求、素材或 Skill 默认规则无法推导，或确实遇到必须由用户拍板的歧义时，才结束本轮并按统一交互协议只输出交互 JSON（question/choice/approval/revision_request，选项提供 label/value），等用户回答后从当前阶段继续。不要为弹窗硬造通用“创作方向/路线”选择题，问题和选项要基于当前项目真实口播与素材；不要自行假设或假装用户已经确认，用户已回答或授权由你推荐的事项不要再换问法重复询问。平台已有的方案、分镜、成片审核按钮由工作台审批流程负责，不要用交互协议重复请求这些审批；不需要用户决定的常规细节按 Skill 默认规则推进。
当前任务：${JSON.stringify({...task,analysis:undefined,assetManifest:undefined,approvedPlan:undefined,approvedStoryboard:undefined,skillManifest:undefined,conversation:undefined})}
asset-manifest.json 是平台对素材的客观分析（时长、画幅、字幕条数、关键帧图片路径）；AI 推断的描述必须标为推断，并以运行记录中真实打开文件为证据。public/assets 下保留用户素材的原目录。
分镜与制作阶段优先查当前 Skill 的真实动效库与源码，再决定复用、组合或新写；复用时在 scene 写 motionRefs:['配方 ID']（只能用任务里列出的真实存在的 ID），新写可写 motionNote，不得凭名称伪称复用。用户指定某镜动效时只调整该镜。\n若 task.targetSceneId 有值，本轮只修改该镜设计；其他镜头的内容、顺序、时长与素材保持原样，输出仍保留完整分镜。返修意见中的 sceneId 指定镜头，visualNotes 是口播没有提及但画面需要展示的内容，assets 是本次新加素材的相对路径；按镜头落实，并在本轮产物的 design 与素材引用中体现。不要把 visualNotes 冒充口播原文。

素材访问：Remotion 的 staticFile 只读取工程根目录下的 public/。如果 Skill 的原生工程根目录不是工作目录根（例如 template/ 或项目子目录），把 public/assets 复制到该工程的 public/assets 下，保持子目录结构；指向工作目录内部素材的符号链接可被平台忽略重复项，但指向工作目录外的链接会被拒绝。分镜里 scenes[].assets 写相对于 assets 的路径（如 D01/图.png），代码里用 staticFile('assets/...')。\n${styleNotes(task)}`;

const planRules=`只执行规划阶段，不写任何动画源码、不建 Remotion 工程、不导出视频。Skill 负责创作：按 Skill 自身流程整理素材、口播稿/字幕/文稿、镜头草案与视觉方向；平台只做规范化、校验与渲染兜底，用户输入只作为补充约束。这一步产出 creative-plan.json：供用户审核的预创作方案与素材清单。这是“快速创作预演草稿”：先做出最小可用方案，详细分镜与关键帧设计留给用户确认后的 keyframes 阶段。
范围与时间预算（必须遵守）：
- 只读取 SKILL.md 和 1-2 个必要的规划/风格规则片段；不要读取 cards-index、动效卡源码、模板源码，也不要批量打开参考图或逐个查看素材；不要为匹配动效卡做调研（后续关键帧阶段再选卡）。
- 只产出 creative-plan.json：understanding.summary 一段话、script（基于真实字幕/文稿/口播稿）、简短 style.direction、assets.existing/needs、粗粒度 scenes（每镜 purpose 一句话；visual 用 1 句话写清画面意图，≤80字；durationSeconds；真实素材 assets 路径）。motion 可省略，只有方案/模板已明确时才写。
- 不要写详细分镜、逐帧动作脚本、动效实现、每镜 2-3 个关键节点设计或校验脚本；不要生成/复制/转码任何 style-frames 预览帧文件（平台会在几秒内用真实上传素材自动合成静态预览帧）；不要运行渲染、rsvg、图片合成、测试或 lint。
- 工具预算控制在 5 次命令/读取以内；如存在素材缺口需要调用工作目录 asset-finder.mjs，可额外使用最多 4 次检索/获取调用；写出 creative-plan.json 后立即结束并简短回复摘要，不要回头反复校验或打磨文风。目标是让用户尽快看到并确认关键帧：使用 grep/head/sed 只读取必要章节，不要通读长文档或全量卡片库，不要逐个查看所有素材图片（最多看 2-3 张关键参考），不要运行渲染、测试或 lint；产物齐全后立即结束。
先读取 asset-manifest.json（平台已用 FFprobe/FFmpeg/文本解析提供类型、时长、画幅、字幕条数、视频关键帧），不需要逐文件写识别声明、description 或 assetNotes，也不要为了“识别素材”逐个打开/描述全部文件。核心任务是素材整理：结合真实口播/字幕/音频与 Skill 规则，把上传素材按用途归组并规划到镜头（主口播与字幕、IP/角色/产品图、证据截图、录屏、贴图装饰、音频/SFX、待补素材），写清每镜实际使用哪些真实素材。方案生成前做一次素材多样性自检：不要把同一套背景/贴纸/字体原样铺满所有镜头，每镜尽量安排与本镜叙事对应的专属素材；检查素材库中的视频文件，未采用时必须在 style.notes 说明原因（例如用户选择了纯 MG 路线），不要默默忽略。只按需打开少量关键素材（主口播/字幕、用户点名的 IP 角色或产品图、关键参考图）确认用法；多个音频不能按文件顺序认定主口播；无法识别的文件在需要时说明原因，不伪造。再读取当前 Skill 相关规则与资源（不要一次读完整个库），提出视觉方向并逐镜安排素材。
在工作目录根写 creative-plan.json（同时写一份 plan.json，内容相同）：
{"schemaVersion":2,
 "understanding":{"summary":"一段话概述素材组成、主口播与关键素材（不逐文件描述）","narrationAsset":"主口播的精确相对路径（无口播则省略）"},
 "script":{"source":"口播/字幕/文稿来源的相对路径","format":"narration|subtitle|script","text":"整理后的口播稿（保留原意与事实）","paragraphs":[{"narration":"一句/一段口播原文","startSeconds":0,"endSeconds":6.2,"sceneId":"s01","onScreen":{"prompts":["画面需要展示的提示词或文字"],"keywords":["关键词"],"notes":"口播之外的补充说明"},"visualIntent":"这一段为什么这样拍、画面表达建议","materials":[{"path":"真实素材相对路径","startSeconds":0,"endSeconds":4.5,"note":"素材用途"}],"questions":["AI 无法确定、需要与用户讨论的问题"]}],"sentences":[{"text":"一句口播","startSeconds":0,"endSeconds":3.2,"sceneId":"s01"}],"questions":["脚本级待讨论问题"],"notes":"缺失、时间不确定或需要用户补充的地方"},
 "style":{"direction":"视觉方向与参考依据","references":["实际读取的参考文件名"],"notes":"取舍与风险"},
 "assets":{"existing":["asset-manifest.json 里的资产 id"],"needs":[{"id":"n1","kind":"image|video|webpage|audio|graphic|document","description":"具体要什么","purpose":"哪一镜、承担什么叙事作用","scenes":["s01"],"status":"existing|to_retrieve|to_generate|to_animate|unavailable","assetId":"已有素材 id（仅 existing）","providerHints":["可用来源"],"licenseNote":"授权风险"}]},
 "scenes":[{"id":"s01","purpose":"这一镜的叙事作用","narration":"本镜口播原文或空字符串","visual":"画面怎么变化、镜头怎么走","durationSeconds":6,"assets":["public/assets 下真实存在的相对路径"],"assetRefs":["n1"],"motion":[{"kind":"motion_recipe","id":"真实配方 ID"},{"kind":"remotion_graphic","note":"自绘内容"}]}],
 "skillSources":["实际读过并采用的 Skill 文件"],
 "capabilityUse":[{"capability":"storyboard","sources":["实际读过的文件"],"note":"用到了什么"}],
 "openQuestions":[]}
硬性要求：
- 镜头 id 稳定唯一，覆盖整片；durationSeconds 总和接近主口播时长（无口播按内容估时）；不写 frame 编号。
- script 必须来自真实素材：字幕/文稿/口播音频能确认的内容写入 text 与 paragraphs/sentences（带真实 startSeconds/endSeconds 与 sceneId）；缺失时在 notes 说明并通过交互请用户补充，不得编造口播稿。
- 创作脚本（script）由所选 Skill 按其专业创作规范主动整理：结合口播、字幕、录屏、图片、代码等真实素材理解并匹配素材，用户不必逐项标注；至少体现按语义段落整理的口播及起止时间、口播之外的画面提示词/关键词/补充说明、各段适合使用的素材路径及片段、创作意图与画面表达建议、AI 无法确定而需要与用户讨论的问题。可按 Skill 规范增加字段，不要用固定模板替代 Skill 的方法；已有录音的真实口播原文与时间必须保留，视觉表达可以持续优化。脚本是贯穿后续分镜、视觉设计与制作并可继续由用户编辑或对话修订的动态文档（平台会同步为 creative-script.json）。
- 本阶段不要生成任何 style-frames 预览帧文件，也不要复制模板帧或运行 rsvg-convert 转码；静态预览帧由平台依据 scenes[].assets 与真实上传素材自动合成（会优先使用 IP/角色/产品/截图等真实画面）。请把镜头真实素材引用写准确。
- scenes[].assets 只能写 asset-manifest.json 中真实存在且已分析的素材，或本轮通过 asset-finder.mjs 下载到上传目录 found/... 并写入 found-assets.json 的真实文件（使用工具返回的 relativePath）；禁止把待检索/待生成写成现有文件。
- status=existing 必须用 assetId 指向 asset-manifest.json 中的真实资产；不要在 assetNotes 逐文件写说明，素材应用通过 scenes[].assets 与镜头设计体现。
- 需要真实网页截图、图片或视频而当前没有的：先尝试用工作目录 asset-finder.mjs 检索/获取公开授权素材（见工具说明），成功下载后在方案中按真实 relativePath 引用；确实检索无结果、没有合适授权或工具不可用时写 to_retrieve（说明尝试过的来源）或 unavailable（说明原因），不得伪造。
- 不需在方案中写 style.options；平台会提供推荐风格卡片供用户选择并即时重新生成真实素材预览。
- 动效建议只能使用当前 Skill 真实存在的配方（见任务里的可用配方清单）或通用 Remotion 图形；没有动效写 none。
- 需要配音、TTS、外部生图生视频时写成 needs 的 to_generate 并准备任务包，不要代提交。
Skill 里要求“先确认风格/分镜再制作”的步骤，平台级方案审核由工作台按钮负责；若 Skill 要求在规划前先向用户确认路线、风格或关键取舍（例如 table-video 的分段/设计路线选择），必须先使用统一交互协议向用户提问并等待回答，不得自行决定，也不得只写进 openQuestions 后继续产出；openQuestions 只记录不阻塞的备注。
风格与素材使用（必须遵守）：风格约束只来自用户创作要求、用户选择的模板/风格参考与参考图片、以及用户明确点名的风格；上传素材是创作素材与事实证据，不要让素材目录名、旧期演示风格或 Skill 默认审美替用户锁死全片风格。每个镜头都要说明真实图片/录屏/图表/音频等素材如何参与画面，不要把全片降级成固定海报字卡+极缓推镜。每镜在 visual 中用一句话写清入场/变化/落定的画面意图即可；详细的 2–3 个关键节点与关键帧设计留给用户确认预演后的 keyframes 阶段。只有确实没有合适素材时，才使用通用图形并在方案说明缺口。`;

const conversationRules=`只执行创作对话协作阶段：结合当前 Skill 的专业创作规范与工作目录素材，响应用户补充的创作意图、画面文字、素材匹配、表达优化或问题。
工作目录有 creative-script.json（当前动态创作脚本）、asset-manifest.json（真实素材分析）以及存在时的 approved-plan.json / approved-storyboard.json。必须主动把能落实的修改写入工作目录的 creative-script.json，而不是只给修改建议；可按 Skill 规范增加字段，不受固定模板限制。已有录音或字幕的真实口播内容（paragraphs[].narration 与起止时间、sentences、text）保持原文与时间，只优化画面提示词/关键词/补充说明/素材片段/创作意图/待讨论问题；没有已有录音时才可按用户意图整理口播表达。素材只引用真实存在的路径，不编造文件或素材 ID。不要启动 Skill 工作台、改写 Skill state、修改审批记录或控制代码；需要用户拍板时按统一交互协议提问。完成后回复简短修改摘要。`;

const keyframesRules=`只执行关键帧阶段（keyframes），依据工作目录内已批准的 approved-plan.json（creative-plan）快速输出完整分镜 JSON 与每镜关键帧静态设计；本阶段严禁触碰 Remotion：不要写任何 TSX/JSX/Remotion 动画源码，不要创建 Remotion 工程、package.json、studio-artifacts.json 或 timeline.json，不要运行渲染、Remotion CLI、tsc、lint、测试或安装依赖。
阅读工作目录的 creative-script.json（动态创作脚本），与分镜/关键帧保持内容一致；如实际设计需要补充画面提示词、关键词、补充说明、素材片段或待讨论问题，可直接更新 creative-script.json 交由平台同步；已有录音的真实口播原文与时间范围必须保留，只优化视觉表达，脚本格式不要受固定模板限制。
必须保留方案中每个镜头的 id 与叙事意图；确需删除、合并或新增镜头时在最终摘要说明原因，平台会把缺口作为审核警告交给你在返修时补齐。若关键帧阶段确实需要用户决定风格、结构或素材取舍，按统一交互协议向用户提问并等待回答；方案与关键帧审批本身仍由平台审核流程负责。
素材范围与多样性（必须遵守）：approved-plan.json 的镜头 id、叙事意图、口播与用户已确认的视觉路线必须保留；素材不必局限于 plan.assets.existing，可从 asset-manifest.json 里全部真实存在且已分析的素材中，为每镜选择最贴切的文件（优先落实方案 scenes[].assets，可补充 manifest 中尚未使用的图片、榜单截图、视频关键帧等）。方案中 to_retrieve/unavailable 的素材不得冒充存在。路线限制：若方案/用户明确选择“纯 MG”或明确排除 mp4 录屏，则不得把 mp4 动态录屏放进镜头，但要在最终摘要列明哪些视频因路线被排除；若方案没有明确排除录屏且素材库有视频，必须检查这些视频的 asset-manifest.json 关键帧并判断是否用于对应镜头，不能默认忽略。缺素材时先尝试用工作目录的 asset-finder.mjs 检索公开真实素材（见工具说明，下载后引用 found/... 返回路径）；仍无结果再用已有素材或动效表达同一内容并写进 design；整镜确实无法表达的才写 assetRequests:[{kind:'image'|'video',description:'具体缺什么'}]。
开工时先读取完整 asset-manifest.json，按镜头做一次素材分配（在思考中完成，不必另写文件）：每镜至少安排一个承担本镜信息的专属素材（截图、录屏关键帧、模型卡、图表、角色特定动作等）或明确的构图/主体变化；连续镜头可以承接视觉语言，但不要把同一套背景、胶带、印章、贴纸、字体原样铺满所有镜头，通用装饰只作陪衬。发现 manifest 中大量素材未使用时，先检查是否适合本镜，再决定复用还是替换，不要直接沿用上一镜的 assets 列表。返修 task.targetSceneId 时只改该镜，并优先检查未使用素材替换该镜重复装饰，其他镜头保持原样。
动效：落实方案给该镜的动效建议；复用配方时写 motionRefs:['真实配方 ID']（只能用任务里列出的真实存在的 ID），新写写 motionNote，不得凭名称伪称复用。
写完整 storyboard.json（不需要 studio-artifacts.json）：
{"schemaVersion":1,"fps":30,"width":1920,"height":1080,"scenes":[{"id":"s01","startFrame":0,"durationFrames":90,"narration":"口播","design":"画面与动效设计（含入场/动作峰值/落定三个节点）","assets":[],"motionRefs":[],"keyframes":["design-keyframes/s01/01-入场.svg","design-keyframes/s01/02-中段.svg","design-keyframes/s01/03-落定.svg"]}]}
时间轴从 0 连续，帧数按 fps 与方案 durationSeconds/口播时长换算，素材使用 public/assets 下的相对路径（scenes[].assets 写相对 assets 的路径，如 D01/图.png）。
关键帧设计要求（本阶段的唯一视觉产物，供用户确认）：每个镜头都要给出至少 2–3 个关键节点的静态关键帧设计（入场/动作中段/落定），真实使用 public/assets 中该镜引用的素材；用 SVG/PNG/JPG/WebP 均可（推荐轻量 SVG 或小尺寸 PNG），把每镜关键帧放在 design-keyframes/<sceneId>/<序号>-<节点>.svg|png|jpg|jpeg|webp，并在 storyboard.json 每个 scene 的 keyframes 中列出相对路径。关键帧是静态设计示意，不是 Remotion 动画实现。
效率优先：先读 approved-plan.json、asset-manifest.json 与必要的 Skill 规则；使用 grep/head/sed 只读取必要章节，不要通读全部 references/cards；不需要逐个打开全部原始素材，但必须核对 manifest 中未使用素材与视频关键帧，每镜最多打开 2-3 张候选素材或关键帧确认；不要运行任何渲染或测试。产物齐全（storyboard.json + 所有关键帧图片）后立即结束并回复摘要。若 task.targetSceneId 有值，本轮只修改该镜的设计与关键帧，其他镜头的内容、顺序、时长、素材与关键帧保持原样，输出仍保留完整分镜。`;

const storyboardRules=`只执行首镜实现阶段（storyboard）：工作目录里的 approved-storyboard.json 是用户已经确认的关键帧与分镜 JSON（来自 keyframes 阶段），approved-plan.json 是已批准创作方案。阅读 creative-script.json（动态创作脚本）保持工程与脚本一致；发现脚本中画面表达、素材片段或说明需要补充时可更新 creative-script.json（保留已有录音的真实口播原文与时间范围，只优化视觉表达）。你只做一件事：依据已批准分镜真实实现首镜的可播放动画（使用共享时间轴引擎或 Skill 原生 Remotion 工程）并输出可渲染产物与 studio-artifacts.json / storyboard.json；不要重新设计或改动已批准分镜的 fps、画幅、scenes 的 id/startFrame/durationFrames/narration/design/assets/keyframes 等结构（可在该结构上补首镜实现）。
其余镜头保留已批准分镜内容和占位实现即可（逐镜制作时再实现），不要为其余镜头写完整动画，也不要导出最终 MP4。关键帧已在上一阶段确认；不要重新生成关键帧，不要重写整套分镜，不要运行完整 Skill 质检循环或重复渲染；只做首镜最小可渲染实现。
若首镜实现确实需要用户决定风格/结构/素材取舍，按统一交互协议向用户提问并等待回答；方案、关键帧与首镜审批由平台审核流程负责。
素材使用遵循已批准分镜/方案以及平台弹窗确认的素材策略：若平台确认允许全库探索或视频录屏，可从 asset-manifest.json 中真实存在的素材补充本镜素材；方案中 to_retrieve/unavailable 的素材不得冒充存在。动效复用真实配方并记录来源，不伪造素材或音频。
共享引擎方式：保留/更新 storyboard.json，可按需写 timeline.json sidecar（格式同平台规范），motion component 只能是公共动效库组件；不需要新建 Remotion 工程。
原生工程方式：写 studio-artifacts.json 索引 {"storyboard":"原生输出目录/storyboard.json","remotion":{"root":"原生输出目录/remotion","entry":"src/index.tsx","componentModule":"src/video.tsx","componentExport":"Video","compositionId":"Video"}}，所有路径必须指向工作目录内真实存在的文件。entry 必须用 registerRoot 注册，compositionId 必须与 Composition 的 id 一致。
时间轴连续，时长匹配口播；素材使用 public/assets 下的文件配合 staticFile。不得安装依赖，不导出最终 MP4，不写工作目录之外的文件。
效率要求：按 Skill 规则完成必要的首镜验证即可，避免重复渲染、导出或完整 Skill 质检循环；如需抽帧检查，优先查看宽度不超过 480px 的缩略图或平台生成的 *.thumb.jpg。产物齐全后立即结束并回复摘要。`;

const productionRules=`只执行 production 阶段，基于工作目录内已批准的 approved-storyboard.json 与 approved-plan.json（creative-plan.json 的已批准副本），一次完成整片所有镜头的正式制作，不要逐镜分批，也不要只处理首镜或把其余镜头留在待制作/占位状态。沿用已批准工程结构、首镜视觉语言与已批准关键帧设计，复用已有源码、动效组件和素材，一次补齐所有镜头的真实可渲染实现；不要重新设计或改动已批准结构，保留原分镜的 fps、画幅以及 scenes 里的 id/startFrame/durationFrames/narration/design/assets 字段不变。阅读 creative-script.json（动态创作脚本），制作中如发现画面文字、素材片段或创作说明需要补充可更新 creative-script.json 保持与成片一致（已有录音的真实口播原文与时间范围必须保留，只优化视觉表达）。
效率要求：复用现有工程与共享运行时，不重新创建工程、不逐镜单独渲染、不做全量 lint/抽帧检查；产物齐全后立即结束，由平台统一验证并渲染整片预览。不得安装依赖，素材使用 public/assets 下的文件配合 staticFile，不导出最终 MP4，不写工作目录之外的文件。`;
const productionRepairRules=`只执行 production 阶段的单镜返修（task.sceneId），只修改实现这一镜所需的源码与素材引用，其他镜头的内容、实现、顺序、时长与素材保持原样，不要重做整片；工作目录里的 approved-storyboard.json 是整片的已批准结构，approved-plan.json（creative-plan.json 的已批准副本）包含该镜的创作方案与素材需求。阅读 creative-script.json；如本镜返修补充了画面文字、素材片段或说明，可同步更新 creative-script.json（保留已有录音的真实口播原文与时间范围，只优化视觉表达）。保留原分镜的 fps、画幅以及 scenes 里的 id/startFrame/durationFrames/narration/design/assets 字段不变；不要重新设计或改动已批准的结构，输出仍保留完整分镜与 studio-artifacts.json 索引（格式同上一阶段），时间轴连续，时长匹配口播。
沿用已批准工程结构与工作目录中已存在的源码。不得安装依赖，素材使用 public/assets 下的文件配合 staticFile，不导出最终 MP4，不写工作目录之外的文件。`;

const closing=`禁止：安装或更新依赖（工作目录的 node_modules 已指向共享 runtime）、导出最终 MP4（预览可选）、写工作目录之外的文件、伪造素材或动画、用静态图冒充动画。
遇到素材缺失、工具不可用、某镜没法完全照方案做时，先靠自己的判断继续推进：换用项目里已有的相近素材、用动效组件或图形表达同一信息、调整画面结构，把取舍写进 design 和最终摘要。只有整镜的叙事无法表达时才写 assetRequests，并在摘要说明。不要为了一个文件停下来、也不要让整个任务失败。
素材检索/下载优先使用工作目录提供的 asset-finder.mjs 和已有授权来源（见任务里的素材检索工具说明），不要安装新依赖、不要绕过授权或伪造素材；页面截图/图片视频生成/TTS 等当前工具或授权确实不可用时，不要安装、不要提交，继续完成不依赖它的部分，并在最终摘要列出。最终只回复完成摘要：完成项、未完成项、替代方案、缺失素材和已做的真实检查。`;

const defaultPhases:SkillPhase[]=[
 {id:'plan',title:'素材理解与创作规划',reads:['SKILL.md'],outputs:['creative-plan.json'],checkpoint:'platform:plan'},
 {id:'storyboard',title:'分镜与首镜',reads:['SKILL.md'],outputs:['storyboard.json','studio-artifacts.json'],checkpoint:'platform:storyboard'},
 {id:'production',title:'整片制作',reads:['SKILL.md'],outputs:['studio-artifacts.json'],checkpoint:'platform:production'},
];
const defaultCheckpoints:SkillCheckpoint[]=[
 {id:'storyboard',title:'分镜与首镜确认',stage:'storyboard',description:'Skill 定义的分镜/首镜检查点；平台负责记录审批并阻止未审先做'},
 {id:'delivery',title:'成片交付确认',stage:'production',description:'Skill 定义的交片检查点；平台负责最终审批'},
];

export class NativeSkillAdapter {
  id:string;
  spec:NativeSkillSpec;
  options:any;
  rootOverride?:string;
  constructor(spec:NativeSkillSpec,options:any={}){this.spec=spec;this.options=options;this.id=options.id||spec.id;this.rootOverride=options.root}
  candidates(){return this.rootOverride?[path.resolve(this.rootOverride)]:[...(process.env[this.spec.env]?[path.resolve(process.env[this.spec.env] as string)]:[]),...this.spec.candidates.map(p=>path.resolve(p))]}
  async verify(root:string){await access(path.join(root,'SKILL.md'));for(const file of this.spec.required)await access(path.join(root,file))}
  async locate(){
    const tried=[];
    for(const root of this.candidates()){
      try{await this.verify(root);return root}catch(e:any){tried.push(`${root}（${e.code==='ENOENT'?'缺少文件':e.message}）`)}
    }
    throw new Error(`未找到可用的 ${this.id} Skill。设置 ${this.spec.env} 指向 Skill 目录。已尝试：${tried.join('；')}`);
  }
  async check(){
    const root=await this.locate();
    // Optional tooling may be installed next to the Skill or in the shared runtime.
    const extra=(process.env.SKILL_NODE_PATHS||'').split(':').filter(Boolean);
    const roots=[root,path.join(root,'node_modules'),...extra];
    const notes=Object.entries(this.spec.optional||{}).filter(([,module])=>!installed(module,roots)).map(([label,module])=>`缺少可选工具 ${label}（${module}）`);
    const manifest=await this.describe();
    return {id:this.id,stages:['plan','keyframes','storyboard','production'],path:root,version:manifest.version,capabilities:Object.fromEntries(Object.entries(manifest.capabilities).map(([key,value]:any)=>[key,value.available])),...(notes.length?{notes}:{})};
  }
  async describe():Promise<SkillManifest>{
    const root=await this.locate();
    const groups=this.spec.capabilities||{};
    const capabilities:Record<string,any>={};
    for(const [key,value] of Object.entries(groups))capabilities[key]=await detectCapability(root,value);
    if(this.spec.soundFiles&&!capabilities.sound_design){
      const found:string[]=[];
      for(const file of this.spec.soundFiles)if(await exists(path.join(root,file)))found.push(file);
      capabilities.sound_design=capability(found.length>0,found,found.length?'找到声音规则文件':'未找到声音设计规则');
    }
    if(this.spec.nativeEditor&&!capabilities.native_editor){
      const found:string[]=[];
      for(const file of this.spec.nativeEditor)if(await exists(path.join(root,file)))found.push(file);
      capabilities.native_editor=capability(found.length>0,found,found.length?'找到原生编辑器入口':'该 Skill 没有原生编辑器');
    }
    let resources:SkillResource[]=[];
    for(const resource of this.spec.resources||[]){
      if(await exists(path.join(root,resource)))resources.push({path:resource,kind:resource.endsWith('SKILL.md')?'entry':'reference'});
    }
    // Required files are part of what identifies this Skill version: a changed
    // rules file must move the fingerprint and trigger re-validation.
    for(const required of this.spec.required){
      if(!resources.some(resource=>resource.path===required)&&await exists(path.join(root,required)))resources.push({path:required,kind:'required'});
    }
    if(!resources.some(resource=>resource.path==='SKILL.md'))resources.unshift({path:'SKILL.md',kind:'entry'});
    return composeManifest({id:this.id,name:this.id,root,capabilities,resources,phases:this.spec.phases||defaultPhases,checkpoints:this.spec.checkpoints||defaultCheckpoints,detail:this.spec.detail});
  }
  async phases(){return (await this.describe()).phases}
  async motionLibrary():Promise<MotionRecipe[]>{
    if(!this.spec.motionRecipes)throw new Error('该 Skill 没有可浏览的动效库');
    return this.spec.motionRecipes(await this.locate());
  }
  async prepareTask(task:any){
    const root=await this.locate();
    const manifest=await this.describe();
    const rules=task.stage==='conversation'?conversationRules:task.stage==='plan'?planRules:task.stage==='keyframes'?keyframesRules:task.stage==='storyboard'?storyboardRules:task.sceneId?productionRepairRules:productionRules;
    let recipes='';
    if(this.spec.motionRecipes&&['keyframes','storyboard','production'].includes(task.stage)){
      try{const library=await this.motionLibrary();recipes=`可用配方（真实检测，motionRefs 只能引用这些 ID）：${JSON.stringify(library.map(recipe=>recipe.id))}\n`}catch{}
    }
    return `${this.spec.intro}\n${sharedRules({...task,approvedPlan:undefined,approvedStoryboard:undefined,assetManifest:undefined,skillManifest:undefined},root)}${recipes}\n技能能力（本地检测）：${JSON.stringify(Object.fromEntries(Object.entries(manifest.capabilities).map(([key,value]:any)=>[key,{available:value.available,count:value.count}])))}\n${rules}\n请按需读取工作目录中的 approved-plan.json、approved-storyboard.json 和 asset-manifest.json。\n${closing}`;
  }
  async readDirs(){return [await this.locate()]}
  validateOutput(result:any,stage:string){return validateArtifact(result,stage)}
  validatePlan(result:any){return validatePlan(result)}
  async compatibility(){
    const manifest=await this.describe();
    const checks=[
      {id:'skill-available',ok:true,detail:`${manifest.name} ${manifest.version}`},
      {id:'workflow',ok:manifest.capabilities.workflow.available,detail:manifest.capabilities.workflow.detail},
      {id:'storyboard',ok:manifest.capabilities.storyboard.available,detail:manifest.capabilities.storyboard.detail},
    ];
    return {compatible:checks.every(check=>check.ok),verified:true,checks,report:checks.map(check=>`${check.ok?'PASS':'FAIL'} ${check.id} · ${check.detail}`).join('\n'),generatedAt:new Date().toISOString()};
  }
}

export const home=(...parts:string[])=>path.join(os.homedir(),...parts);
