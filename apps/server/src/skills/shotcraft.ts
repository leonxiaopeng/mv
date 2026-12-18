import {access,readFile} from 'node:fs/promises';
import path from 'node:path';
import {existsSync} from 'node:fs';
import {home,NativeSkillAdapter,toolInstalled,optionalToolNotes,type NativeSkillSpec} from './native.ts';
import {ShotcraftWorkbenchAdapter} from '../editors/shotcraft.ts';
import {createRequire} from 'node:module';
import type {MotionRecipe,SkillRuntimeInfo} from '../../../../packages/shared/src/types.ts';

// Creative modes defined by SKILL.md. The platform maps its own review gates
// onto each mode; "共同创作" needs confirmation nodes the platform does not
// model yet, so it is reported as declared-but-unsupported instead of silently
// falling back to another mode.
export const shotcraftModes=[
 {id:'template',label:'直接使用模板（Ink Press）',supported:true,note:'保持模板镜头结构，逐镜头替换为目标产品的素材与文案'},
 {id:'free',label:'自主自由创作',supported:true,note:'Agent 自主决定方向、分镜与素材，连续推进；用户审核在平台方案/分镜/首镜/成片节点'},
 {id:'guided',label:'共同创作',supported:false,note:'需要按 Skill 节点逐级确认产品简报、视觉方向、镜头映射与最终分镜；平台尚未建模这些中间确认节点，请改用自主自由创作或模板模式'},
];

async function shotcraftRecipes(root:string):Promise<MotionRecipe[]>{
 const library=JSON.parse(await readFile(path.join(root,'gallery/api/library.json'),'utf8'));
 return library.cards.map((card:any)=>({
  id:card.name,
  name:card.name,
  category:card.category||'镜头',
  description:card.summary,
  // The card markdown carries the intent, parameters, pitfalls and the exact
  // demo implementation; the gallery copy is a mirror of references/shots.
  source:existsSync(path.join(root,'references/shots',(card.category||'')+'/'+card.name+'.md'))?path.posix.join('references/shots',card.category||'',card.name+'.md'):card.source,
  preview:existsSync(path.join(root,'gallery/media/poster',card.name+'.jpg')),
  previewKind:'image' as const,
  thumb:existsSync(path.join(root,'gallery/media/poster',card.name+'.jpg')),
  inputs:card.tags,
  raw:card,
 }));
}

// Package specifier for the page-capture tool, preferring an install next to
// the Skill or in the controller. The CLI resolves it from a temp dir through
// this absolute path, so agents never need to install puppeteer themselves.
function captureModule(root:string):string|null{
 for(const base of [path.join(root,'package.json'),path.join(process.cwd(),'package.json'),import.meta.url]){
  try{return createRequire(base).resolve('puppeteer-core')}catch{}
 }
 return null;
}

