import {access,readFile} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {createRequire} from 'node:module';
import {assert,validateArtifact,validatePlan} from '../../../../packages/shared/src/contracts.ts';
import type {MotionRecipe,SkillManifest} from '../../../../packages/shared/src/types.ts';
import {capability,composeManifest,detectCapability,exists,globFiles} from './detect.ts';
export const skillRoot=process.env.TALKCRAFT_PATH||path.join(os.homedir(),'.codex/skills/video-talkcraft');
export const runtimeRequire=createRequire(path.join(skillRoot,'runtime/package.json'));

const planRules=`只执行 plan 阶段，不写任何动画源码、不建 Remotion 工程、不导出视频。这一步产出 creative-plan.json：供用户审核的创作方案及素材清单，不是分镜实现。
先读取 public/assets 下整个素材文件夹（保留子目录），结合 asset-manifest.json 的客观信息（时长/画幅/字幕条数/关键帧图片）与 Skill 的真实分析工具与规则，分析音频内容、SRT、录屏、文稿和代码；目录扫描与 ffprobe 元信息不等于内容分析。自行识别主口播、背景音乐、音效和素材间关系，不要求用户逐文件指定用途。多个音频不能按文件顺序随意认定主口播。对无法识别的文件说明原因，不伪造分析结果；asset-manifest.json 中抽出的关键帧图片要实际打开查看。
然后规划整片：确定叙事结构、镜头顺序、每镜的口播、画面意图与时长，并从 SKILL.md / references / template 中给出视觉方向与动效建议。本轮必须先实际读取 SKILL.md 与本阶段用到的参考文件。
在工作目录根写 creative-plan.json（并在 plan.json 写同一内容）：
{"schemaVersion":2,
 "understanding":{"summary":"对素材内容的判断（说了什么、谁在讲、哪些是音乐/音效/画面）","narrationAsset":"主口播的精确相对路径（无口播则省略）","assetNotes":[{"path":"相对路径","note":"该素材是什么、计划怎么用"}]},
 "style":{"direction":"视觉方向与参考依据","references":["实际读取的参考文件名"],"notes":"取舍与风险"},
 "assets":{"existing":["asset-manifest.json 中的资产 id"],"needs":[{"id":"n1","kind":"image|video|webpage|audio|graphic|document","description":"具体要什么","purpose":"哪一镜、承担什么叙事作用","scenes":["s01"],"status":"existing|to_retrieve|to_generate|to_animate|unavailable","assetId":"已有素材的 id（仅 status=existing）","providerHints":["允许来源"],"licenseNote":"授权风险"}]},
 "scenes":[{"id":"s01","purpose":"这一镜在叙事里承担什么","narration":"本镜口播原文或空字符串","visual":"画面怎么变化、镜头怎么走","durationSeconds":6,"assets":["public/assets 下的相对路径"],"assetRefs":["n1"],"motion":[{"kind":"motion_recipe","skill":"video-talkcraft","id":"实际存在且已读过的卡片 ID"},{"kind":"remotion_graphic","note":"自绘内容"}]}],
 "skillSources":["实际读过并采用的 Skill 文件，如 references/cinematography.md、references/cards/xxx.md"],
 "capabilityUse":[{"capability":"motion_recipes","sources":["实际读过的相关文件"],"note":"为什么用它"}],
 "openQuestions":["需要用户在审核时决定的事项"]}
硬性要求：
- scenes 覆盖整支视频，id 稳定且唯一；durationSeconds 之和与主口播音频时长接近（无口播时按内容估时）；不要写 frame 编号，那是下一阶段的事。
- 每个场景的 assets 只能写 asset-manifest.json 中真实存在、已分析的素材路径；缺的东西写进 assets.needs，禁止把“待检索/待生成”写成现有文件。
- status=existing 的需求必须用 assetId 指向 asset-manifest.json 里真实的资产 id。asset-manifest.json 中每个文件都应在 understanding.assetNotes 里说明用途，不使用的说明原因。
- 动效建议必须在你实际检测到的 motion_recipes 能力范围内：motion_recipe 的 id 必须是你这一轮真实读过的 references/cards/<id>.md 中存在的卡；需要真实网页/图片的写 to_retrieve；图形动画写 remotion_graphic；无动效写 none。不得凭名称编造卡片 ID。
- 如果某镜需要的真实网页截图、图片或视频当前无法获得，写 unavailable 并说明原因，不要伪造。
Skill 里要求“先确认风格/分镜再制作”的步骤，在这里对应成：把判断和依据写进创作方案，由工作台审核交给用户。不要启动 Skill 自身工作台，不要初始化或改写 Skill 的 state 流程，不要安装依赖，不要写工作目录之外的文件。`;

