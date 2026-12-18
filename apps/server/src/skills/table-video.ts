import {access,readFile} from 'node:fs/promises';
import path from 'node:path';
import {NativeSkillAdapter,type NativeSkillSpec,home} from './native.ts';
import type {MotionRecipe,SkillCheckpoint,SkillPhase} from '../../../../packages/shared/src/types.ts';

const tablePhases:SkillPhase[]=[
 {id:'prepare-intake',title:'输入核对与素材盘点',description:'按 table-video 规则核对文稿、配音与素材',platform:'plan',kind:'auto',reads:['references/intake.md'],outputs:['creative-plan.json']},
 {id:'prepare-plan',title:'路线、分段与文字镜头剧本',description:'产出分段、路线与文字镜头剧本',platform:'plan',kind:'approval',reads:['references/planning.md','assets/templates/镜头剧本.template.md'],outputs:['creative-plan.json'],checkpoint:'platform:plan'},
 {id:'prepare-design',title:'DESIGN 与静态设计图',description:'按 Skill 规则产出 DESIGN 与代表静态图',platform:'storyboard',kind:'approval',reads:['references/style-and-motion.md','assets/templates/DESIGN.template.md'],outputs:['skills_producer/DESIGN.md'],checkpoint:'platform:storyboard'},
 {id:'execute-pilot',title:'首镜样片（带原声）',description:'先做带原声的首镜样片供确认',platform:'storyboard',kind:'approval',reads:['references/production.md','assets/motion/production-core/README.md'],outputs:['storyboard.json','studio-artifacts.json'],checkpoint:'platform:storyboard'},
 {id:'execute-animate',title:'正式动画与总装',description:'补齐整片镜头动画与总装',platform:'production',kind:'auto',reads:['references/production.md','references/complete-motion.md'],outputs:['studio-artifacts.json'],checkpoint:'platform:production'},
 {id:'execute-review',title:'正式动画与总装',description:'按 Skill 规则补齐整片动画与总装，完成后进入审片、返修与交付',platform:'production',kind:'approval',reads:['references/review-and-repair.md'],outputs:['studio-artifacts.json'],checkpoint:'platform:production'},
 {id:'delivery-export',title:'审片、返修与交付',description:'成片交付审核、返修与高清导出（平台纯渲染，不调用 AI）',platform:'export',kind:'approval',reads:['references/review-and-repair.md'],outputs:['output/final.mp4'],checkpoint:'platform:delivery'},
];
const tableCheckpoints:SkillCheckpoint[]=[
 {id:'text-script',title:'文字镜头剧本确认',stage:'plan',description:'table-video 的分段与文字剧本审查；平台的大纲/方案审核承担该检查点，不额外暴露 Skill 内部 S 编号'},
 {id:'design-still',title:'DESIGN 与代表静态确认',stage:'storyboard',description:'table-video 要求先确认 DESIGN 再做动画；平台在分镜/首镜审核中记录'},
 {id:'pilot-sample',title:'带原声样片确认',stage:'storyboard',description:'复杂镜头先做带原声短样段；平台首镜样片审核对应此检查点'},
 {id:'delivery',title:'成片交付确认',stage:'production',description:'table-video 的审片与交付检查点；平台负责最终审批'},
];

// table-video ships a motion process index and a "motion defaults" kit, not a
// card library. Recipes are indexed by their real process IDs.
async function tableMotionRecipes(root:string):Promise<MotionRecipe[]>{
 const index=JSON.parse(await readFile(path.join(root,'assets/motion/process-index.json'),'utf8'));
 return (index.processes||[]).map((process:any)=>({
  id:process.id,
  name:process.id,
  category:'运动过程',
  description:(process.relations||[]).slice(0,6).join(' / '),
  source:(process.implementation||[])[0]?.path||'assets/motion/process-index.json',
  preview:false,
  inputs:[process.causalChain].filter(Boolean),
 }));
}

