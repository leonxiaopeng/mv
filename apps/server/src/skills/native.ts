import {access} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {existsSync} from 'node:fs';
import {createRequire} from 'node:module';
import {validateArtifact,validatePlan} from '../../../../packages/shared/src/contracts.ts';
import type {MotionRecipe,SkillCheckpoint,SkillManifest,SkillPhase,SkillResource} from '../../../../packages/shared/src/types.ts';
import {capability,composeManifest,detectCapability,exists} from './detect.ts';
import {skillTaskPrompt} from './task-prompt.ts';
import {chromeCandidates,toolModulePaths} from '../runtime/paths.ts';

const localRequire=createRequire(import.meta.url);
const localPath=(value:string)=>value.startsWith('/')||value.startsWith('~')||value.includes(path.sep);
// Tools may be a Node package (resolved next to the Skill, the shared runtime
// or the controller) or an executable path (e.g. a Python script).
export const toolInstalled=(name:string,roots:string[])=>{
  if(localPath(name))return existsSync(path.resolve(name));
  for(const root of roots){
    try{createRequire(path.join(root,'package.json')).resolve(name);return true}catch{}
  }
  try{localRequire.resolve(name);return true}catch{return false}
};
export const browserExecutable=()=>chromeCandidates().find(file=>existsSync(file))||null;
const skillRoots=(root:string)=>[root,path.join(root,'node_modules'),...toolModulePaths(),...(process.env.SKILL_NODE_PATHS||'').split(path.delimiter).filter(Boolean)];
export const optionalToolNotes=(spec:NativeSkillSpec,root:string)=>Object.entries(spec.optional||{}).filter(([,module])=>!toolInstalled(module,skillRoots(root))||(/puppeteer|playwright/i.test(module)&&!browserExecutable())).map(([label,module])=>`缺少可选工具 ${label}（${module}）`);

export interface NativeSkillSpec {
  id:string;
  env:string;
  candidates:string[];
  required:string[];
  optional?:Record<string,string>;
  capabilities?:Record<string,string[][]>;
  resources?:string[];
  phases?:SkillPhase[];
  checkpoints?:SkillCheckpoint[];
  detail?:string;
  motionRecipes?:(root:string)=>Promise<MotionRecipe[]>;
  soundFiles?:string[];
  soundSources?:string[];
  nativeEditor?:string[];
}

