import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {NativeSkillAdapter,type NativeSkillSpec,home} from './native.ts';

const required=['SKILL.md','lib/motion.js','lib/ui_kit.js','looks/looks.json','templates/comp.html','scripts/render.py','scripts/probe.py','scripts/stills.py','scripts/verify_promo.py','scripts/analyze_ref.py','scripts/music_map.py','scripts/sfx_palette.py','references/rhythm.md','references/reference-deconstruction.md','references/motion-library.md','references/composition.md'];

const execFileAsync=promisify(execFile);
const hasCommand=async(command:string,args:string[])=>{try{await execFileAsync(command,args,{timeout:8000});return true}catch{return false}};

// onetake ships a single HTML composition (window.__seek(t)) rendered by its
// own Python + Playwright pipeline with a real shutter motion blur. The
// platform keeps its native method: no Remotion project, no keyframes stage,
// no per-scene re-render. The public package is PolyForm Noncommercial.
export const onetakeSpec:NativeSkillSpec={
  id:'onetake',
  env:'ONETAKE_PATH',
  candidates:[home('.claude/skills/onetake'),home('.agents/skills/onetake')],
  required,
  capabilities:{
    workflow:[['SKILL.md'],['references/rhythm.md']],
    visual_design:[['looks/looks.json'],['references/composition.md']],
    storyboard:[['references/rhythm.md'],['references/reference-deconstruction.md']],
    motion_recipes:[['lib/motion.js'],['references/motion-library.md']],
    sound_design:[['scripts/sfx_palette.py'],['scripts/music_map.py']],
    asset_guidance:[['scripts/record_footage.py'],['scripts/step_record.py','references/product-demo.md']],
  },
  resources:['references/rhythm.md','references/reference-deconstruction.md','references/motion-library.md','references/composition.md','references/3d.md','references/sound.md','references/ui-reel.md','references/product-demo.md','looks/looks.json','templates/comp.html','lib/motion.js','lib/ui_kit.js','scripts/render.py','scripts/probe.py','scripts/stills.py','scripts/legible.py','scripts/frame_diff.py','scripts/verify_promo.py','scripts/analyze_ref.py','scripts/record_footage.py','scripts/step_record.py','scripts/look.py','scripts/music_map.py','scripts/sfx_palette.py','scripts/vo_tools.py'],
  phases:[
    {id:'plan',title:'概念与节拍表',description:'拆解参考、三概念、节拍表与 look 选择，产出平台方案',reads:['SKILL.md','references/rhythm.md'],outputs:['creative-plan.json'],platform:'plan',kind:'approval'},
    {id:'compose',title:'合成与草稿',description:'写 comp.html 与依赖、自检并发起整片草稿预览',reads:['SKILL.md','references/motion-library.md'],outputs:['comp.html','storyboard.json','studio-artifacts.json'],platform:'production',kind:'approval'},
    {id:'delivery',title:'成片审核与高清导出',description:'成片审核、返修与 4K60 导出',reads:['SKILL.md'],outputs:['output/final.mp4'],checkpoint:'platform:delivery',platform:'export',kind:'approval'},
  ],
  checkpoints:[
    {id:'plan',title:'创作方案与节拍表确认',stage:'plan',description:'onetake 的概念、节拍表与视觉方向确认'},
    {id:'delivery',title:'成片交付确认',stage:'production',description:'onetake 成片审核与 4K60 高清导出确认'},
  ],
  detail:'一镜到底的 HTML 合成（window.__seek）+ Python/Playwright 逐帧渲染与真实运动模糊；PolyForm Noncommercial 1.0.0（仅限非商业用途）。',
  intro:`这是 onetake（一镜到底动效短片）：10–30 秒产品/功能动效短片，一个 HTML 合成文件 + lib/motion.js 动作库 + Python/Playwright 渲染与真实运动模糊。每个画面从上一个画面里长出来，一个镜头从不剪断。`,
};

const platformBoundary=`平台只负责流程、审批、版本与产物适配；创作方法与检查方式以 onetake 自身的 SKILL.md、references、scripts、templates 为准。禁止修改平台控制代码、数据库和审批记录；只写当前任务目录；不修改 Skill 目录；不代用户提交审批；不自启外部任务。需要用户决定时使用统一交互协议提问并等待回答（question/choice/clarification/approval/revision_request），问题和选项基于当前项目真实内容；平台已有的方案与成片审批按钮由工作台负责，不要重复请求。`;

