import {access} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {createRequire} from 'node:module';
import {validateArtifact,validatePlan} from '../../../../packages/shared/src/contracts.ts';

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
}

const sharedRules=(task:any,root:string)=>`读取 ${root}/SKILL.md，并按 SKILL.md 的要求读取当前阶段需要的 references、模板和示例；以实际返回的正文为准，长文被截断时补读。
你是创作执行器。外部程序负责审批、版本控制和导出；不要启动 Skill 自带工作台，不要初始化或改写 Skill 的 state 流程（例如 00_本期控制/state.json），不要调用会改变流程状态或替用户提交外部任务的命令，也不要改变本工作台的流程状态。
当前任务：${JSON.stringify(task)}
分镜与制作阶段优先查当前 Skill 的真实动效库与源码，再决定复用、组合或新写；复用时在 scene 写 motionRefs:[{skill:task.skillId,id:'卡片 ID'}]，新写可写 motionNote，不得凭名称伪称复用。用户指定某镜动效时只调整该镜。\n若 task.targetSceneId 有值，本轮只修改该镜设计；其他镜头的内容、顺序、时长与素材保持原样，输出仍保留完整分镜。返修意见中的 sceneId 指定镜头，visualNotes 是口播没有提及但画面需要展示的内容，assets 是本次新加素材的相对路径；按镜头落实，并在本轮产物的 design 与素材引用中体现。不要把 visualNotes 冒充口播原文。

素材：public/assets 下保留用户素材的原目录。制作单镜时只阅读任务 assets 列表所需素材和当前镜头代码，不重新扫描整片素材；其他阶段按 Skill 规则阅读实际音频、字幕、录屏、文稿和代码，自行判断素材之间的关系。任务里的 analysis 只有目录与媒体元信息，不是内容分析。多个音频时不能按文件顺序认定主口播；选定后把 analysis.assets[].relativePath 中的精确值写入 narrationAsset，没有口播就省略。无法识别的文件说明原因，不伪造分析结果。

素材访问：Remotion 的 staticFile 只读取工程根目录下的 public/。如果 Skill 的原生工程根目录不是工作目录根（例如 template/ 或项目子目录），把 public/assets 复制到该工程的 public/assets 下，保持子目录结构；不要用符号链接（产物收集器会拒绝）。分镜里 scenes[].assets 写相对于 assets 的路径（如 D01/图.png），代码里用 staticFile('assets/...')。`;

const planRules=`只执行 plan 阶段，不写任何动画源码、不建 Remotion 工程、不导出视频。这一步的产物是一份让用户审核的“分镜大纲”，不是分镜本身。
先完成素材内容分析，再规划整片：确定叙事结构、镜头顺序、每镜的口播、画面意图与时长，并按 Skill 规则给出视觉方向。本轮必须先实际读取 SKILL.md 与本阶段用到的参考文件。
在工作目录根写 plan.json：
{"schemaVersion":1,
 "understanding":{"summary":"对素材内容的判断（说了什么、谁在讲、哪些是音乐/音效/画面）","narrationAsset":"主口播的精确相对路径（无口播则省略）","assetNotes":[{"path":"相对路径","note":"该素材是什么、计划怎么用"}]},
 "style":{"direction":"视觉方向与参考依据","references":["实际读取的参考文件名"],"notes":"取舍与风险"},
 "scenes":[{"id":"s01","purpose":"这一镜在叙事里承担什么","narration":"本镜口播原文或空字符串","visual":"画面怎么变化、镜头怎么走","durationSeconds":6,"assets":["相对路径"]}],
 "skillSources":["实际读过并采用的 Skill 文件"],
 "openQuestions":["需要用户在审核时决定的事项"]}
要求：scenes 覆盖整支视频，id 稳定且唯一；durationSeconds 之和与主口播音频时长接近（无口播时按内容估时）；不要写 frame 编号，那是下一阶段的事。
Skill 里要求“先确认风格/分镜再制作”的步骤，在这里对应成：把判断和依据写进 plan.json，由工作台的分镜大纲审核交给用户。`;

