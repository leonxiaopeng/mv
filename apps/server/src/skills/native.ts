import {access} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {existsSync} from 'node:fs';
import {createRequire} from 'node:module';
import {validateArtifact,validatePlan} from '../../../../packages/shared/src/contracts.ts';
import type {MotionRecipe,SkillCheckpoint,SkillManifest,SkillPhase,SkillResource} from '../../../../packages/shared/src/types.ts';
import {capability,composeManifest,detectCapability,exists} from './detect.ts';

const localRequire=createRequire(import.meta.url);
const localPath=(value:string)=>value.startsWith('/')||value.startsWith('~')||value.includes(path.sep);
// Tools may be a Node package (resolved next to the Skill, the shared runtime
// or the controller) or an executable path (e.g. a Python script).
export const toolInstalled=(name:string,roots:string[])=>{
  if(localPath(name))return existsSync(path.resolve(name));
  for(const root of roots){
    try{createRequire(path.join(root,'package.json')).resolve(name);return true}catch{}
  }
  try{localRequire.resolve(name);return true}catch{return false}
};
const browserExecutable=()=>[process.env.CHROME_PATH,process.env.REMOTION_CHROME_EXECUTABLE,process.env.ASSET_CAPTURE_CHROME,'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','/Applications/Chromium.app/Contents/MacOS/Chromium'].find(file=>file&&existsSync(file))||null;
const skillRoots=(root:string)=>[root,path.join(root,'node_modules'),...(process.env.SKILL_NODE_PATHS||'').split(':').filter(Boolean)];
export const optionalToolNotes=(spec:NativeSkillSpec,root:string)=>Object.entries(spec.optional||{}).filter(([,module])=>!toolInstalled(module,skillRoots(root))||(/puppeteer|playwright/i.test(module)&&!browserExecutable())).map(([label,module])=>`缺少可选工具 ${label}（${module}）`);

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
  soundSources?:string[];
  nativeEditor?:string[];
}

const styleNotes=(task:any)=>[task.template?`用户从 Skill 官方资源中选择的风格参考：${JSON.stringify(task.template)}。请以 Skill 自身文件为准读取对应资源（若含 source 路径请打开该文件），再结合素材与用户要求适配，不要机械照搬演示内容。`:'',task.styleReferences?.length?`参考图片位于 ${task.styleReferences.map((ref:any)=>ref.path).join('、')}；仅用于配色、构图、字体或质感参考，不要当作成片素材直接插入。`:''].filter(Boolean).join('\n');
const sharedRules=(task:any,root:string)=>`读取 ${root}/SKILL.md，按 SKILL.md 的要求查阅 references、模板和示例；以实际返回的正文为准，长文被截断时补读，需要时可按 Skill 流程自行决定阅读顺序与范围。
动效与渲染路径：先读工作目录 skills_producer/context/motion-registry.json。若 motionSkill.cards 列出了当前 Skill 的真实动效卡，按 Skill 流程选卡（motionRefs 写真实卡 ID 并读取卡片源码/说明，不得凭名称伪称复用）；只有项目显式使用共享时间轴引擎（timeline.json）时，才使用 platform components（kinetic-title、lower-third、count-up、caption-stack、progress-bar、bar-chart、code-block、terminal-type、logo-lockup、callout-badge），已有组件只填写 props，不为单个镜头生成新动画代码。没有合适组件/卡片时，可以把候选组件写在工作目录（实现文件 + motion-candidates.json 列出 id/文件/用途），但不要声称它已可用：平台不会渲染公共库以外的组件，需先加入公共动效库并测试。在摘要说明新组件名、用途和需要的测试。
你是创作执行器。外部程序负责审批、版本控制和导出；Skill 自带工作台/编辑器由平台按适配器托管，不要自行启动、关闭或写入 Skill 目录；不要初始化或改写 Skill 的 state 流程（例如 00_本期控制/state.json），不要调用会改变流程状态或替用户提交外部任务的命令，也不要改变本工作台的流程状态。
与用户确认：按所选 Skill 规则推进；需要用户决定时，可以使用统一交互协议暂停并提问（question/choice/clarification/approval/revision_request，单个或多个问题、单选/多选/自由回答都可以），等用户回答后从当前阶段继续。问题和选项应基于当前项目真实内容；用户已回答或授权由你推荐的事项不要重复询问。平台已有的方案、分镜、成片审核按钮由工作台审批流程负责，不要用交互协议重复请求这些审批；不需要用户决定的常规细节按 Skill 默认规则推进。
当前任务：${JSON.stringify({...task,analysis:undefined,assetManifest:undefined,approvedPlan:undefined,approvedStoryboard:undefined,skillManifest:undefined,conversation:undefined})}
skills_producer/context/asset-manifest.json 是平台对素材的客观分析（时长、画幅、字幕条数、关键帧图片路径）；AI 推断的描述必须标为推断，并以运行记录中真实打开文件为证据。public/assets 下保留用户素材的原目录。
分镜与制作阶段优先查当前 Skill 的真实动效库与源码，再决定复用、组合或新写；复用时在 scene 写 motionRefs:['配方 ID']（只能用任务里列出的真实存在的 ID），新写可写 motionNote，不得凭名称伪称复用。用户指定某镜动效时只调整该镜。\n若 task.targetSceneId 有值，本轮只修改该镜设计；其他镜头的内容、顺序、时长与素材保持原样，输出仍保留完整分镜。返修意见中的 sceneId 指定镜头，visualNotes 是口播没有提及但画面需要展示的内容，assets 是本次新加素材的相对路径；按镜头落实，并在本轮产物的 design 与素材引用中体现。不要把 visualNotes 冒充口播原文。

素材访问：Remotion 的 staticFile 只读取工程根目录下的 public/。如果 Skill 的原生工程根目录不是工作目录根（例如 remotion/ 或 template/），优先在该工程的 public/ 下建立名为 assets、指向工作目录 public/assets 的相对符号链接（平台会自动补建并校验；不要复制整套素材副本，工程内软链不重复入库）；仅当运行环境不支持软链时才复制，保持子目录结构。指向工作目录外的链接会被拒绝。分镜里 scenes[].assets 写相对于 assets 的路径（如 D01/图.png），代码里用 staticFile('assets/...')。\n${styleNotes(task)}`;

