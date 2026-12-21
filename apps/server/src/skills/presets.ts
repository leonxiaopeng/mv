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
  // 创建项目时固定渲染目标（目前用于素材创作的 NMT HTML 路线）。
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
    styleLibrary:null,
    guidance:['优先使用 Talkcraft 原生制作规范与 SHOTBOOK 分镜','允许复用现成动效配方卡','优先复用 Talkcraft Workbench 做后期调整'],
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
    styleLibrary:null,
    guidance:['优先读取 Shotcraft 的镜头卡与 Ink Press 模板','真实页面截图缺失时明确说明，不用模板演示图冒充素材','支持模板 / 自主自由创作两种整片模式；共同创作模式的逐级确认节点平台尚未支持，不要冒充已确认','声音设计优先使用 Skill 自带的 Freesound 选材工具（sfx-source.py）与 BGM 卡拍方法','成片审核后可在 Shotcraft 动效工作台手动微调并回传平台重新渲染'],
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
    styleLibrary:'lemo-opuscar',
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
    styleLibrary:'lemo-opuscar',
    guidance:['规划与 DESIGN 由 Table-VideoSOP 负责','动效可参考 Talkcraft 配方卡，但必须先通过兼容性检查','仍由 Agent 用 Remotion 实现，不启动 Workbench'],
  },
  'chaipian-remake':{
    id:'chaipian-remake',
    title:'素材创作',
    skillId:null,
    experimental:false,
    description:'上传已有素材（口播、字幕、图片、视频、文稿）和文字需求，直接一次生成脚本、分镜、HTML 动效工程、音效与可播放初稿；不需要先拆片，参考视频也完全可选；审稿时只局部更新受影响镜头，通过后正式渲染、质检并导出。',
    requires:['workflow','visual_design','storyboard','asset_guidance'],
    optional:['sound_design'],
    nativeEditor:'generic',
    flow:['plan','production'],
    builtin:true,
    renderTarget:'nmt',
    styleLibrary:'lemo-opuscar',
    requiresReference:false,
    referenceMode:true,
    guidance:['直接以用户上传的素材（口播、字幕、图片、视频、文稿）和文字需求创作；不需要先拆片，参考视频或已有拆片完全可选，不要因为没有参考而停顿或去其他项目寻找参考','首轮一次产出完整初稿：参考分析（若有）、脚本、分镜、素材匹配与缺口、HTML/CSS/JS 工程（每镜独立入口）、音效与问题清单；不要中途停下来逐步确认','渲染统一走 NMT HTML 确定性协议：浏览器逐帧截图一次（不启用运动模糊多采样）、按镜头独立缓存、FFmpeg 合成；不使用 Remotion','静态参考、字幕与镜内动效放在所属镜头入口/依赖里；只修改受影响镜头，不整片重做','声音先检索项目音效缓存与共享音效库，合适就复用；确无候选才调用注册表工具生成，保留来源与授权；工具缺失如实标未检查，不冒充通过','未提供配音时不依赖语音合成：产出无口播初稿并列出配音缺口；所有检查结果如实写入问题清单与质检报告'],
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
    guidance:['按 onetake 的 SKILL.md 与 references 推进：先出概念与节拍表，再写一个 HTML 合成文件','平台用自己的渲染器调用 Skill 自带 render.py 出预览与高清成片','该 Skill 许可证为 PolyForm Noncommercial：仅限非商业用途'],
  },
};

export function assertPreset(id:string){const preset=presets[id];if(!preset)throw new Error(`未知制作预设：${id}`);return preset}
/** 平台内置流程预设（素材创作）：不读取外部 Skill 目录，由平台提供任务书与阶段处理。 */
export function isMaterialPreset(presetId:string|undefined|null){return Boolean(presetId&&presets[presetId]?.builtin)}
export function presetForSkill(skillId:string,experimental=false){return Object.values(presets).find(preset=>preset.skillId===skillId&&preset.experimental===experimental)}
/** Platform contract lines for the selected preset, injected into every
 *  creative-stage prompt so the user's choice actually reaches the Agent. */
export function presetGuidanceNote(presetId:string|undefined|null){
 if(!presetId||presetId==='custom')return '';
 const guidance=presets[presetId]?.guidance;
 return guidance?.length?`\n【预设要求】${guidance.join('；')}`:'';
}
