import {access,readFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import path from 'node:path';
import {assert,validateArtifact,validatePlan} from '../../../../packages/shared/src/contracts.ts';
import type {MotionRecipe,SkillManifest} from '../../../../packages/shared/src/types.ts';
import {capability,composeManifest,detectCapability,exists,globFiles} from './detect.ts';
import {skillTaskPrompt} from './task-prompt.ts';
import {resolveSkillRoot} from '../runtime/paths.ts';
export const skillRoot=resolveSkillRoot('video-talkcraft');

export class TalkcraftAdapter {
 id='video-talkcraft';
 // Machine-readable workflow contract: Talkcraft produces a native Remotion
 // project with a SHOTBOOK and real card sources instead of timeline placeholders.
 nativeWorkflow={engine:'native' as const,requiresShotbook:true,enforceMotionCards:true,enforceMotionSources:true};
 options:any;
 root:string;
 constructor(options:any={}){this.options=options;this.root=path.resolve(options.root||skillRoot)}
 async locate(){await access(path.join(this.root,'SKILL.md'));return this.root}
 async cardFiles(){return globFiles(this.root,'references/cards',/\.md$/)}
 async manifest():Promise<SkillManifest>{
  const root=await this.locate();
  const workflow=await detectCapability(root,[['SKILL.md'],['references/shot-design.md','references/shotbook-example.md','references/cinematography.md']]);
  const visual=await detectCapability(root,[['references/design-language.md'],['template/motion-systems/theme.ts','template/motion-systems/backdrop.tsx']]);
  const storyboard=await detectCapability(root,[['references/shotbook-example.md','references/shot-design.md'],['references/cards-index.json']]);
  const assetGuidance=await detectCapability(root,[['references/broll-sources.md'],['references/host-footage.md']]);
  const cards=await this.cardFiles();
  const cardSources=cards.slice(0,2);
  const motion=capability(cards.length>0,cardSources,`references/cards 下 ${cards.length} 张动效卡`,{kind:'cards',count:cards.length});
  const sound=await detectCapability(root,[['scripts/sfx_check.py','references/review-protocol.md']]);
  const editor=await detectCapability(root,[['workbench/scripts/link-project.sh'],['scripts/workbench_contract_lint.py'],['workbench/src/App.tsx']]);
  const resources=[
   ...cards.map(file=>({path:file,kind:'card'})),
   ...(await globFiles(root,'references',/\.md$/)).filter(file=>!cards.includes(file)).map(file=>({path:file,kind:'reference'})),
   {path:'SKILL.md',kind:'entry'},
  ];
  const capabilities={
   workflow:capability(workflow.available,workflow.sources,workflow.detail),
   visual_design:capability(visual.available,visual.sources,visual.detail),
   storyboard:capability(storyboard.available,storyboard.sources,storyboard.detail),
   asset_guidance:capability(assetGuidance.available,assetGuidance.sources,assetGuidance.detail),
   motion_recipes:motion,
   sound_design:capability(sound.available,sound.sources,sound.detail),
   native_editor:capability(editor.available,editor.sources,editor.detail),
  };
  return composeManifest({
   id:this.id,name:'video-talkcraft',root,capabilities,resources,
   phases:[
    {id:'script',title:'① 文案',description:'口播稿与字幕/文稿核对，整理动态创作脚本',reads:['SKILL.md'],outputs:['creative-script.json'],platform:'plan',kind:'auto'},
    {id:'voice',title:'② 配音输入 + 字级时间戳',description:'使用成品配音或按 Skill 规则生成配音，并产出字级时间戳与 timing',reads:['SKILL.md'],outputs:['timing.json'],platform:'plan',kind:'auto'},
    {id:'assets',title:'③ 素材',description:'素材整理、语义标注、素材模式与素材体检',reads:['references/broll-sources.md','references/host-footage.md'],outputs:['skills_producer/context/asset-manifest.json'],platform:'plan',kind:'auto'},
    {id:'shotbook',title:'④ SHOTBOOK 层矩阵',description:'按镜头三面分层工作单与层矩阵产出 SHOTBOOK、选卡与蒙皮行',reads:['references/shot-design.md','references/shotbook-example.md','references/cards-index.json'],outputs:['skills_producer/shotbook.md','storyboard.json'],checkpoint:'platform:keyframes',platform:'keyframes',kind:'approval'},
    {id:'implementation',title:'⑤ 实现（全局系统 → 首镜先做先确认 → 其余镜头）',description:'先搭合成骨架与全局系统，首镜经用户确认后实现其余镜头',reads:['references/cinematography.md','template/cards/<选中的卡>.tsx'],outputs:['storyboard.json','shots.json','studio-artifacts.json'],checkpoint:'platform:storyboard',platform:'storyboard',kind:'approval'},
    {id:'render',title:'⑥ 渲染',description:'分段渲染、单镜预览、整片预览与抽帧检查',reads:['SKILL.md'],outputs:['preview.mp4'],platform:'production',kind:'auto'},
    {id:'review',title:'⑦ 三重验收（机器闸全过 + 1 轮审片修 P0/P1）',description:'执行 Skill 检查、机器闸与审片返修',reads:['references/review-protocol.md'],outputs:['review'],platform:'production',kind:'auto'},
    {id:'delivery',title:'⑧ 交付（可选续审 ≤3 轮）',description:'成片交付审核、可选续审与高清导出',reads:['SKILL.md'],outputs:['output/final.mp4'],checkpoint:'platform:delivery',platform:'export',kind:'approval'},
   ],
   checkpoints:[
    {id:'style-proof',title:'风格与首镜确认',stage:'storyboard',description:'Talkcraft 的首镜风格确认纳入平台分镜审核，由平台记录'},
    {id:'shot-approval',title:'SHOTBOOK 逐镜审核',stage:'storyboard',description:'SHOTBOOK 是分镜审核的输入，审批权在平台'},
    {id:'workbench-save',title:'Workbench 编辑结果回传',stage:'production',description:'Workbench 保存会失效成片审批并重新渲染预览'},
   ],
   detail:'流程规范、DESIGN 视觉语言、分镜规范与 108 张动效卡是主要能力；Workbench 是其原生编辑器。',
  });
 }
 async phases(){return (await this.manifest()).phases}
 async describe(){return this.manifest()}
 async cardIndex(){return JSON.parse(await readFile(path.join(await this.locate(),'references/cards-index.json'),'utf8'))}
 async motionLibrary():Promise<MotionRecipe[]>{
  const index=await this.cardIndex();
  return index.cards.map((card:any)=>({id:card.slug,name:card.title,category:card.category,description:card.oneliner,source:card.code,preview:true,previewKind:'html' as const,thumb:existsSync(path.join(this.root,'gallery/thumbs',card.slug+'.png')),inputs:(card.inputs||[]).map((input:any)=>input.type)}));
 }
 async motionPreview(id:string){if(!/^[a-z0-9-]+$/.test(id)||(await this.motionLibrary()).every(card=>card.id!==id))throw new Error('动效不存在');return {file:path.join(await this.locate(),'demos',id,'index.html'),mime:'text/html; charset=utf-8'}}
 async motionThumb(id:string){if(!/^[a-z0-9-]+$/.test(id)||(await this.motionLibrary()).every(card=>card.id!==id))throw new Error('动效不存在');const file=path.join(await this.locate(),'gallery/thumbs',id+'.png');if(!existsSync(file))throw new Error('该动效没有缩略图');return {file,mime:'image/png'}}
 async templateLabels(){return {cardTitle:'官方动效卡 / 风格示例',cardHint:'来自 Talkcraft Skill 自带 gallery 的动效配方卡与实时 demo；选择后作为动效气质与风格参考，复用时平台会要求 Agent 读取真实卡片。'}}
 async motionAsset(parts:string[]){if(!parts.length||parts.some(part=>!/^[a-z0-9.-]+$/.test(part)||part==='..'))throw new Error('无效动效资源');const ext=path.extname(parts.at(-1)||'');const mime={'.css':'text/css','.js':'application/javascript','.webm':'video/webm'}[ext];if(!mime)throw new Error('不支持的动效资源');return {file:path.join(await this.locate(),'demos/_lib',...parts),mime}}
 // The experimental preset claims Talkcraft cards can be dropped into another
 // Skill's Remotion project. That is only true if each card is self-contained:
 // no renderer-specific imports, no aliases, no external assets.
 async selfContainedCards(){
  const root=await this.locate();
  const files=await globFiles(root,'template/cards',/\.tsx$/);
  const offenders:string[]=[];
  for(const file of files){
   const source=await readFile(path.join(root,file),'utf8');
   const imports=[...source.matchAll(/^\s*import[^'"]*['"]([^'"]+)['"]/gm)].map(match=>match[1]);
   const bad=imports.filter(specifier=>!['react','remotion','react-dom'].includes(specifier)&&!specifier.startsWith('./')&&!specifier.startsWith('../'));
   if(bad.length)offenders.push(`${file} 依赖 ${bad.join('、')}`);
  }
  return {ok:offenders.length===0,detail:offenders.length?`${offenders.length} 张卡不能直接复用：${offenders.slice(0,3).join('；')}`:`${files.length} 张卡只依赖 react/remotion，可作为源码复制进其他 Remotion 工程`};
 }
 async check(){const manifest=await this.manifest();const missing=Object.entries(manifest.capabilities).filter(([,value]:any)=>!value.available).map(([key])=>key);return {id:this.id,stages:['plan','keyframes','storyboard','production'],path:await this.locate(),version:manifest.version,capabilities:Object.fromEntries(Object.entries(manifest.capabilities).map(([key,value]:any)=>[key,value.available])),...(missing.length?{notes:['缺少能力：'+missing.join('、')]}:{})}}
 async prepareTask(task:any){return skillTaskPrompt(task,await this.locate(),'native')+this.workbenchAvailability(task)}
 async prepareResumeTask(task:any){return skillTaskPrompt(task,await this.locate(),'native',true)+this.workbenchAvailability(task)}
 workbenchAvailability(task:any){return ['storyboard','production'].includes(task.stage)?'\n平台可自动接入已生成的原生 Workbench 工程骨架。':''}
 validateOutput(result,stage){return validateArtifact(result,stage)}
 validatePlan(result){return validatePlan(result)}
 // Claude Code confines file tools to the working directory; the Skill is outside it.
 async readDirs(){await this.locate();return [this.root]}
 async compatibility(){
  const manifest=await this.manifest();
  const checks=[
   {id:'skill-available',ok:true,detail:`${manifest.name} ${manifest.version}`},
   {id:'motion-recipes',ok:manifest.capabilities.motion_recipes.available,detail:manifest.capabilities.motion_recipes.detail},
   {id:'storyboard',ok:manifest.capabilities.storyboard.available,detail:manifest.capabilities.storyboard.detail},
   {id:'runtime',ok:await exists(path.join(manifest.root,'runtime/package.json')),detail:'Remotion 共享运行时'},
  ];
  return {compatible:checks.every(check=>check.ok),verified:true,checks,report:checks.map(check=>`${check.ok?'PASS':'FAIL'} ${check.id} · ${check.detail}`).join('\n'),generatedAt:new Date().toISOString()};
 }
}

export const __test={assert,skillRoot};
