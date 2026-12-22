// Production presets. A preset is a platform-level contract: which Skill does
// the work, which capabilities must really exist, and what the user is asking
// for. The workflow never hardcodes a Skill name outside this file.
import type {PresetId,Stage} from '../../../../packages/shared/src/types.ts';
export interface PresetDefinition {
  id:PresetId;
  title:string;
  skillId:string|null;
  experimental:boolean;
  description:string;
  requires:string[];
  optional?:string[];
  motionSkillId?:string;
  nativeEditor:'preferred'|'generic';
  flow?:Stage[];
  requiresReference?:boolean;
  referenceMode?:boolean;
  // External whole-film style library offered on the create page. Declared by
  // Table-VideoSOP presets and the built-in material-creation preset; Talkcraft
  // and Shotcraft keep their own style systems and leave it null.
  styleLibrary?:string|null;
  // 平台内置流程：不依赖外部 Skill 目录/SKILL.md，平台自带任务提示与阶段处理。
  builtin?:boolean;
  // 创建时推荐渲染目标，可被显式统一配置覆盖。
  renderTarget?:'nmt';
  guidance:string[];
}

export const presets:Record<string,PresetDefinition>={
  'talkcraft-complete':{
    id:'talkcraft-complete',
    title:'Talkcraft 完整制作',
    skillId:'video-talkcraft',
    experimental:false,
    description:'使用 Talkcraft 原生制作规范、动效配方与 Workbench 完成整支口播视频。',
    requires:['workflow','storyboard','motion_recipes','visual_design'],
    optional:['sound_design','native_editor','asset_guidance'],
    nativeEditor:'preferred',
    flow:['plan','storyboard','production'],
    styleLibrary:null,
    guidance:['使用 Talkcraft 原生制作规范与 SHOTBOOK 分镜','可复用现成动效配方卡','可使用 Talkcraft Workbench 做后期调整'],
  },
  'shotcraft-complete':{
    id:'shotcraft-complete',
    title:'Shotcraft 电影感产品视频',
    skillId:'video-shotcraft',
    experimental:false,
    description:'使用 Shotcraft 的镜头配方卡、真实页面截图流程、声音设计与 Ink Press 模板制作电影感产品视频；成片后可在 Shotcraft 动效工作台手动微调。',
    requires:['workflow','visual_design','storyboard','asset_guidance','motion_recipes'],
    optional:['sound_design','sound_sourcing','native_editor'],
    nativeEditor:'preferred',
    flow:['plan','production'],
    styleLibrary:null,
    guidance:['使用 Shotcraft 的镜头卡与 Ink Press 模板','真实页面截图与素材的缺口如实说明','支持模板、自主自由创作和原生共同创作模式；共同创作按真实用户决策暂停','声音设计可使用 Skill 自带的 Freesound 选材工具（sfx-source.py）与 BGM 卡拍方法','成片审核后可在 Shotcraft 动效工作台手动微调并回传平台重新渲染'],
  },
  'table-sop-complete':{
    id:'table-sop-complete',
    title:'Table-VideoSOP 完整制作',
    skillId:'table-video',
    experimental:false,
    description:'按 Table-VideoSOP 的流程、DESIGN 与分镜规则制作；动画由 Agent 直接用 Remotion 实现。',
    requires:['workflow','visual_design','storyboard','asset_guidance'],
    optional:['motion_recipes','sound_design'],
    nativeEditor:'generic',
    flow:['plan','storyboard','production'],
    styleLibrary:'lemo-opuscar',
    guidance:['使用 Table-VideoSOP 的流程、DESIGN.md 与文字镜头剧本规则','动画由 Agent 自行实现','使用通用预览与审核，不依赖 Talkcraft'],
  },
  'table-sop-talkcraft-motion':{
    id:'table-sop-talkcraft-motion',
    title:'Table-VideoSOP 流程 + Talkcraft 动效资源（实验）',
    skillId:'table-video',
    experimental:true,
    description:'用 Table-VideoSOP 的流程与 DESIGN 规则规划，同时参考 Talkcraft 的动效配方卡实现动效。需要真实兼容性检查。',
    requires:['workflow','visual_design','storyboard'],
    optional:['asset_guidance','sound_design'],
    motionSkillId:'video-talkcraft',
    nativeEditor:'generic',
    flow:['plan','storyboard','production'],
    styleLibrary:'lemo-opuscar',
    guidance:['规划与 DESIGN 由 Table-VideoSOP 负责','动效可参考 Talkcraft 配方卡，需先通过兼容性检查','动画由 Agent 用 Remotion 实现，不启动 Workbench'],
  },
  'chaipian-remake':{
    id:'chaipian-remake',
    title:'素材创作',
    skillId:null,
    experimental:false,
    description:'上传已有素材（口播、字幕、图片、视频、文稿）和文字需求，由 AI 直接创作可播放作品；不要求拆片、Skill 或任何固定中间文件；可边做边预览，修改只处理受影响部分，确认成片后高清导出。',
    requires:['workflow','visual_design','storyboard','asset_guidance'],
    optional:['sound_design'],
    nativeEditor:'generic',
    flow:['plan','production'],
    builtin:true,
    renderTarget:'nmt',
    styleLibrary:'lemo-opuscar',
    requiresReference:false,
    referenceMode:true,
    guidance:[
      '直接使用你的素材（口播、字幕、图片、视频、文稿）与文字需求创作；Skill、参考、风格均可选',
      '平台产物契约只约定最小入口与可播放结果，不规定创作步骤或中间文件，AI 按实际需要决定方法与顺序',
      '方案经用户确认后正式制作，成片经用户确认后高清导出',
    ],
  },
  'onetake-complete':{
    id:'onetake-complete',
    title:'onetake 一镜到底动效短片',
    skillId:'onetake',
    experimental:false,
    description:'用 onetake 的方法制作 10–30 秒产品/功能动效短片：一镜到底的连续镜头，草稿预览确认后再高清导出 4K60。',
    requires:['workflow','visual_design','storyboard','motion_recipes'],
    optional:['sound_design','asset_guidance'],
    nativeEditor:'generic',
    flow:['plan','production'],
    styleLibrary:null,
    guidance:['按 onetake 的 SKILL.md 与 references 的方法制作','平台用自己的渲染器调用 Skill 自带 render.py 出预览与高清成片','该 Skill 许可证为 PolyForm Noncommercial：仅限非商业用途'],
  },
};

export function assertPreset(id:string){const preset=presets[id];if(!preset)throw new Error(`未知制作预设：${id}`);return preset}