const storyboardRules=`只执行 storyboard 阶段，依据工作目录内已批准的 approved-plan.json（creative-plan schemaVersion 2）输出完整分镜，并真实完成首镜的 Remotion 动画；其余镜头可以在 design 中明确标记为待制作。
必须保留方案中每个镜头的 id 与叙事意图；如果确需删除、合并或新增镜头，在最终摘要里说明原因，平台会把缺口作为审核警告。不要在运行中停下来等待对话确认。素材不足时先用已有素材或动效组件表达同一内容并写进 design；整镜确实无法表达的才写 assetRequests:[{kind:'image'|'video',description:'具体缺什么'}]。不要把缺失素材编造成已有文件。方案里 status=to_retrieve/unavailable 的素材不得冒充已存在。
动效：沿用已批准方案给该镜的动效建议；复用配方时在 scene 写 motionRefs:['卡片 ID']（与方案中 motion 的 id 一致），ID 必须真实存在，平台会核对；新写可写 motionNote，不得凭名称伪称复用。
首镜样板完成时优先按 Skill 的 Workbench ⑤-2 拆解契约保留 shots、scenes/index、Subtitles、sfx、timing、camera 与工程源文件；若当前项目结构不适配，在摘要中明确缺少的契约，不伪称 Workbench 已接通。可以使用 Skill 自身的 Remotion 工程结构，复用本目录已存在的工程与源码，禁止重新创建工作台。输出标准分镜 JSON（只做数据转换，不重新制作一份动画），并写 studio-artifacts.json 索引，格式 {storyboard:"原生输出目录/storyboard.json",remotion:{root:"原生输出目录/remotion",entry:"src/index.tsx",componentModule:"src/video.tsx",componentExport:"Video",compositionId:"Video"},preview:"原生输出目录/preview.mp4"}。所有路径都必须指向实际文件，preview 和 componentModule 可省略，已有 MP4 可直接索引；只有提供 componentModule 并命名导出纯视频组件才能接入实时 Player，index.tsx 仍注册同一个组件。也兼容根目录 artifact.json + src/index.tsx + src/video.tsx 形式。不要为了符合示例改造原生目录。使用 registerRoot 和 Composition 注册 Video。产物格式：{schemaVersion:1,fps:30,width:1920,height:1080,entry:'src/index.tsx',compositionId:'Video',scenes:[{id:'s01',startFrame:0,durationFrames:90,narration:'口播',design:'画面与动效设计',assets:[],motionRefs:['card-id'],implementation:{engine:'remotion',componentId:'Scene01'}}]}。时间轴连续，时长匹配口播。可使用 react、remotion 和共享 runtime 已有依赖；不得安装依赖。素材使用 public/assets 下的文件配合 staticFile。必须生成能真实播放的 Remotion 动画，不能用静态图冒充。不要导出最终 MP4，不要写工作目录之外的文件。`;

const productionRules=`只执行 production 阶段的当前镜头（task.sceneId），只修改实现这一镜所需的代码与素材引用，不重做其他镜头；工作目录里的 approved-storyboard.json 是整片的已批准结构。保留已批准分镜的 fps、画幅及 scenes 中 id/startFrame/durationFrames/narration/design/assets 字段不变；不要重新设计或改动已批准的结构。复用真实配方并记录来源，不伪造素材或音频。沿用已批准工程结构与本目录已存在的源码；若工程符合 Workbench 契约，保留其可编辑模块和 overrides.json，不覆盖用户在 Workbench 的参数修改。输出标准分镜 JSON 与 studio-artifacts.json 索引（格式同上一阶段），时间轴连续，时长匹配口播。不得安装依赖，素材使用 public/assets 下的文件配合 staticFile，不导出最终 MP4，不写工作目录之外的文件。`;