const shared=`读取 ${'${root}'}/SKILL.md 以及按需 references/、scripts/、templates/comp.html；以实际返回的正文为准，长文被截断时补读，需要时按 Skill 流程决定阅读顺序与范围。
角色是创作执行器；外部程序负责审批、版本控制和导出。
工作目录：skills_producer/context/asset-manifest.json 是平台对素材的客观分析（时长、画幅、字幕条数、关键帧图片路径）；AI 推断必须标为推断并给出运行记录中真实打开文件的证据；public/assets 下保留用户素材原目录。素材实际在 public/assets/<上传目录>/...，合成中的相对路径按 workdir 解析。
公开版说明：SKILL.md 引用的 scripts/score.py、scripts/dump_events.py、scripts/music_id.py 与 references/carry.md、camera.md、real-takes.md 在公开仓库中不存在（Pro 版）。这些能力缺失时按公开版已有工具（scripts/sfx_palette.py、scripts/music_map.py 等）完成，并在摘要中如实说明哪些步骤降级，不要伪造。
工具依赖：python3（playwright、numpy、Pillow；分析/验收另需 scipy、opencv-python）、ffmpeg、node。缺失的库或脚本不得安装，如实记录并降级。
当前任务：`;

const planRules=`本阶段由 onetake 主导（规划阶段）：
- 按 SKILL.md §1–§3 与 look 选择：若用户上传了参考片（brief 提到的参考视频），先运行 scripts/analyze_ref.py 拆数字（能量图、切点、静止占比、t0/smear），参考片只用于分析，不默认进入成片画面；自己构思三个不同的核心概念并择优推进（用户是非专业用户，不要在常规情况下让用户做专业选择；除非 brief 中存在必须由用户拍板的歧义，才用统一交互协议提问）；写节拍表（节奏变化≥4 倍、每个交接处写明谁活下来）；按内容选 look（scripts/look.py list 或 from-shot）。不写 comp.html，不渲染。
- 把所选核心概念、look、节拍表要点写进 creative-plan.json 的 style.direction/style.notes 与 scenes[].design，使方案审核页能直接看到；可另加 onetake{concepts,chosenConcept,look,beatSheet,referenceAnalysis} 字段。
- 平台审核适配产物：在工作目录根写 creative-plan.json（schemaVersion 2）：understanding{summary,narrationAsset?}、style{direction,notes,tokens?}、script（有真实口播/字幕/文稿时按 validateScript 字段整理，演示素材不编造）、assets{existing:[真实 asset id], needs:[{id,kind,description,purpose,scenes,status,assetId?,providerHints?,licenseNote?}]}、scenes[]（对应节拍表的段：id/purpose/narration/visual/durationSeconds/assets/assetRefs/motion）、skillSources[]（只列真实读取的 Skill 文件）。可附加 onetake 字段：onetake{concepts:[…], chosenConcept, look, beatSheet, referenceAnalysis}。
- scenes 的 id 稳定唯一；durationSeconds 总和接近目标时长；assets 只引用 asset-manifest.json 中真实存在或 public/assets 下真实存在的路径；不编造素材或动效卡（motion 用 {kind:'none'}）。
- 中间产物只写当前任务目录。方案经用户批准后直接进入整片制作（onetake 没有关键帧/首镜阶段）。`;

const productionRules=`本阶段由 onetake 主导（整片制作 / 返修）：
- 按 SKILL.md §4–§5 在 skills_producer/comp/ 下写 HTML 合成文件 comp.html（根目录只放平台审核契约与 public/assets），契约：window.__meta={dur,fps,w,h}（w/h 与 storyboard 的 width/height 一致，1920×1080 对应最终 4K；可含 read 阅读窗口与 inFrame）、window.__ready（字体/布局就绪）、window.__seek(t)（纯函数，任意 t 得到同一帧，图片解码后才 resolve）；动作全部来自 lib/motion.js 的纯时间函数（复制到 skills_producer/comp/ 并在 comp.html 中以相对路径引用），字体与配色用 scripts/look.py apply 生成的 look.js（放在同目录或内联），素材引用 public/assets 下的真实文件（相对路径如 ../../public/assets/...，禁止写任务目录外）。若用 record_footage.py / step_record.py 采集页面片段，产物写入 skills_producer/comp/ 或 public/assets。
- 按 SKILL.md 自检（工具可用时）：python3 scripts/stills.py skills_producer/comp/comp.html --times ...；python3 scripts/probe.py skills_producer/comp/comp.html（carry 连续性与运动曲线）；python3 scripts/verify_promo.py；python3 scripts/legible.py skills_producer/comp/comp.html。缺失依赖时如实说明未执行哪项。
- 声音：按公开版 scripts/music_map.py（分析曲目）与 scripts/sfx_palette.py（Score 类摆放录制/合成素材）制作混音 WAV，写入 skills_producer/comp/mix.wav（无声音设计则省略）。不要在摘要谎称完成 Pro 的音效评分。
- 平台适配产物（必须写）：
  1) storyboard.json：{"schemaVersion":1,"fps":30,"width":1920,"height":1080,"scenes":[{id,startFrame,durationFrames,narration,design,assets}]}，按节拍表/合成时间轴连续分拍，id 稳定唯一，时长总帧数=round(dur*fps)。
  2) studio-artifacts.json：{"engine":"comp","storyboard":"storyboard.json","comp":"skills_producer/comp/comp.html","audio":"skills_producer/comp/mix.wav"}（无音频省略 audio）。
  3) comp.html 及它依赖的 look.js、motion.js、ui_kit.js、字体、图片、mix.wav 等全部放在 skills_producer/comp/ 内。
- 不要运行 scripts/render.py --final，也不要导出最终 MP4：平台在阶段结束后调用 Skill 自带 scripts/render.py 渲染 1080p30 草稿预览并交用户审核；成片审核通过后平台用 --final 渲染 4K60 高清成片。可按需运行 scripts/render.py 的 1080p30 草稿做自查，但最终交付由平台渲染。
- 返修：按 task.feedback 中的用户修改意见只改所需部分（skills_producer/comp/ 下的 comp.html/素材/音轨与根目录 storyboard.json），保持一镜到底与已批准的画幅、时长（除非意见明确要求改时长），重跑可用自检，如实说明改了什么。
- 中间产物只写当前任务目录，不创建 node_modules。`;