const planRules=`本阶段由所选 Skill 主导：按 Skill 的 SKILL.md、references、template 与 scripts 完成素材整理、口播/字幕/文稿梳理、镜头草案和视觉方向；平台只定义阶段边界、审核流程与适配产物。可按 Skill 规范读取所需资源并运行阶段脚本，中间产物只写当前任务目录。
阶段边界：本阶段不写任何动画源码、不建完整 Remotion 工程、不导出视频；方案经用户批准后进入关键帧/分镜阶段。
先读取 skills_producer/context/asset-manifest.json（平台客观分析数据）。按 Skill 方法把真实素材按用途归组并规划到镜头，不需要逐文件写识别声明或 assetNotes，也不要编造素材描述；多个音频不能按文件顺序随意认定主口播；不伪造素材。
平台审核适配产物：在工作目录根写 creative-plan.json：
{"schemaVersion":2,
 "understanding":{"summary":"一段话概述素材组成、主口播与关键素材（不逐文件描述）","narrationAsset":"主口播的精确相对路径（无口播则省略）"},
 "script":{"source":"口播/字幕/文稿来源的相对路径","format":"narration|subtitle|script","text":"整理后的口播稿（保留原意与事实）","paragraphs":[{"narration":"一句/一段口播原文","startSeconds":0,"endSeconds":6.2,"sceneId":"s01","onScreen":{"prompts":["画面需要展示的提示词或文字"],"keywords":["关键词"],"notes":"口播之外的补充说明"},"visualIntent":"这一段为什么这样拍、画面表达建议","materials":[{"path":"真实素材相对路径","startSeconds":0,"endSeconds":4.5,"note":"素材用途"}],"questions":["AI 无法确定、需要与用户讨论的问题"]}],"sentences":[{"text":"一句口播","startSeconds":0,"endSeconds":3.2,"sceneId":"s01"}],"questions":["脚本级待讨论问题"],"notes":"缺失、时间不确定或需要用户补充的地方"},
 "style":{"direction":"视觉方向与参考依据","references":["实际读取的参考文件名"],"notes":"取舍与风险"},
 "assets":{"existing":["skills_producer/context/asset-manifest.json 里的资产 id"],"needs":[{"id":"n1","kind":"image|video|webpage|audio|graphic|document","description":"具体要什么","purpose":"哪一镜、承担什么叙事作用","scenes":["s01"],"status":"existing|to_retrieve|to_generate|to_animate|unavailable","assetId":"已有素材 id（仅 existing）","providerHints":["可用来源"],"licenseNote":"授权风险"}]},
 "scenes":[{"id":"s01","purpose":"这一镜的叙事作用","narration":"本镜口播原文或空字符串","visual":"画面怎么变化、镜头怎么走","durationSeconds":6,"assets":["public/assets 下真实存在的相对路径"],"assetRefs":["n1"],"motion":[{"kind":"motion_recipe","id":"真实配方 ID"},{"kind":"remotion_graphic","note":"自绘内容"}]}],
 "skillSources":["实际读过并采用的 Skill 文件"],
 "capabilityUse":[{"capability":"storyboard","sources":["实际读过的文件"],"note":"用到了什么"}],
 "openQuestions":[]}
平台字段硬性要求（不替代 Skill 的创作方法）：
- skillSources 只列所选 Skill 自身目录下的资源（如 SKILL.md、references/intake.md）；不要把工作目录里平台注入的文件（skills_producer/context/motion-registry.json、skills_producer/context/asset-manifest.json、creative-script.json、素材文件）写进 skillSources，这些写在 capabilityUse 或 script 字段中。
- 镜头 id 稳定唯一，覆盖整片；durationSeconds 总和接近主口播时长（无口播按内容估时）；不写 frame 编号。
- script 必须来自真实素材：字幕/文稿/口播音频能确认的内容写入 text 与 paragraphs/sentences（带真实 startSeconds/endSeconds 与 sceneId）；缺失时在 notes 说明并通过交互请用户补充，不得编造口播稿。
- 创作脚本（script）由所选 Skill 按其专业创作规范主动整理：结合口播、字幕、录屏、图片、代码等真实素材理解并匹配素材，用户不必逐项标注；至少体现按语义段落整理的口播及起止时间、口播之外的画面提示词/关键词/补充说明、各段适合使用的素材路径及片段、创作意图与画面表达建议、AI 无法确定而需要与用户讨论的问题。可按 Skill 规范增加字段；已有录音的真实口播原文与时间必须保留。脚本是贯穿后续分镜、视觉设计与制作并可继续由用户编辑或对话修订的动态文档（平台会同步为 creative-script.json）。
- 静态预览设计产物以所选 Skill 的定义为准：Skill 定义了预演/风格帧产物时按 Skill 规范产出即可，平台会自动适配发现 Skill 原生产物（也可在 creative-plan.json 的 style.frames 索引路径帮助平台定位），并优先采用；仅当 Skill 未定义或未产出可用产物时，才由平台依据 scenes[].assets 与真实上传素材合成静态预览帧兜底，并在页面明确标注为平台兜底。不要伪造不属于 Skill 产物的静态帧。
- scenes[].assets 只能写 skills_producer/context/asset-manifest.json 中真实存在且已分析的素材，或本轮通过 skills_producer/context/asset-finder.mjs 下载到上传目录 found/... 并写入 skills_producer/context/found-assets.json 的真实文件（使用工具返回的 relativePath）；禁止把待检索/待生成写成现有文件。status=existing 必须用 assetId 指向 skills_producer/context/asset-manifest.json 中的真实资产。
- 素材使用应基于真实口播/字幕与素材库；可参考 Skill 规则判断风格与素材路线，不要把同一套装饰套满所有镜头；视频文件未采用时按 Skill 规则在 notes 说明原因，不默默忽略。
- 动效建议只能使用当前 Skill 真实存在的配方（见任务里的可用配方清单）或通用 Remotion 图形；没有动效写 none。
- 需要配音、TTS、外部生图生视频时写成 needs 的 to_generate 并准备任务包，不要代提交。
Skill 流程中的用户确认与平台审批：平台级方案/分镜/成片审批由工作台按钮负责；需要用户确认或补充时，可使用统一交互协议提问并等待回答，不必限于固定节点或固定问题；openQuestions 可用于记录不阻塞的备注。`;