// table-video produces narrated explainer videos / procedural motion graphics.
// The newer package splits its entry into table-video-prepare / -execute; the
// platform stage picks the matching sibling while the controller owns approvals.
export const tableVideoSpec:NativeSkillSpec={
  id:'table-video',
  env:'TABLE_VIDEO_PATH',
  candidates:[home('.agents/skills/table-video'),home('.claude/skills/table-video')],
  required:['SKILL.md','references/planning.md','references/style-and-motion.md','references/production.md','references/review-and-repair.md','assets/motion/production-core/scene.cjs','assets/motion/production-core/entry.jsx'],
  optional:{'图形输出':'sharp'},
  capabilities:{
    workflow:[['SKILL.md'],['references/state-contract.md','references/sop/02_制作SOP.md']],
    visual_design:[['references/style-and-motion.md'],['assets/templates/DESIGN.template.md']],
    storyboard:[['references/planning.md'],['assets/templates/镜头剧本.template.md']],
    asset_guidance:[['references/intake.md'],['assets/templates/素材来源.template.md','references/sop/08_来源与许可.md']],
    // Motion defaults are real code; the recipe index lists the shipped processes.
    motion_recipes:[['assets/motion/process-index.json'],['assets/motion/production-core/motion-kit.cjs']],
    sound_design:[['references/sop/06_音效与配乐_可选.md','assets/templates/动作与声音标记.template.md']],
  },
  resources:['references/intake.md','references/planning.md','references/style-and-motion.md','references/production.md','references/complete-motion.md','references/review-and-repair.md','references/motion-check-method.md','references/library.md','references/project-rules.md','references/self-diagnosis.md','assets/motion/process-index.json','assets/templates/DESIGN.template.md','assets/templates/镜头剧本.template.md','assets/templates/素材来源.template.md','assets/motion/production-core/README.md'],
  phases:tablePhases,
  checkpoints:tableCheckpoints,
  motionRecipes:tableMotionRecipes,
  detail:'以流程规范（S01—S10）、DESIGN 视觉体系与文字镜头剧本为主；动画由 Agent 在 Remotion 中自行实现，不使用 Talkcraft 工作台。',
  intro:`这是 table-video（讲解视频与程序化动态图形 MG）：沿用用户的文稿和实际配音，先写文字镜头剧本、设计图与可动部件，再做动画。
总入口可能要求转入兄弟目录 table-video-prepare / table-video-execute：规划与分镜阶段读 prepare，制作阶段读 execute，其余共享规则以总入口 SKILL.md 为准。
平台接管流程与审批（适配层路径映射，优先于 Skill 独立版目录约定）：不要调用 init-project/workflow apply 等写 Skill state 的命令，不要创建 00_本期控制/、01_稿件/、02_配音/、03_视觉设计/、04_素材/、05_制作工程/、06_审片与QA/、07_交付/ 目录，也不要写 state.json、HANDOFF.md、制作分段方案.md、正文镜头剧本.md 等独立版控制文件；对应的平台产物分别写到根目录 creative-plan.json、creative-script.json、skills_producer/DESIGN.md、storyboard.json、studio-artifacts.json、design-keyframes/、out/qa/、output/。审批记录、版本与状态以平台数据库/文件为准，不要改写平台审批记录、数据库或控制代码，也不要接替用户提交审批。Skill 规则要求“交用户审阅”、等待确认或登记用户确认的节点，如确需用户拍板且无法按 Skill 默认规则/现有素材推导，请使用平台统一交互协议向用户提问并等待回答；问题和选项结合当前项目真实文稿与素材。平台自己的方案/分镜/成片审批由工作台审核按钮完成。
新 MG 一律从 assets/motion/production-core 接入内容和部件，运动从 motion-kit.cjs 的默认件取，镜头用 cameraTiming 曲线，不要另写缓动或退回逐段线性插值。assets/motion/process-index.json 列出的是随包分发的过程示例，只按本地因果关系统一参考，不要把整期主题套进示例。交审前按 Skill 规则做实际检查（含 scripts/stillness.mjs，如果 Node 与 ffmpeg 可用），检查结果只写实际跑过的项目。
外部真实素材检索/下载优先使用工作目录提供的 skills_producer/context/asset-finder.mjs（见任务里的素材检索工具说明），下载文件放在项目上传目录下并写入 skills_producer/context/found-assets.json；图片/视频生成、TTS 等当前没有的工具或授权由用户手动提交：只准备完整提示词或任务包，不要代提交、不要安装依赖。`,
};

export class TableVideoAdapter extends NativeSkillAdapter{
  constructor(options:any={}){super(tableVideoSpec,options)}
  async siblings(){
    const root=await this.locate(),dirs:string[]=[];
    for(const name of ['table-video-prepare','table-video-execute']){
      const dir=path.join(path.dirname(root),name);
      try{await access(path.join(dir,'SKILL.md'));dirs.push(dir)}catch{}
    }
    return dirs;
  }
  async readDirs(){
    const root=await this.locate();
    // The two-phase entry lives next to the package; grant read access only.
    return [root,...await this.siblings()];
  }
  async check(){
    const result:any=await super.check();
    const siblings=await this.siblings();
    return {...result,siblings,...(siblings.length<2?{notes:[...(result.notes||[]),'缺少两阶段入口 table-video-prepare / table-video-execute 之一']}:{})};
  }
}