export class NativeSkillAdapter {
  id:string;
  spec:NativeSkillSpec;
  options:any;
  rootOverride?:string;
  constructor(spec:NativeSkillSpec,options:any={}){this.spec=spec;this.options=options;this.id=options.id||spec.id;this.rootOverride=options.root}
  candidates(){return this.rootOverride?[path.resolve(this.rootOverride)]:[...(process.env[this.spec.env]?[path.resolve(process.env[this.spec.env] as string)]:[]),...this.spec.candidates.map(p=>path.resolve(p))]}
  // A Skill directory is identified by its SKILL.md entry. The files listed in
  // `required` are expected package pieces, but a Skill may reorganise its
  // references; missing ones are reported as notes instead of refusing to run.
  async verify(root:string){await access(path.join(root,'SKILL.md'))}
  async missingRequired(root:string){const missing:string[]=[];for(const file of this.spec.required){try{await access(path.join(root,file))}catch{missing.push(file)}}return missing}
  async locate(){
    const tried=[];
    for(const root of this.candidates()){
      try{await this.verify(root);return root}catch(e:any){tried.push(`${root}（${e.code==='ENOENT'?'缺少 SKILL.md':e.message}）`)}
    }
    throw new Error(`未找到可用的 ${this.id} Skill。设置 ${this.spec.env} 指向 Skill 目录。已尝试：${tried.join('；')}`);
  }
  async check(){
    const root=await this.locate();
    // Optional tooling may be installed next to the Skill or in the shared runtime.
    const notes=optionalToolNotes(this.spec,root);
    const missing=await this.missingRequired(root);
    if(missing.length)notes.push(`Skill 目录缺少部分预期文件（继续按 SKILL.md 实际内容执行）：${missing.join('、')}`);
    const manifest=await this.describe();
    return {id:this.id,stages:['plan','keyframes','storyboard','production'],path:root,version:manifest.version,capabilities:Object.fromEntries(Object.entries(manifest.capabilities).map(([key,value]:any)=>[key,value.available])),...(notes.length?{notes}:{})};
  }
  async describe():Promise<SkillManifest>{
    const root=await this.locate();
    const groups=this.spec.capabilities||{};
    const capabilities:Record<string,any>={};
    for(const [key,value] of Object.entries(groups))capabilities[key]=await detectCapability(root,value);
    if(this.spec.soundFiles&&!capabilities.sound_design){
      const found:string[]=[];
      for(const file of this.spec.soundFiles)if(await exists(path.join(root,file)))found.push(file);
      capabilities.sound_design=capability(found.length>0,found,found.length?'找到声音规则文件':'未找到声音设计规则');
    }
    if(this.spec.soundSources&&!capabilities.sound_design){
      const found:string[]=[];
      for(const file of this.spec.soundSources)if(await exists(path.join(root,file)))found.push(file);
      capabilities.sound_design=capability(found.length>0,found,found.length?'找到音效检索/下载工具':'未找到音效检索工具');
    }
    if(this.spec.nativeEditor&&!capabilities.native_editor){
      const found:string[]=[];
      for(const file of this.spec.nativeEditor)if(await exists(path.join(root,file)))found.push(file);
      capabilities.native_editor=capability(found.length>0,found,found.length?'找到原生编辑器入口':'该 Skill 没有原生编辑器');
    }
    let resources:SkillResource[]=[];
    for(const resource of this.spec.resources||[]){
      if(await exists(path.join(root,resource)))resources.push({path:resource,kind:resource.endsWith('SKILL.md')?'entry':'reference'});
    }
    // Required files are part of what identifies this Skill version: a changed
    // rules file must move the fingerprint and trigger re-validation.
    for(const required of this.spec.required){
      if(!resources.some(resource=>resource.path===required)&&await exists(path.join(root,required)))resources.push({path:required,kind:'required'});
    }
    if(!resources.some(resource=>resource.path==='SKILL.md'))resources.unshift({path:'SKILL.md',kind:'entry'});
    return composeManifest({id:this.id,name:this.id,root,capabilities,resources,phases:this.spec.phases||defaultPhases,checkpoints:this.spec.checkpoints||defaultCheckpoints,detail:this.spec.detail});
  }
  async phases(){return (await this.describe()).phases}
  async motionLibrary():Promise<MotionRecipe[]>{
    if(!this.spec.motionRecipes)throw new Error('该 Skill 没有可浏览的动效库');
    return this.spec.motionRecipes(await this.locate());
  }
  async prepareTask(task:any){return skillTaskPrompt(task,await this.locate())}
  async prepareResumeTask(task:any){return skillTaskPrompt(task,await this.locate(),'any',true)}
  async readDirs(){return [await this.locate()]}
  validateOutput(result:any,stage:string){return validateArtifact(result,stage)}
  validatePlan(result:any){return validatePlan(result)}
  async compatibility(){
    const manifest=await this.describe();
    const checks=[
      {id:'skill-available',ok:true,detail:`${manifest.name} ${manifest.version}`},
      {id:'workflow',ok:manifest.capabilities.workflow.available,detail:manifest.capabilities.workflow.detail},
      {id:'storyboard',ok:manifest.capabilities.storyboard.available,detail:manifest.capabilities.storyboard.detail},
    ];
    return {compatible:checks.every(check=>check.ok),verified:true,checks,report:checks.map(check=>`${check.ok?'PASS':'FAIL'} ${check.id} · ${check.detail}`).join('\n'),generatedAt:new Date().toISOString()};
  }
}

export const home=(...parts:string[])=>path.join(os.homedir(),...parts);

const defaultPhases:SkillPhase[]=[
 {id:'plan',title:'素材理解与创作规划',description:'按 Skill 规则完成素材理解、脚本与创作方案',reads:['SKILL.md'],outputs:['creative-plan.json'],checkpoint:'platform:plan',platform:'plan',kind:'approval'},
 {id:'keyframes',title:'分镜与关键帧',description:'按 Skill 规则完成分镜与关键帧设计',reads:['SKILL.md'],outputs:['storyboard.json'],checkpoint:'platform:keyframes',platform:'keyframes',kind:'approval'},
 {id:'storyboard',title:'首镜实现',description:'实现首镜与可渲染工程骨架',reads:['SKILL.md'],outputs:['storyboard.json','studio-artifacts.json'],checkpoint:'platform:storyboard',platform:'storyboard',kind:'approval'},
 {id:'production',title:'整片制作',description:'按 Skill 规则完成整片并交付审核',reads:['SKILL.md'],outputs:['studio-artifacts.json'],checkpoint:'platform:delivery',platform:'production',kind:'approval'},
];
const defaultCheckpoints:SkillCheckpoint[]=[
 {id:'storyboard',title:'分镜与首镜确认',stage:'storyboard',description:'Skill 定义的分镜/首镜检查点；平台负责记录审批并阻止未审先做'},
 {id:'delivery',title:'成片交付确认',stage:'production',description:'Skill 定义的交片检查点；平台负责最终审批'},
];
