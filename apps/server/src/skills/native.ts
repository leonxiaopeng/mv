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

const sharedRules=(task:any,root:string)=>`读取 ${root}/SKILL.md，并按 SKILL.md 的要求只读取当前阶段需要的 references、模板和示例；以实际返回的正文为准，长文被截断时补读。不要一次读完整库。
动效先走本地特效注册表 motion-registry.json：按分镜需要匹配已有组件（kinetic-title、lower-third、count-up、caption-stack、progress-bar、bar-chart、code-block、terminal-type、logo-lockup、callout-badge），已有组件只填写 props，不要为单个镜头生成新的动画代码。确实没有合适组件时，可以把候选组件写在工作目录（实现文件 + motion-candidates.json 列出 id/文件/用途），但不要声称它已可用：平台不会渲染公共库以外的组件，需先加入公共动效库并测试。在摘要说明新组件名、用途和需要的测试。
你是创作执行器。外部程序负责审批、版本控制和导出；不要启动 Skill 自带工作台，不要初始化或改写 Skill 的 state 流程（例如 00_本期控制/state.json），不要调用会改变流程状态或替用户提交外部任务的命令，也不要改变本工作台的流程状态。
当前任务：${JSON.stringify(task)}
asset-manifest.json 是平台对素材的客观分析（时长、画幅、字幕条数、关键帧图片路径）；AI 推断的描述必须标为推断，并以运行记录中真实打开文件为证据。public/assets 下保留用户素材的原目录。
分镜与制作阶段优先查当前 Skill 的真实动效库与源码，再决定复用、组合或新写；复用时在 scene 写 motionRefs:['配方 ID']（只能用任务里列出的真实存在的 ID），新写可写 motionNote，不得凭名称伪称复用。用户指定某镜动效时只调整该镜。\n若 task.targetSceneId 有值，本轮只修改该镜设计；其他镜头的内容、顺序、时长与素材保持原样，输出仍保留完整分镜。返修意见中的 sceneId 指定镜头，visualNotes 是口播没有提及但画面需要展示的内容，assets 是本次新加素材的相对路径；按镜头落实，并在本轮产物的 design 与素材引用中体现。不要把 visualNotes 冒充口播原文。

素材访问：Remotion 的 staticFile 只读取工程根目录下的 public/。如果 Skill 的原生工程根目录不是工作目录根（例如 template/ 或项目子目录），把 public/assets 复制到该工程的 public/assets 下，保持子目录结构；不要用符号链接（产物收集器会拒绝）。分镜里 scenes[].assets 写相对于 assets 的路径（如 D01/图.png），代码里用 staticFile('assets/...')。`;

const planRules=`只执行规划阶段，不写任何动画源码、不建 Remotion 工程、不导出视频。这一步产出 creative-plan.json：供用户审核的创作方案与素材清单。
先真正理解素材：读取 public/assets 下的素材和 asset-manifest.json（平台用 FFprobe/FFmpeg/文本解析得到的客观清单，含视频关键帧图片路径），按当前 Skill 的规则分析口播、字幕、录屏、图片、文稿与代码；目录扫描和元信息不是内容分析。多个音频不能按文件顺序认定主口播。无法识别的文件说明原因，不伪造。
再读取当前 Skill 与本阶段相关的真实规则与资源（不要一次读完整个库），提出视觉方向，并逐镜判断需要哪些素材。
在工作目录根写 creative-plan.json（同时写一份 plan.json，内容相同）：
{"schemaVersion":2,
 "understanding":{"summary":"对素材内容的判断","narrationAsset":"主口播的精确相对路径（无口播则省略）","assetNotes":[{"path":"相对路径","note":"该素材是什么、计划怎么用"}]},
 "style":{"direction":"视觉方向与参考依据","references":["实际读取的参考文件名"],"notes":"取舍与风险"},
 "assets":{"existing":["asset-manifest.json 里的资产 id"],"needs":[{"id":"n1","kind":"image|video|webpage|audio|graphic|document","description":"具体要什么","purpose":"哪一镜、承担什么叙事作用","scenes":["s01"],"status":"existing|to_retrieve|to_generate|to_animate|unavailable","assetId":"已有素材 id（仅 existing）","providerHints":["可用来源"],"licenseNote":"授权风险"}]},
 "scenes":[{"id":"s01","purpose":"这一镜的叙事作用","narration":"本镜口播原文或空字符串","visual":"画面怎么变化、镜头怎么走","durationSeconds":6,"assets":["public/assets 下真实存在的相对路径"],"assetRefs":["n1"],"motion":[{"kind":"motion_recipe","id":"真实配方 ID"},{"kind":"remotion_graphic","note":"自绘内容"}]}],
 "skillSources":["实际读过并采用的 Skill 文件"],
 "capabilityUse":[{"capability":"storyboard","sources":["实际读过的文件"],"note":"用到了什么"}],
 "openQuestions":[]}
硬性要求：
- 镜头 id 稳定唯一，覆盖整片；durationSeconds 总和接近主口播时长（无口播按内容估时）；不写 frame 编号。
- scenes[].assets 只能写 asset-manifest.json 中真实存在且已分析的素材；缺口写进 assets.needs，禁止把待检索/待生成写成现有文件。
- status=existing 必须用 assetId 指向 asset-manifest.json 中的真实资产；asset-manifest.json 的每个文件都应在 assetNotes 说明用途，不用的说明原因。
- 需要真实网页截图、图片或视频而当前没有的，写 to_retrieve（说明允许的来源）或 unavailable（说明原因），不得伪造。
- 动效建议只能使用当前 Skill 真实存在的配方（见任务里的可用配方清单）或通用 Remotion 图形；没有动效写 none。
- 需要配音、TTS、外部生图生视频时写成 needs 的 to_generate 并准备任务包，不要代提交。
Skill 里要求“先确认风格/分镜再制作”的步骤，在这里对应成：把判断和依据写进创作方案，由工作台审核交给用户。`;

