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
本工作台没有对话式中途确认：请按“自主自由创作”（references/pipeline.md）推进到完整分镜与首镜实现，或按“直接使用模板”（template/TEMPLATE.md）替换素材；不要选择需要逐阶段询问用户的“共同创作”模式，也不要停下来等待模式选择——把推荐模式和取舍写进方案与摘要，由工作台的审核交给用户。
页面截图工具：如果当前环境有 puppeteer，可以启动本地 dev server 并按 references/pipeline.md 阶段 4 采集整页截图、元素切片和 layout.json；如果没有，不要安装，改用用户素材文件夹里的真实截图或录屏，并在摘要说明哪些功能镜头因此改用已有素材。
模板模式会自带一套演示截图与音效：只把它们当结构参考，不得把模板的演示产品画面冒充用户素材；需要替换的截图缺失时明确说明。`,
};

export class ShotcraftAdapter extends NativeSkillAdapter{
  constructor(options:any={}){super(shotcraftSpec,options)}
  async motionPreview(id:string){if(!/^[a-z0-9-]+$/.test(id)||(await this.motionLibrary()).every((card:any)=>card.id!==id))throw new Error('动效不存在');return {file:path.join(await this.locate(),'gallery/media/poster',id+'.jpg'),mime:'image/jpeg'}}
  async check(){
    const result:any=await super.check();
    try{await access(path.join(result.path,'template/src/index.ts'))}catch{
      try{await access(path.join(result.path,'template/src/index.tsx'))}catch{throw new Error('video-shotcraft 模板缺少 src/index.ts 入口')}
    }
    return result;
  }
}
