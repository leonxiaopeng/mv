import {access} from 'node:fs/promises';
import path from 'node:path';
import {NativeSkillAdapter,type NativeSkillSpec,home} from './native.ts';

// table-video produces narrated explainer videos / procedural motion graphics.
// The newer package splits its entry into table-video-prepare / -execute; the
// platform stage picks the matching sibling while the controller owns approvals.
export const tableVideoSpec:NativeSkillSpec={
  id:'table-video',
  env:'TABLE_VIDEO_PATH',
  candidates:[home('.agents/skills/table-video'),home('.claude/skills/table-video')],
  required:['SKILL.md','references/planning.md','references/style-and-motion.md','references/production.md','references/review-and-repair.md','assets/motion/production-core/scene.cjs','assets/motion/production-core/entry.jsx'],
  optional:{'图形输出':'sharp'},
  intro:`这是 table-video（讲解视频与程序化动态图形 MG）：沿用用户的文稿和实际配音，先写文字镜头剧本、设计图与可动部件，再做动画。
总入口可能要求转入兄弟目录 table-video-prepare / table-video-execute：storyboard 阶段读 prepare，production 阶段读 execute，其余共享规则以总入口 SKILL.md 为准。
但不要运行 Skill 的 workflow/init-project/state 工具，不要创建或改写 00_本期控制/state.json 与 QA 表——平台自己管理分镜审批、版本与状态。Skill 里要求“交用户审阅”、等待确认、登记用户确认的节点，改成写进标准分镜和摘要，由工作台的分镜审核交给用户。
新 MG 一律从 assets/motion/production-core 接入内容和部件，运动从 motion-kit.cjs 的默认件取，镜头用 cameraTiming 曲线，不要另写缓动或退回逐段线性插值。交审前按 Skill 规则做实际检查（含 scripts/stillness.mjs，如果 Node 与 ffmpeg 可用），检查结果只写实际跑过的项目。
图片/视频生成、TTS、外部素材下载由用户手动提交：只准备完整提示词或任务包，不要代提交、不要安装依赖。`,
};

export class TableVideoAdapter extends NativeSkillAdapter{
  constructor(options:any={}){super(tableVideoSpec,options)}
  async readDirs(){
    const root=await this.locate();
    const dirs=[root];
    // The two-phase entry lives next to the package; grant read access only.
    for(const name of ['table-video-prepare','table-video-execute']){
      const dir=path.join(path.dirname(root),name);
      try{await access(path.join(dir,'SKILL.md'));dirs.push(dir)}catch{}
    }
    return dirs;
  }
}