const storyboardRules=`只执行分镜阶段，依据工作目录内已批准的 approved-plan.json（creative-plan）输出完整分镜，并真实完成可播放的首镜实现；其余镜头可以在 design 中明确标记为待制作。
必须保留方案中每个镜头的 id 与叙事意图；确需删除、合并或新增镜头时在最终摘要说明原因，平台会把缺口作为审核警告交给你在返修时补齐。不要在运行中停下来等待对话确认。
只使用已批准方案中 existing 的素材；方案中 to_retrieve/unavailable 的素材不得冒充存在。缺素材时先用已有素材或动效表达同一内容并写进 design；整镜确实无法表达的才写 assetRequests:[{kind:'image'|'video',description:'具体缺什么'}]。
动效：落实方案给该镜的动效建议；复用配方时写 motionRefs:['真实配方 ID']，新写写 motionNote，不得凭名称伪称复用。
渲染有两套引擎，优先用共享引擎：写 storyboard.json（以及可选的 timeline.json sidecar），平台用长期维护的 Remotion 引擎渲染，不需要每个视频新建 Remotion 工程、复制动效代码或安装依赖。只有 Skill 的原生工作流必须产出自己的工程时才用原生工程。
共享引擎产物：工作目录根写 storyboard.json；需要精确画面时再写 timeline.json（{"version":1,"theme":{"id":"studio|paper|ink-press"},"scenes":[{"id":"s01","background":{"color":"#10141c"},"transitionIn":{"kind":"fade","frames":8},"layers":[...]}]}）。layer 支持 text/image/video/callout/chart/code/motion；motion 的 component 只能是 kinetic-title、lower-third、count-up、caption-stack、progress-bar、bar-chart、code-block、terminal-type、logo-lockup、callout-badge 之一，props 按组件名传。图片/视频路径写相对 public 的 assets/... 。
如果没有写 timeline.json，平台会按分镜素材生成结构占位，并在审核时标注「尚无真实画面设计」——这不是成片，请在摘要里说明。
原生工程（可选）：写 studio-artifacts.json 索引 {"storyboard":"原生输出目录/storyboard.json","remotion":{"root":"原生输出目录/remotion","entry":"src/index.tsx","componentModule":"src/video.tsx","componentExport":"Video","compositionId":"Video"},"preview":"原生输出目录/preview.mp4"}。所有路径必须指向工作目录内真实存在的文件；preview 和 componentModule 可以省略。entry 必须用 registerRoot 注册，compositionId 必须与 Composition 的 id 一致；componentModule 只有在导出可直接渲染的纯视频组件时才填写。
标准分镜 JSON：{"schemaVersion":1,"fps":30,"width":1920,"height":1080,"entry":"src/index.tsx","compositionId":"Video","scenes":[{"id":"s01","startFrame":0,"durationFrames":90,"narration":"口播","design":"画面与动效设计","assets":[],"motionRefs":[],"implementation":{"engine":"remotion","componentId":"Scene01"}}]}。镜头时间轴从 0 连续，时长与口播匹配，素材使用 public/assets 下的文件配合 staticFile。`;

