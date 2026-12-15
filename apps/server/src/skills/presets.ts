// Production presets. A preset is a platform-level contract: which Skill does
// the work, which capabilities must really exist, and what the user is asking
// for. The workflow never hardcodes a Skill name outside this file.
import type {PresetId} from '../../../../packages/shared/src/types.ts';
export interface PresetDefinition {
  id:PresetId;
  title:string;
  skillId:string;
  experimental:boolean;
  description:string;
  requires:string[];
  optional?:string[];
  motionSkillId?:string;
  nativeEditor:'preferred'|'generic';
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
    guidance:['优先使用 Talkcraft 原生制作规范与 SHOTBOOK 分镜','允许复用现成动效配方卡','优先复用 Talkcraft Workbench 做后期调整'],
  },
  'shotcraft-complete':{
    id:'shotcraft-complete',
    title:'Shotcraft 电影感产品视频',
    skillId:'video-shotcraft',
    experimental:false,
    description:'使用 Shotcraft 的镜头配方卡、页面截图流程与 Ink Press 模板制作电影感产品视频。',
    requires:['workflow','visual_design','storyboard','asset_guidance','motion_recipes'],
    optional:['sound_design'],
    nativeEditor:'generic',
    guidance:['优先读取 Shotcraft 的镜头卡与 Ink Press 模板','真实页面截图缺失时明确说明，不用模板演示图冒充素材','默认自主推进，不选逐阶段询问的共同创作模式；关键选择需要用户拍板时用统一交互协议确认'],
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
    guidance:['使用 SOP、DESIGN.md 与文字镜头剧本规则','由 Agent 自行生成 Remotion 动画','不强制依赖 Talkcraft，使用通用预览与审核'],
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
    guidance:['规划与 DESIGN 由 Table-VideoSOP 负责','动效可参考 Talkcraft 配方卡，但必须先通过兼容性检查','仍由 Agent 用 Remotion 实现，不启动 Workbench'],
  },
};

export function assertPreset(id:string){const preset=presets[id];if(!preset)throw new Error(`未知制作预设：${id}`);return preset}
export function presetForSkill(skillId:string,experimental=false){return Object.values(presets).find(preset=>preset.skillId===skillId&&preset.experimental===experimental)}