const conversationRules=`本阶段是平台创作对话协作：结合 onetake 的 SKILL.md 与工作目录中的 creative-script.json、skills_producer/context/asset-manifest.json、creative-plan.json（若存在）回应用户。能落实的修改必须直接写入 creative-script.json（保留已有录音的真实口播原文与起止时间，只优化画面提示词/关键词/补充说明/素材片段/创作意图；素材只引用真实存在的相对路径；需要用户拍板时用统一交互协议）。不要启动渲染或修改平台审批记录。`;

const stageOf=(task:any)=>task.stage==='conversation'?'conversation':task.stage==='plan'?'plan':task.stage==='production'||task.stage==='export'?'production':'production';

export class OnetakeAdapter extends NativeSkillAdapter{
  constructor(options:any={}){super(onetakeSpec,options)}
  async compRenderer(){
    const root=await this.locate();
    return {python:'python3',script:path.join(root,'scripts/render.py')};
  }
  async check(){
    const result:any=await super.check();
    const notes:string[]=[...(result.notes||[])];
    if(!await hasCommand('python3',['--version']))notes.push('缺少 python3：comp 渲染与自检脚本不可用');
    if(!await hasCommand('ffmpeg',['-version']))notes.push('缺少 ffmpeg：comp 渲染与音视频检查不可用');
    if(!await hasCommand('python3',['-c','import playwright, numpy, PIL']))notes.push('Python 缺少 playwright/numpy/Pillow：comp 渲染不可用');
    if(!await hasCommand('python3',['-c','import scipy']))notes.push('Python 缺少 scipy：部分分析与验收脚本不可用（SKILL.md 要求如实说明）');
    if(!await hasCommand('python3',['-c','import cv2']))notes.push('Python 缺少 opencv-python：参考片分析脚本不可用');
    notes.push('许可证提示：onetake 为 PolyForm Noncommercial 1.0.0，仅限非商业用途');
    result.notes=notes;
    return result;
  }
  async prepareTask(task:any){
    const root=await this.locate();
    const manifest=await this.describe();
    const stage=stageOf(task);
    const rules=stage==='conversation'?conversationRules:stage==='plan'?planRules:productionRules;
    const compactTask={...task,analysis:undefined,assetManifest:undefined,approvedPlan:task.approvedPlan?{scenes:task.approvedPlan.scenes?.map((s:any)=>({id:s.id,purpose:s.purpose,narration:s.narration,visual:s.visual,durationSeconds:s.durationSeconds})),style:task.approvedPlan.style,understanding:task.approvedPlan.understanding}:undefined,approvedStoryboard:undefined,skillManifest:undefined,conversation:undefined};
    const capabilitySummary=JSON.stringify(Object.fromEntries(Object.entries(manifest.capabilities).map(([key,value]:any)=>[key,{available:value.available,count:value.count}])));
    const repairNote=stage==='production'&&Array.isArray(task.feedback)&&task.feedback.length?`\n这是返修任务：上一轮用户/审片意见如下，按修改意见修改任务目录内已有 comp.html 与相关文件，保持一镜到底与已批准画幅时长（除非意见明确要求改时长）：\n${JSON.stringify(task.feedback)}\n`: '';
    return `${this.spec.intro}
${platformBoundary}
Skill 目录（只读）：${root}
${shared}${JSON.stringify(compactTask)}
技能能力（本地检测）：${capabilitySummary}
${rules}${repairNote}
请按需读取工作目录中的 creative-plan.json、skills_producer/context/asset-manifest.json、creative-script.json。`;
  }
}