const productionRules=`只执行制作阶段的当前镜头（task.sceneId），只修改实现这一镜所需的代码与素材引用，不重做其他镜头；工作目录里的 approved-storyboard.json 是整片的已批准结构，approved-plan.json（creative-plan.json 的已批准副本）是该镜的创作方案与素材需求。保留原分镜的 fps、画幅以及 scenes 里的 id/startFrame/durationFrames/narration/design/assets 字段不变；不要重新设计或改动已批准的结构。
沿用已批准工程结构与工作目录中已存在的源码，重新输出标准分镜 JSON 与 studio-artifacts.json 索引（格式同上一阶段），时间轴连续，时长匹配口播。不得安装依赖，素材使用 public/assets 下的文件配合 staticFile，不导出最终 MP4，不写工作目录之外的文件。`;

const closing=`禁止：安装或更新依赖（工作目录的 node_modules 已指向共享 runtime）、导出最终 MP4（预览可选）、写工作目录之外的文件、伪造素材或动画、用静态图冒充动画。
遇到素材缺失、工具不可用、某镜没法完全照方案做时，先靠自己的判断继续推进：换用项目里已有的相近素材、用动效组件或图形表达同一信息、调整画面结构，把取舍写进 design 和最终摘要。只有整镜的叙事无法表达时才写 assetRequests，并在摘要说明。不要为了一个文件停下来、也不要让整个任务失败。
如果 Skill 流程需要页面截图、图片/视频生成、TTS、素材下载等当前工作目录没有的工具或授权：不要安装、不要提交，继续完成不依赖它的部分，并在最终摘要列出。最终只回复完成摘要：完成项、未完成项、替代方案、缺失素材和已做的真实检查。`;

const defaultPhases:SkillPhase[]=[
 {id:'plan',title:'素材理解与创作规划',reads:['SKILL.md'],outputs:['creative-plan.json'],checkpoint:'platform:plan'},
 {id:'storyboard',title:'分镜与首镜',reads:['SKILL.md'],outputs:['storyboard.json','studio-artifacts.json'],checkpoint:'platform:storyboard'},
 {id:'production',title:'逐镜制作',reads:['SKILL.md'],outputs:['studio-artifacts.json'],checkpoint:'platform:production'},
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
    const roots=[root,path.join(root,'node_modules'),path.join(os.homedir(),'.codex/skills/video-talkcraft/runtime/node_modules')];
    const notes=Object.entries(this.spec.optional||{}).filter(([,module])=>!installed(module,roots)).map(([label,module])=>`缺少可选工具 ${label}（${module}）`);
    const manifest=await this.describe();
    return {id:this.id,stages:['plan','storyboard','production'],path:root,version:manifest.version,capabilities:Object.fromEntries(Object.entries(manifest.capabilities).map(([key,value]:any)=>[key,value.available])),...(notes.length?{notes}:{})};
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
    const rules=task.stage==='plan'?planRules:task.stage==='storyboard'?storyboardRules:task.autoProduce&&!task.sceneId?`一次完成整片所有镜头的动效制作。沿用 approved-storyboard.json、approved-plan.json 与现有工程；每镜优先使用 motion-registry.json 中已有组件并只设置 props。仅对确实缺失的通用动效批量实现候选组件。输出完整 storyboard.json 与 studio-artifacts.json，不改变镜头 id、时长和口播。不得安装依赖或导出最终 MP4。`:productionRules;
    let recipes='';
    if(this.spec.motionRecipes){
      try{const library=await this.motionLibrary();recipes=`可用配方（真实检测，motionRefs 只能引用这些 ID）：${JSON.stringify(library.map(recipe=>recipe.id))}\n`}catch{}
    }
    return `${this.spec.intro}\n${sharedRules(task,root)}${recipes}\n技能能力（本地检测）：${JSON.stringify(Object.fromEntries(Object.entries(manifest.capabilities).map(([key,value]:any)=>[key,{available:value.available,count:value.count}])))}\n${rules}\n${task.stage!=='plan'&&task.approvedPlan?'已批准方案：'+JSON.stringify(task.approvedPlan)+'\n':''}${task.approvedStoryboard?'已批准分镜：'+JSON.stringify(task.approvedStoryboard)+'\n':''}${task.feedback?.length?'返修意见：'+JSON.stringify(task.feedback)+'\n':''}${closing}`;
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
