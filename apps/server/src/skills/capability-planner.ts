import type {CapabilityReport,CompatibilityCheck,PresetId,SkillManifest} from '../../../../packages/shared/src/types.ts';
import {assertPreset,type PresetDefinition} from './presets.ts';
import {access} from 'node:fs/promises';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {browserPath} from '../../../renderer/src/engine.ts';
const runTool=promisify(execFile);
async function localToolNotes(){
 const notes:string[]=[];
 for(const [tool,args] of [['ffmpeg',['-version']],['ffprobe',['-version']],['python3',['--version']]] as const){try{await runTool(tool,[...args],{timeout:8000})}catch{notes.push('缺少 '+tool+'：相关可选工具不可用')}}
 try{await access(browserPath())}catch{notes.push('缺少可用 Chrome/Chromium：浏览器渲染不可用')}
 return notes;
}

async function readManifest(skill:any):Promise<SkillManifest>{
  if(typeof skill.describe==='function')return skill.describe();
  // Older/custom adapters may not implement describe(); build a minimal view
  // from check() so the planner can still report what it actually found.
  const result:any=await skill.check();
  const capabilities:any={};
  for(const key of ['workflow','visual_design','storyboard','asset_guidance','motion_recipes','sound_design','native_editor']){
    const declared=result.capabilities?.[key];
    capabilities[key]=typeof declared==='boolean'
      ? {available:declared,sources:[],detail:declared?'check() 声明可用':'check() 未声明'}
      : {available:false,sources:[],detail:'该适配器未提供能力清单'};
  }
  return {id:skill.id,name:skill.id,version:String(result.version||'unknown'),fingerprint:'unknown',root:result.path||'',capabilities,resources:[],phases:[],checkpoints:[],detail:'适配器未实现 describe()，能力仅来自 check()' } as SkillManifest;
}

// The planner is what stops "load both Skills' prompts and hope". Each
// requirement is checked against a real manifest.
export async function planCapabilities({presetId,skills,editors}:{presetId:PresetId|string;skills:Record<string,any>;editors?:Record<string,any>}):Promise<CapabilityReport>{
 const preset:PresetDefinition=assertPreset(presetId);
 const id=preset.id as PresetId;
 const skill=preset.skillId?skills[preset.skillId]:null;
 const checks:CompatibilityCheck[]=[];
 const generatedAt=new Date().toISOString();
 // 平台内置预设（素材创作）：不需要任何 Skill，只用 LLM 本身能力和平台能力；只检查本机工具。
 if(preset.builtin){
  try{
   const notes=await localToolNotes();
   checks.push({id:'builtin',ok:true,detail:'平台内置流程（不需要外部 Skill）'});
   for(const note of notes)checks.push({id:'optional:tool',ok:true,detail:note});
   return {presetId:id,skillId:'',available:true,checks,generatedAt};
  }catch(error:any){return {presetId:id,skillId:'',available:false,checks:[{id:'builtin',ok:false,detail:error.message}],generatedAt}}
 }
 if(!skill){return {presetId:id,skillId:preset.skillId||'',available:false,checks:[{id:'skill-registered',ok:false,detail:`未注册 Skill：${preset.skillId}`}],generatedAt}}
 let manifest:SkillManifest|undefined;
 try{manifest=await readManifest(skill)}catch(e:any){return {presetId:id,skillId:preset.skillId||'',available:false,checks:[{id:'skill-available',ok:false,detail:e.message}],generatedAt}}
 checks.push({id:'skill-available',ok:true,detail:`${manifest.name} ${manifest.version}`});
 for(const key of preset.requires){
  const capability=manifest.capabilities[key as keyof typeof manifest.capabilities];
  checks.push({id:'capability:'+key,ok:Boolean(capability?.available),detail:capability?.available?`${capability.detail}（${capability.sources.length} 个来源）`:(capability?.detail||'能力不可用')});
 }
 for(const key of preset.optional||[])checks.push({id:'optional:'+key,ok:true,detail:manifest.capabilities[key as keyof typeof manifest.capabilities]?.available?'可用':'不可用（可选，不影响本预设）'});
 // An editor is only claimed when the preset prefers a native editor and the
 // adapter is actually registered for this Skill.
 if(preset.nativeEditor==='preferred'){
  const editor=Object.values(editors||{}).find((value:any)=>value.forSkills?.includes(preset.skillId)) as any;
  checks.push({id:'native-editor',ok:Boolean(editor),detail:editor?`已注册 ${editor.id}`:'未注册原生编辑器，将使用通用预览与审核'});
 }
 let motionSkill:SkillManifest|null=null;
 if(preset.motionSkillId){
  const secondary=preset.motionSkillId?skills[preset.motionSkillId]:null;
  if(!secondary){checks.push({id:'motion-skill-registered',ok:false,detail:`未注册动效资源 Skill：${preset.motionSkillId}`})}
  else{
   try{
    motionSkill=await readManifest(secondary);
    checks.push({id:'motion-skill-available',ok:true,detail:`${motionSkill.name} ${motionSkill.version}`});
    const recipes=motionSkill.capabilities.motion_recipes;
    checks.push({id:'motion-recipes-importable',ok:Boolean(recipes?.available),detail:recipes?.available?recipes.detail:recipes?.detail||'无动效配方'});
    if(typeof secondary.motionLibrary==='function'){
     try{const library=await secondary.motionLibrary();checks.push({id:'motion:index',ok:library.length>0,detail:`${library.length} 张配方卡可被引用`})}catch(e:any){checks.push({id:'motion:index',ok:false,detail:e.message})}
    }else checks.push({id:'motion:index',ok:false,detail:'动效 Skill 没有可读取的配方索引'});
    // Cards must be copyable source, not demo-only pages: every Talkcraft card
    // imports only react/remotion, so it can be dropped into a Remotion project.
    if(typeof secondary.selfContainedCards==='function'){
     try{const audit=await secondary.selfContainedCards();checks.push({id:'motion-source-shape',ok:audit.ok,detail:audit.detail})}
     catch(e:any){checks.push({id:'motion-source-shape',ok:false,detail:e.message})}
    }else if(!checks.some(check=>check.id==='motion-source-shape')){
     // No way to prove the cards are copyable source. The experimental preset
     // must not claim compatibility on the strength of two prompts loaded together.
     checks.push({id:'motion-source-shape',ok:false,detail:'动效 Skill 未提供可复用源码检测，不能确认卡片能直接复制进另一个工程'});
    }
    if(typeof secondary.compatibility==='function'){
     try{const report=await secondary.compatibility(manifest);checks.push({id:'motion:compatibility',ok:report.compatible,detail:report.report})}catch(e:any){checks.push({id:'motion:compatibility',ok:false,detail:e.message})}
    }
   }catch(e:any){checks.push({id:'motion-skill-available',ok:false,detail:e.message})}
  }
 }
 const core=checks.filter(check=>!check.id.startsWith('optional:'));
 return {presetId:id,skillId:preset.skillId||'',available:core.every(check=>check.ok),checks,manifest,motionSkill,generatedAt};
}

export type {CapabilityReport};