const storyboardRules=`只执行 storyboard 阶段，依据工作目录内已批准的 approved-plan.json 输出完整分镜，并真实完成首镜的 Remotion 动画；其余镜头可以在 design 中明确标记为待制作。
必须保留大纲中每个镜头的 id 与叙事意图；如果确需删除、合并或新增镜头，在最终摘要里说明原因——平台会对照已批准大纲检查覆盖，缺镜头会直接失败。不要在运行中停下来等待对话确认。

产物约定：在工作目录根写 studio-artifacts.json 索引：
{"storyboard":"原生输出目录/storyboard.json","remotion":{"root":"原生输出目录/remotion","entry":"src/index.tsx","componentModule":"src/video.tsx","componentExport":"Video","compositionId":"Video"},"preview":"原生输出目录/preview.mp4"}
所有路径必须指向工作目录内真实存在的文件；preview 和 componentModule 可以省略，已有 MP4 可以直接索引。entry 必须用 registerRoot 注册，compositionId 必须与 Composition 的 id 一致；注意实际文件后缀可能是 .ts。componentModule 只有在导出可直接渲染的纯视频组件时才填写，它不能依赖 registerRoot。
标准分镜 JSON：{"schemaVersion":1,"fps":30,"width":1080,"height":1920,"entry":"src/index.tsx","compositionId":"Video","scenes":[{"id":"s01","startFrame":0,"durationFrames":90,"narration":"口播","design":"画面与动效设计","assets":[],"assetRequests":[{"kind":"image","description":"需要用户提供的具体画面"}],"implementation":{"engine":"remotion","componentId":"Scene01"}}]}。仅当现有素材不足且确实需要用户补充图片或视频时写 assetRequests，不得把缺失素材编造成已有文件。镜头时间轴从 0 连续，时长与口播匹配，素材使用 public/assets 下的文件配合 staticFile。`;

const productionRules=`只执行 production 阶段的当前镜头（task.sceneId），只修改实现这一镜所需的代码与素材引用，不重做其他镜头；工作目录里的 approved-storyboard.json 是整片的已批准结构。保留原分镜的 fps、画幅以及 scenes 里的 id/startFrame/durationFrames/narration/design/assets 字段不变；不要重新设计或改动已批准的结构。
沿用已批准工程结构与工作目录中已存在的源码，重新输出标准分镜 JSON 与 studio-artifacts.json 索引（格式同 storyboard 阶段），时间轴连续，时长匹配口播。`;

const closing=`禁止：安装或更新依赖（工作目录的 node_modules 已指向共享 runtime）、导出最终 MP4（预览可选）、写工作目录之外的文件、伪造素材或动画、用静态图冒充动画。
如果 Skill 流程需要页面截图、图片/视频生成、TTS、素材下载等当前工作目录没有的工具或授权：不要安装、不要提交，按 Skill 规则说明缺少项，继续完成不依赖它的部分，并在最终摘要列出。最终只回复完成摘要：完成项、未完成项、缺失素材和已做的真实检查。`;

export class NativeSkillAdapter {
  id:string;
  spec:NativeSkillSpec;
  options:any;
  constructor(spec:NativeSkillSpec,options:any={}){this.spec=spec;this.options=options;this.id=options.id||spec.id}
  candidates(){return this.options.root?[path.resolve(this.options.root)]:[...(process.env[this.spec.env]?[path.resolve(process.env[this.spec.env] as string)]:[]),...this.spec.candidates.map(p=>path.resolve(p))]}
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
    const roots=[root,path.join(root,'node_modules'),path.join(os.homedir(),'.codex/skills/video-talkcraft/runtime/node_modules')];
    const notes=Object.entries(this.spec.optional||{}).filter(([,module])=>!installed(module,roots)).map(([label,module])=>`缺少可选工具 ${label}（${module}）`);
    return {id:this.id,stages:['plan','storyboard','production'],path:root,...(notes.length?{notes}:{})};
  }
  async prepareTask(task:any){
    const root=await this.locate();
    const rules=task.stage==='plan'?planRules:task.stage==='storyboard'?storyboardRules:productionRules;
    return `${this.spec.intro}\n${sharedRules(task,root)}\n${rules}\n${task.stage!=='plan'&&task.approvedPlan?'已批准大纲：'+JSON.stringify(task.approvedPlan)+'\n':''}${task.approvedStoryboard?'已批准分镜：'+JSON.stringify(task.approvedStoryboard)+'\n':''}${task.feedback?.length?'返修意见：'+JSON.stringify(task.feedback)+'\n':''}${closing}`;
  }
  async readDirs(){return [await this.locate()]}
  validateOutput(result:any,stage:string){return validateArtifact(result,stage)}
  validatePlan(result:any){return validatePlan(result)}
}

export const home=(...parts:string[])=>path.join(os.homedir(),...parts);