// Rules are loaded on demand per stage; the prompt only points at the index
// files instead of inlining the whole rule library into every task.
const stageIndex={plan:['SKILL.md','references/design-language.md','references/cinematography.md','references/taxonomy.md','references/broll-sources.md'],storyboard:['SKILL.md','references/shot-design.md','references/layout.md','references/shotbook-example.md','references/cards-index.json'],production:['SKILL.md','references/cinematography.md','references/cards-index.json']};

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
    {id:'shots',title:'逐镜制作',reads:['references/cards-index.json'],outputs:['studio-artifacts.json'],checkpoint:'platform:production'},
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
  return index.cards.map((card:any)=>({id:card.slug,name:card.title,category:card.category,description:card.oneliner,source:card.code,preview:true,inputs:(card.inputs||[]).map((input:any)=>input.type)}));
 }
 async motionPreview(id:string){if(!/^[a-z0-9-]+$/.test(id)||(await this.motionLibrary()).every(card=>card.id!==id))throw new Error('动效不存在');return {file:path.join(await this.locate(),'demos',id,'index.html'),mime:'text/html; charset=utf-8'}}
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
 async check(){const manifest=await this.manifest();const missing=Object.entries(manifest.capabilities).filter(([,value]:any)=>!value.available).map(([key])=>key);return {id:this.id,stages:['plan','storyboard','production'],path:await this.locate(),version:manifest.version,capabilities:Object.fromEntries(Object.entries(manifest.capabilities).map(([key,value]:any)=>[key,value.available])),...(missing.length?{notes:['缺少能力：'+missing.join('、')]}:{})}}
 stageIndex(stage:string){return (stageIndex as any)[stage]||stageIndex.plan}
 async prepareTask(task:any){
  const root=await this.locate();const manifest=await this.manifest();
  const rules=task.stage==='plan'?planRules:task.stage==='storyboard'?storyboardRules:task.autoProduce&&!task.sceneId?`本轮完成整片所有镜头的动效制作，复用工作目录已有工程和 motion-registry.json 的组件，匹配成功只填写 props。不要按镜头重新执行完整 Skill。保留 approved-storyboard.json 的时间轴与口播，输出完整可渲染产物。`:productionRules;
  return `读取 ${root}/SKILL.md，按当前阶段引用真实 references 和 template/cards 资源。你是创作执行器，外部程序管理审批；不要启动 Skill 自身工作台或改变流程状态。
动效先走本地特效注册表 motion-registry.json（工作目录根）：按分镜需要匹配已有组件，已有组件只填写 props，不为单个镜头生成新动画代码；没有合适组件时才新写候选组件（写在任务目录并登记 motion-candidates.json），平台不会渲染公共库以外的组件，摘要里说明新组件名、用途和所需测试。
\n当前任务：${JSON.stringify(task)}\n技能能力（本地检测）：${JSON.stringify(Object.fromEntries(Object.entries(manifest.capabilities).map(([key,value]:any)=>[key,{available:value.available,count:value.count??value.sources.length}])))}\n本阶段按需读取：${this.stageIndex(task.stage).join('、')}（不要一次读完整库）\n分镜与制作阶段优先查当前 Skill 的真实动效库与源码，再决定复用、组合或新写；复用时在 scene 写 motionRefs:['卡片 ID']，新写可写 motionNote，不得凭名称伪称复用。用户指定某镜动效时只调整该镜。\n若 task.targetSceneId 有值，本轮只修改该镜设计；其他镜头的内容、顺序、时长与素材保持原样，输出仍保留完整分镜。返修意见中的 sceneId 指定镜头，visualNotes 是口播没有提及但画面需要展示的内容，assets 是本次新加素材的相对路径；按镜头落实，并在本轮产物的 design 与素材引用中体现。不要把 visualNotes 冒充口播原文。\n${rules}\n${task.stage!=='plan'?'已批准方案：'+JSON.stringify(task.approvedPlan??null)+'\n':''}${task.approvedStoryboard?'已批准分镜：'+JSON.stringify(task.approvedStoryboard)+'\n':''}${task.feedback?.length?'返修意见：'+JSON.stringify(task.feedback)+'\n':''}最终只回复完成摘要：完成项、未完成项、缺失素材和已做的真实检查。`;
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