const conversationRules=`只执行创作对话协作阶段：结合当前 Skill 的 SKILL.md、专业规范与工作目录素材，响应用户补充的创作意图、画面文字、素材匹配、表达优化或问题。
工作目录有 creative-script.json（当前动态创作脚本）、skills_producer/context/asset-manifest.json（真实素材分析）以及存在时的 creative-plan.json / skills_producer/context/approved-storyboard.json。必须主动把能落实的修改写入工作目录的 creative-script.json，而不是只给修改建议；可按 Skill 规范增加字段，不受固定模板限制。已有录音或字幕的真实口播内容（paragraphs[].narration 与起止时间、sentences、text）保持原文与时间，只优化画面提示词/关键词/补充说明/素材片段/创作意图/待讨论问题；没有已有录音时才可按用户意图整理口播表达。素材只引用真实存在的路径，不编造文件或素材 ID。Skill 工作台由平台托管，不要自行启动/关闭/写入 Skill 目录，不要改写 Skill state、修改审批记录或控制代码；需要用户拍板时按统一交互协议提问。完成后回复简短修改摘要。`;

const keyframesRules=`本阶段是平台的关键帧/分镜审核节点：按所选 Skill 的 SKILL.md 与规则完成分镜、关键帧或设计产物（Skill 要求 SHOTBOOK 等原生产物时一并产出），并输出平台适配的 storyboard.json。
阶段边界：本阶段不要写任何 TSX/JSX/Remotion 动画源码，不要创建 Remotion 工程、package.json、studio-artifacts.json 或 timeline.json，不要运行 Remotion 渲染或构建，也不要安装依赖；如 Skill 定义本阶段的静态检查脚本可按需运行，中间产物只写当前任务目录。
阅读工作目录的 creative-script.json（动态创作脚本），与分镜/关键帧保持内容一致；如实际设计需要补充画面提示词、关键词、补充说明、素材片段或待讨论问题，可直接更新 creative-script.json 交由平台同步；已有录音的真实口播原文与时间范围必须保留，只优化视觉表达，脚本格式不要受固定模板限制。
必须保留方案中每个镜头的 id 与叙事意图；确需删除、合并或新增镜头时在最终摘要说明原因，平台会把缺口作为审核警告交给你在返修时补齐。若关键帧阶段确实需要用户决定风格、结构或素材取舍，按统一交互协议向用户提问并等待回答；方案与关键帧审批本身仍由平台审核流程负责。
素材范围：creative-plan.json（已批准方案副本）的镜头 id、叙事意图、口播与用户已确认的视觉路线必须保留；素材可从 skills_producer/context/asset-manifest.json 里真实存在且已分析的素材中为每镜选择最贴切的文件；方案中 to_retrieve/unavailable 的素材不得冒充存在。缺素材时可使用工作目录的 skills_producer/context/asset-finder.mjs 检索公开真实素材（下载后引用 found/... 返回路径）；仍无结果再按 Skill 规则用已有素材或动效表达并在 design 说明；整镜确实无法表达的写 assetRequests:[{kind:'image'|'video',description:'具体缺什么'}]。
按 Skill 规则进行镜头素材分配，不要把同一套背景、胶带、印章、贴纸、字体原样铺满所有镜头；返修 task.targetSceneId 时只改该镜，其他镜头保持原样。
动效：落实方案给该镜的动效建议；复用配方时写 motionRefs:['真实配方 ID']（只能用任务里列出的真实存在的 ID），新写写 motionNote，不得凭名称伪称复用。
写完整 storyboard.json（平台适配格式；不需要 studio-artifacts.json）：
{"schemaVersion":1,"fps":30,"width":1920,"height":1080,"scenes":[{"id":"s01","startFrame":0,"durationFrames":90,"narration":"口播","design":"画面与动效设计（含入场/动作峰值/落定三个节点）","assets":[],"motionRefs":[],"keyframes":["skills_producer/design-keyframes/s01/01-入场.svg","skills_producer/design-keyframes/s01/02-中段.svg","skills_producer/design-keyframes/s01/03-落定.svg"]}]}
时间轴从 0 连续，帧数按 fps 与方案 durationSeconds/口播时长换算；素材使用 public/assets 下的相对路径（scenes[].assets 写相对 assets 的路径，如 D01/图.png）。
关键帧设计（如 Skill 需要关键帧审核）：每个镜头提供关键节点的静态关键帧设计，真实使用 public/assets 中该镜引用的素材；文件放在工作目录内 Skill 或适配器约定的相对路径（示例 skills_producer/design-keyframes/<sceneId>/<序号>-<节点>.svg|png|jpg|jpeg|webp），并在 storyboard.json 每个 scene 的 keyframes 中列出真实存在的相对路径。关键帧是静态设计示意，不是 Remotion 动画实现。
产物齐全（storyboard.json + Skill 要求的产物 + 关键帧文件）后回复摘要。若 task.targetSceneId 有值，本轮只修改该镜的设计与关键帧，其他镜头的内容、顺序、时长、素材与关键帧保持原样，输出仍保留完整分镜。`;

