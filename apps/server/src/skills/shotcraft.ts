import {access,readFile} from 'node:fs/promises';
import path from 'node:path';
import {existsSync} from 'node:fs';
import {home,NativeSkillAdapter,type NativeSkillSpec} from './native.ts';
import type {MotionRecipe} from '../../../../packages/shared/src/types.ts';

async function shotcraftRecipes(root:string):Promise<MotionRecipe[]>{
 const library=JSON.parse(await readFile(path.join(root,'gallery/api/library.json'),'utf8'));
 return library.cards.map((card:any)=>({
  id:card.name,
  name:card.name,
  category:card.category||'镜头',
  description:card.summary,
  source:card.source,
  preview:existsSync(path.join(root,'gallery/media/poster',card.name+'.jpg')),
  previewKind:'image' as const,
  thumb:existsSync(path.join(root,'gallery/media/poster',card.name+'.jpg')),
  inputs:card.tags,
  license:card.license,
 }));
}

// video-shotcraft builds cinematic product videos from real page captures with
// Remotion. Mode selection is left to the Skill, but the run must not pause for
// interactive steering: the platform's storyboard review is the user gate.
export const shotcraftSpec:NativeSkillSpec={
  id:'video-shotcraft',
  env:'SHOTCRAFT_PATH',
  candidates:[home('.agents/skills/video-shotcraft'),home('.claude/skills/video-shotcraft')],
  required:['SKILL.md','references/pipeline.md','references/guided-free-creation.md','template/TEMPLATE.md','references/shots'],
  optional:{'截图工具':'puppeteer'},
  capabilities:{
    workflow:[['SKILL.md'],['references/pipeline.md']],
    visual_design:[['references/aesthetic-rules.md'],['references/guided-free-creation.md']],
    storyboard:[['references/shots'],['references/sequences','references/pipeline.md']],
    asset_guidance:[['references/pipeline.md'],['references/shots','references/sequences']],
    motion_recipes:[['gallery/api/library.json'],['references/shots']],
    sound_design:[['references/sound-design.md'],['references/sfx-sourcing.md']],
  },
  resources:['references/pipeline.md','references/guided-free-creation.md','references/aesthetic-rules.md','references/final-review.md','references/sound-design.md','references/sfx-sourcing.md','references/music-beat-sync.md','references/workbench.md','template/TEMPLATE.md'],
  motionRecipes:shotcraftRecipes,
  detail:'以镜头配方卡、真实页面截图流程、Ink Press 模板与声音设计为能力；没有平台可接入的原生编辑器。',
  intro:`这是 video-shotcraft（电影感产品视频）：从真实页面截图、镜头卡和 Ink Press 模板出发，用 Remotion 制作整片或单镜头。
请按“自主自由创作”（references/pipeline.md）推进到完整分镜与首镜实现，或按“直接使用模板”（template/TEMPLATE.md）替换素材。默认不要采用逐阶段反复询问的“共同创作”模式，不要为弹窗硬造通用模式/风格/素材路线选择题；仅当 Skill 规则明确需要用户确认关键选择且现有材料无法推导，或遇到必须由用户拍板的歧义，才使用平台统一交互协议向用户提问并等待回答（问题与选项基于当前项目真实页面/素材），用户已回答或授权由你推荐的事项不要重复询问，也不要自行假设或假装用户已确认。平台方案/分镜/成片审批由工作台审核按钮负责。
页面截图工具：如果当前环境有 puppeteer，可以启动本地 dev server 并按 references/pipeline.md 阶段 4 采集整页截图、元素切片和 layout.json；如果没有，不要安装，改用用户素材文件夹里的真实截图或录屏，并在摘要说明哪些功能镜头因此改用已有素材。
模板模式会自带一套演示截图与音效：只把它们当结构参考，不得把模板的演示产品画面冒充用户素材；需要替换的截图缺失时明确说明。`,
};

export class ShotcraftAdapter extends NativeSkillAdapter{
  constructor(options:any={}){super(shotcraftSpec,options)}
  async motionPreview(id:string){if(!/^[a-z0-9-]+$/.test(id)||(await this.motionLibrary()).every((card:any)=>card.id!==id))throw new Error('动效不存在');return {file:path.join(await this.locate(),'gallery/media/poster',id+'.jpg'),mime:'image/jpeg'}}
  async motionThumb(id:string){return this.motionPreview(id)}
  async templateLabels(){return {cardTitle:'官方镜头卡 / 风格示例',cardHint:'来自 Shotcraft Skill 自带 gallery 的镜头卡与海报预览；选择后作为镜头质感与风格参考，具体实现仍遵循 Skill 规则。',themeTitle:'官方配色主题（template/src/themes）',themeHint:'配色直接读取 Skill 的 template/src/themes 文件，可在 Workbench 或后续制作中继续调整。'}}
  // Official template palette presets shipped with the Skill (template/src/themes).
  async styleThemes(){
    const root=await this.locate();
    let palettes:Record<string,Record<string,string>>={};
    try{palettes=JSON.parse(await readFile(path.join(root,'template/src/themes/palettes.json'),'utf8'))}catch{}
    let labels:[string,string][]=[];
    try{
      const manifest=await readFile(path.join(root,'template/src/themes/manifest.tsx'),'utf8');
      labels=[...manifest.matchAll(/\{id:\s*'([^']+)',\s*label:\s*'([^']+)'\}/g)].map(match=>[match[1],match[2]] as [string,string]);
    }catch{}
    // Ink Press is the Skill's default theme; its palette comes from THEME in
    // visual-theme.tsx plus its page override, never from a platform copy.
    let inkPress:Record<string,string>={};
    try{
      const visual=await readFile(path.join(root,'template/src/themes/visual-theme.tsx'),'utf8');
      const block=visual.match(/export const THEME\s*=\s*\{([\s\S]*?)\};/)?.[1]||'';
      for(const key of ['page','surface','field','text','muted','accent','border']){
        const value=block.match(new RegExp(key+`:\\s*'(#[0-9a-fA-F]{3,8})'`))?.[1];
        if(value)inkPress[key]=value;
      }
      const page=visual.match(/id:\s*'ink-press',\s*page:\s*'(#[0-9a-fA-F]{3,8})'/)?.[1];
      if(page)inkPress.page=page;
    }catch{}
    if(!Object.keys(inkPress).length)inkPress=palettes['modern-light']||{};
    const themes=labels.map(([id,label])=>({id,name:label,colors:palettes[id]||(id==='ink-press'?inkPress:{})}));
    if(!themes.some(theme=>theme.id==='ink-press'))themes.unshift({id:'ink-press',name:'纸质 · Ink Press',colors:inkPress});
    return themes;
  }
  async check(){
    const result:any=await super.check();
    try{await access(path.join(result.path,'template/src/index.ts'))}catch{
      try{await access(path.join(result.path,'template/src/index.tsx'))}catch{throw new Error('video-shotcraft 模板缺少 src/index.ts 入口')}
    }
    return result;
  }
}
