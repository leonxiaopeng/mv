// Production presets. A preset is a platform-level contract: which Skill does
// the work, which capabilities must really exist, and what the user is asking
// for. The workflow never hardcodes a Skill name outside this file.
import type {PresetId,Stage} from '../../../../packages/shared/src/types.ts';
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
  flow?:Stage[];
  requiresReference?:boolean;
  // External whole-film style library offered on the create page. Only the
  // Table-VideoSOP presets declare it; Talkcraft and Shotcraft keep their own
  // style systems and leave it null.
  styleLibrary?:string|null;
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
    title:'拆片复刻 · 用我的素材复刻拆片结构',
    skillId:'video-talkcraft',
    experimental:true,
    description:'选一次已完成的拆片（chaipian）作为参考，上传自己的口播/音频、字幕、图片与视频素材，按参考的镜头结构、节奏和画面做法生成新片；成片审核后可在工作台继续修改。',
    requires:['workflow','storyboard','motion_recipes','visual_design'],
    optional:['sound_design','native_editor','asset_guidance'],
    nativeEditor:'preferred',
    styleLibrary:null,
    requiresReference:true,
    guidance:['先读拆片成果：拍摄结构、关系摆法、字处理和节奏按参考复刻，口播、文字、角色、画面和声音全部换成用户自己的','用户的口播音频与字幕是新的口播事实来源，参考口播只用来理解画面做法','以共享时间轴引擎交审（storyboard.json + timeline.json），动效只用公共组件并填写参数，缺合适组件写候选而不是新建','成片审核后在工作台继续修改'],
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
export function presetForSkill(skillId:string,experimental=false){return Object.values(presets).find(preset=>preset.skillId===skillId&&preset.experimental===experimental)}