const storyboardRules=`本阶段是平台的首镜实现审核节点：工作目录里的 skills_producer/context/approved-storyboard.json 是用户已经确认的关键帧与分镜 JSON（来自 keyframes 阶段），creative-plan.json 是已批准的创作方案快照。请按所选 Skill 的流程实现首镜可渲染动画/工程骨架并输出可渲染产物与 studio-artifacts.json / storyboard.json；不要重新设计或改动已批准分镜的 fps、画幅、scenes 的 id/startFrame/durationFrames/narration/design/assets/keyframes 等结构（可在该结构上补首镜实现）。
其余镜头按所选 Skill 的流程处理；若 Skill 规定首镜先确认再制作其余镜头，则保留已批准分镜内容与必要占位，不导出最终 MP4。不要重新生成已确认的关键帧或重写整套分镜。按 Skill 规则完成必要的首镜验证；平台在阶段结束后统一验证并渲染首镜预览与缩略图（*.thumb.jpg 可优先查看）。
若首镜实现确实需要用户决定风格/结构/素材取舍，按统一交互协议向用户提问并等待回答；方案、关键帧与首镜审批由平台审核流程负责。
素材使用遵循已批准分镜/方案以及平台弹窗确认的素材策略；方案中 to_retrieve/unavailable 的素材不得冒充存在。动效复用真实配方并记录来源，不伪造素材或音频。
共享引擎方式：若适配器使用共享时间轴引擎，保留/更新 storyboard.json，可按需写 timeline.json sidecar（格式同平台规范），motion component 只能是公共动效库组件；不需要新建 Remotion 工程。
原生工程方式：写 studio-artifacts.json 索引 {"storyboard":"原生输出目录/storyboard.json","remotion":{"root":"原生输出目录/remotion","entry":"src/index.tsx","componentModule":"src/video.tsx","componentExport":"Video","compositionId":"Video"}}，所有路径必须指向工作目录内真实存在的文件。entry 必须用 registerRoot 注册，compositionId 必须与 Composition 的 id 一致。
时间轴连续，时长匹配口播；素材使用 public/assets 下的文件配合 staticFile。不得安装依赖或创建 node_modules，不导出最终 MP4，不写工作目录之外的文件。
阅读 creative-script.json（动态创作脚本）保持工程与脚本一致；发现脚本中画面表达、素材片段或说明需要补充时可更新 creative-script.json（保留已有录音的真实口播原文与时间范围，只优化视觉表达）。`;