// video-shotcraft builds cinematic product videos from real page captures with
// Remotion. Mode selection is left to the Skill, but the run must not pause for
// interactive steering: the platform's storyboard review is the user gate.
export const shotcraftSpec:NativeSkillSpec={
  id:'video-shotcraft',
  env:'SHOTCRAFT_PATH',
  candidates:[home('.agents/skills/video-shotcraft'),home('.claude/skills/video-shotcraft')],
  required:['SKILL.md','references/pipeline.md','references/guided-free-creation.md','template/TEMPLATE.md','references/shots'],
  optional:{'截图工具':'playwright-core'}, // informational; the bundled capture script needs the browser only
  soundSources:['assets/scripts/sfx-source.py'],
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
请按 Skill 自身文档（references/pipeline.md 或 template/TEMPLATE.md）选择合适工作方式推进到完整分镜与首镜实现。若 Skill 规则要求用户确认关键选择且现有材料无法推导，或遇到必须由用户拍板的歧义，请使用平台统一交互协议向用户提问并等待回答（问题与选项基于当前项目真实页面/素材），不要自行假设用户已确认；平台方案/分镜/成片审批由工作台审核按钮负责。
页面截图工具：如果当前环境有 puppeteer，可以启动本地 dev server 并按 references/pipeline.md 阶段 4 采集整页截图、元素切片和 layout.json；如果没有，不要安装，改用用户素材文件夹里的真实截图或录屏，并在摘要说明哪些功能镜头因此改用已有素材。
模板模式会自带一套演示截图与音效：只把它们当结构参考，不得把模板的演示产品画面冒充用户素材；需要替换的截图缺失时明确说明。`,
};

export class ShotcraftAdapter extends NativeSkillAdapter{
  workbench:ShotcraftWorkbenchAdapter|null=null;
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
    // The page capture pipeline (SKILL.md 核心理念 1, pipeline 阶段 4) needs a
    // real browser. Report whether the bundled capture helper can run.
    const notes:string[]=[...(result.notes||[])];
    if(!captureModule(result.path)||!browserExecutable())notes.push('页面截图不可用：缺少 puppeteer-core 或 Chrome/Chromium，Agent 将改用已有截图或录屏');
    if(notes.length)result.notes=notes;
    return result;
  }
  async runtime():Promise<SkillRuntimeInfo>{
    const root=await this.locate();
    this.workbench||=new ShotcraftWorkbenchAdapter({root});
    const sfx=toolInstalled('python3',[]);
    return {
      workbenchLabel:'Shotcraft 动效工作台',
      openWorkbench:(cwd:string)=>this.workbench!.open(cwd),
      captureCommand:captureModule(root)&&browserExecutable()?'node skills_producer/context/page-capture.mjs --url <页面地址> --out <相对路径> [--width 1920 --height 1080 --scale 2 --full] [--selectors "css选择器,..."] [--layout layout.json]':'unavailable',
      sfxSourcing:sfx&&existsSync(path.join(root,'assets/scripts/sfx-source.py')),
      modes:shotcraftModes,
    };
  }
  // Full card markdown for the gallery detail panel; read from the Skill at
  // request time so platform copies can never drift from the source.
  async motionDoc(id:string){
    if(!/^[a-z0-9-]+$/.test(id))throw new Error('动效不存在');
    const root=await this.locate();
    const library=JSON.parse(await readFile(path.join(root,'gallery/api/library.json'),'utf8'));
    const card=library.cards.find((item:any)=>item.name===id);
    if(!card)throw new Error('动效不存在');
    const doc=path.join(root,'references/shots',card.category||'',id+'.md');
    const markdown=await readFile(doc,'utf8').catch(()=>null);
    const reference=markdown?.match(/##\s*参考实现[\s\S]*$/)?.[0]?.trim()||null;
    // The demo source the card points at is the tuned implementation; expose
    // it read-only so the workbench can show what an Agent actually adapts.
    let demoSource:string|null=null,demoPath:string|null=null;
    const demoRelative=reference?.match(/^\s*([a-zA-Z0-9_./-]+\.tsx?)\s*$/m)?.[1]||null;
    if(demoRelative&&!demoRelative.includes('..')){
      demoPath=demoRelative;
      demoSource=await readFile(path.join(root,demoRelative),'utf8').catch(()=>null);
    }
    const styles=(card.styles||[]).map((style:any)=>({key:style.key,label:style.label,description:style.description,media:style.media?.url||null,mediaType:style.media?.type||null}));
    return {id,name:card.name,category:card.category,summary:card.summary,use:card.use,duration:card.duration,energy:card.energy,tags:card.tags||[],styles,docPath:`references/shots/${card.category||''}/${id}.md`,markdown,reference,demoPath,demoSource};
  }
  async readDirs(){return [await this.locate()]}
}
export const browserExecutable=()=>[process.env.CHROME_PATH,process.env.REMOTION_CHROME_EXECUTABLE,process.env.ASSET_CAPTURE_CHROME,'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','/Applications/Chromium.app/Contents/MacOS/Chromium'].find(file=>file&&existsSync(file))||null;
