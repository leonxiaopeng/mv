import {access} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {createRequire} from 'node:module';
import {run} from '../agents/process.ts';
import {assert,validateArtifact,validatePlan} from '../../../../packages/shared/src/contracts.ts';
export const skillRoot=process.env.TALKCRAFT_PATH||path.join(os.homedir(),'.codex/skills/video-talkcraft');
export const runtimeRequire=createRequire(path.join(skillRoot,'runtime/package.json'));

const planRules=`只执行 plan 阶段，不写任何动画源码、不建 Remotion 工程、不导出视频。这一步的产物是一份让用户审核的“分镜大纲”，不是分镜本身。
先读取 public/assets 下整个素材文件夹（保留子目录），结合 Skill 的真实分析工具与规则分析音频内容、SRT、录屏、文稿和代码；目录扫描与 ffprobe 元信息不等于内容分析。自行识别主口播、背景音乐、音效和素材间关系，不要求用户逐文件指定用途。多个音频不能按文件顺序随意认定主口播。对无法识别的文件说明原因，不伪造分析结果。
然后规划整片：确定叙事结构、镜头顺序、每镜的口播、画面意图与时长，并从 SKILL.md / references / template 中给出视觉方向。本轮必须先实际读取 SKILL.md 与本阶段用到的参考文件。
在工作目录根写 plan.json：
{"schemaVersion":1,
 "understanding":{"summary":"对素材内容的判断（说了什么、谁在讲、哪些是音乐/音效/画面）","narrationAsset":"主口播的精确相对路径（无口播则省略）","assetNotes":[{"path":"相对路径","note":"该素材是什么、计划怎么用"}]},
 "style":{"direction":"视觉方向与参考依据","references":["实际读取的参考文件名"],"notes":"取舍与风险"},
 "scenes":[{"id":"s01","purpose":"这一镜在叙事里承担什么","narration":"本镜口播原文或空字符串","visual":"画面怎么变化、镜头怎么走","durationSeconds":6,"assets":["相对路径"]}],
 "skillSources":["实际读过并采用的 Skill 文件，如 references/cinematography.md、template/cards/xxx.md"],
 "openQuestions":["需要用户在审核时决定的事项"]}
要求：scenes 覆盖整支视频，id 稳定且唯一；durationSeconds 之和与主口播音频时长接近（无口播时按内容估时）；不要写 scene 的 frame 编号，那是下一阶段的事。
Skill 里要求“先确认风格/分镜再制作”的步骤，在这里对应成：把判断和依据写进 plan.json，由工作台的分镜大纲审核交给用户。不要启动 Skill 自身工作台，不要初始化或改写 Skill 的 state 流程，不要安装依赖，不要写工作目录之外的文件。`;

const storyboardRules=`只执行 storyboard 阶段，依据已批准的 plan.json（工作目录内的 approved-plan.json）输出完整分镜，并真实完成首镜的 Remotion 动画；其余镜头可以在 design 中明确标记为待制作。
必须保留大纲中每个镜头的 id 与叙事意图；如果确需删除、合并或新增镜头，在最终摘要里说明原因——平台会对照已批准大纲检查覆盖，缺镜头会直接失败。
可以使用 Skill 自身的 Remotion 工程结构，复用本目录已存在的工程与源码，禁止重新创建工作台。输出标准分镜 JSON（只做数据转换，不重新制作一份动画），并写 studio-artifacts.json 索引，格式 {storyboard:"原生输出目录/storyboard.json",remotion:{root:"原生输出目录/remotion",entry:"src/index.tsx",componentModule:"src/video.tsx",componentExport:"Video",compositionId:"Video"},preview:"原生输出目录/preview.mp4"}。所有路径都必须指向实际文件，preview 和 componentModule 可省略，已有 MP4 可直接索引；只有提供 componentModule 并命名导出纯视频组件才能接入实时 Player，index.tsx 仍注册同一个组件。也兼容根目录 artifact.json + src/index.tsx + src/video.tsx 形式。不要为了符合示例改造原生目录。使用 registerRoot 和 Composition 注册 Video。产物格式：{schemaVersion:1,fps:30,width:1080,height:1920,entry:'src/index.tsx',compositionId:'Video',scenes:[{id:'s01',startFrame:0,durationFrames:90,narration:'口播',design:'画面与动效设计',assets:[],implementation:{engine:'remotion',componentId:'Scene01'}}]}。时间轴连续，时长匹配口播。可使用 react、remotion 和共享 runtime 已有依赖；不得安装依赖。素材使用 public/assets 下的文件配合 staticFile。必须生成能真实播放的 Remotion 动画，不能用静态图冒充。不要导出最终 MP4，不要写工作目录之外的文件。`;

const productionRules=`只执行 production 阶段，严格按 approved-storyboard.json 实现全部镜头，保留已批准分镜的 fps、画幅及 scenes 中 id/startFrame/durationFrames/narration/design/assets 字段不变；不要重新设计或改动已批准的结构。复用真实 Talkcraft 配方并记录来源，不伪造素材或音频。沿用已批准工程结构与本目录已存在的源码。输出标准分镜 JSON 与 studio-artifacts.json 索引（格式同上一阶段），时间轴连续，时长匹配口播。不得安装依赖，素材使用 public/assets 下的文件配合 staticFile，不导出最终 MP4，不写工作目录之外的文件。`;

export class TalkcraftAdapter {
 id='video-talkcraft';
 async check(){await access(path.join(skillRoot,'SKILL.md'));for(const p of ['references/cinematography.md','references/taxonomy.md','template/cards'])await access(path.join(skillRoot,p));return {id:this.id,stages:['plan','storyboard','production'],path:skillRoot}}
 async prepareTask(task){await this.check();const rules=task.stage==='plan'?planRules:task.stage==='storyboard'?storyboardRules:productionRules;return `读取 ${skillRoot}/SKILL.md，按当前阶段引用真实 references 和 template/cards 资源。你是创作执行器，外部程序管理审批；不要启动 Skill 自身工作台或改变流程状态。\n当前任务：${JSON.stringify(task)}\n${rules}\n${task.stage!=='plan'?'已批准大纲：'+JSON.stringify(task.approvedPlan??null)+'\n':''}${task.approvedStoryboard?'已批准分镜：'+JSON.stringify(task.approvedStoryboard)+'\n':''}${task.feedback?.length?'返修意见：'+JSON.stringify(task.feedback)+'\n':''}最终只回复完成摘要：完成项、未完成项、缺失素材和已做的真实检查。`;}
 validateOutput(result,stage){return validateArtifact(result,stage)}
 validatePlan(result){return validatePlan(result)}
 // Claude Code confines file tools to the working directory; the Skill is outside it.
 async readDirs(){await this.check();return [skillRoot]}
}