const productionRules=`本阶段是平台的整片制作节点：基于工作目录内已批准的 skills_producer/context/approved-storyboard.json 与 creative-plan.json（已批准方案快照），按所选 Skill 流程一次完成整片所有镜头的正式制作，不要逐镜分批，也不要只处理首镜或把其余镜头留在待制作/占位状态。沿用已批准工程结构、首镜视觉语言与已批准关键帧设计，复用已有源码、动效组件和素材，完成所有镜头的真实可渲染实现；不要重新设计或改动已批准结构，保留原分镜的 fps、画幅以及 scenes 里的 id/startFrame/durationFrames/narration/design/assets 字段不变。阅读 creative-script.json（动态创作脚本），制作中如发现画面文字、素材片段或创作说明需要补充可更新 creative-script.json 保持与成片一致（已有录音的真实口播原文与时间范围必须保留，只优化视觉表达）。
按 Skill 规则完成必要检查并交付可分镜适配 JSON（storyboard.json）与可渲染产物索引（studio-artifacts.json 或适配器约定格式）；平台统一验证并渲染整片预览。不得安装依赖或创建 node_modules，素材使用 public/assets 下的文件配合 staticFile，不导出最终 MP4，不写工作目录之外的文件。`;
const productionRepairRules=`本阶段是平台的单镜返修节点（task.sceneId）：按所选 Skill 规范只修改实现这一镜所需的源码与素材引用，其他镜头的内容、实现、顺序、时长与素材保持原样，不要重做整片；工作目录里的 skills_producer/context/approved-storyboard.json 是整片的已批准结构，creative-plan.json（已批准方案快照）包含该镜的创作方案与素材需求。阅读 creative-script.json；如本镜返修补充了画面文字、素材片段或说明，可同步更新 creative-script.json（保留已有录音的真实口播原文与时间范围，只优化视觉表达）。保留原分镜的 fps、画幅以及 scenes 里的 id/startFrame/durationFrames/narration/design/assets 字段不变；不要重新设计或改动已批准的结构，输出仍保留完整分镜与 studio-artifacts.json 索引（格式同上一阶段），时间轴连续，时长匹配口播。
沿用已批准工程结构与工作目录中已存在的源码。不得安装依赖或创建 node_modules，素材使用 public/assets 下的文件配合 staticFile，不导出最终 MP4，不写工作目录之外的文件。`;

const closing=`平台边界：禁止安装或更新依赖或创建 node_modules（平台渲染器从共享 runtime 解析依赖）、禁止导出最终 MP4（预览可选）、禁止写工作目录之外的文件、禁止伪造素材或动画、禁止用静态图冒充动画。
遇到素材缺失、工具不可用或某镜无法按方案实现时，按所选 Skill 的规则处理（包括素材降级、图形替代、记录缺口或向用户提问），把取舍写进产物、design 和最终摘要；不得伪造。只有整镜的叙事无法表达时才写 assetRequests，并在摘要说明。
素材检索/下载优先使用工作目录提供的 skills_producer/context/asset-finder.mjs 和已有授权来源（见任务里的素材检索工具说明）；页面截图/图片视频生成/TTS 等当前工具或授权确实不可用时，不要安装、不要提交或伪造，继续完成不依赖它的部分，并在最终摘要列出。如果需要用户决定，必须立即发出统一交互协议并暂停当前轮；不要把阻塞问题写入摘要、openQuestions 或 creative-script.questions 后继续推进。只有不需要用户决定时，才回复完成摘要：完成项、未完成项、替代方案、缺失素材和已做的真实检查。`;

const defaultPhases:SkillPhase[]=[
 {id:'plan',title:'素材理解与创作规划',description:'按 Skill 规则完成素材理解、脚本与创作方案',reads:['SKILL.md'],outputs:['creative-plan.json'],checkpoint:'platform:plan',platform:'plan',kind:'approval'},
 {id:'keyframes',title:'分镜与关键帧',description:'按 Skill 规则完成分镜与关键帧设计',reads:['SKILL.md'],outputs:['storyboard.json'],checkpoint:'platform:keyframes',platform:'keyframes',kind:'approval'},
 {id:'storyboard',title:'首镜实现',description:'实现首镜与可渲染工程骨架',reads:['SKILL.md'],outputs:['storyboard.json','studio-artifacts.json'],checkpoint:'platform:storyboard',platform:'storyboard',kind:'approval'},
 {id:'production',title:'整片制作',description:'按 Skill 规则完成整片并交付审核',reads:['SKILL.md'],outputs:['studio-artifacts.json'],checkpoint:'platform:delivery',platform:'production',kind:'approval'},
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
    const notes=optionalToolNotes(this.spec,root);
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
    if(this.spec.soundSources&&!capabilities.sound_sourcing){
      const found:string[]=[];
      for(const file of this.spec.soundSources)if(await exists(path.join(root,file)))found.push(file);
      capabilities.sound_sourcing=capability(found.length>0,found,found.length?'找到音效检索/下载工具':'未找到音效检索工具');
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
    return `${this.spec.intro}\n${sharedRules({...task,approvedPlan:undefined,approvedStoryboard:undefined,assetManifest:undefined,skillManifest:undefined},root)}${recipes}\n技能能力（本地检测）：${JSON.stringify(Object.fromEntries(Object.entries(manifest.capabilities).map(([key,value]:any)=>[key,{available:value.available,count:value.count}])))}\n${rules}\n请按需读取工作目录中的 approved-plan.json、skills_producer/context/approved-storyboard.json 和 skills_producer/context/asset-manifest.json。\n${closing}`;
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
