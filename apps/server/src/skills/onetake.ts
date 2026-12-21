import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {NativeSkillAdapter,type NativeSkillSpec} from './native.ts';
import {skillCandidateDirs} from '../runtime/paths.ts';
import {skillTaskPrompt} from './task-prompt.ts';

const required=['SKILL.md','lib/motion.js','lib/ui_kit.js','looks/looks.json','templates/comp.html','scripts/render.py','scripts/probe.py','scripts/stills.py','scripts/verify_promo.py','scripts/analyze_ref.py','scripts/music_map.py','scripts/sfx_palette.py','references/rhythm.md','references/reference-deconstruction.md','references/motion-library.md','references/composition.md'];

const execFileAsync=promisify(execFile);
const hasCommand=async(command:string,args:string[])=>{try{await execFileAsync(command,args,{timeout:8000});return true}catch{return false}};

// onetake ships a single HTML composition (window.__seek(t)) rendered by its
// own Python + Playwright pipeline with a real shutter motion blur. The
// platform keeps its native method: no Remotion project, no keyframes stage,
// no per-scene re-render. The public package is PolyForm Noncommercial.
export const onetakeSpec:NativeSkillSpec={
  id:'onetake',
  env:'ONETAKE_PATH',
  candidates:skillCandidateDirs('onetake'),
  required,
  capabilities:{
    workflow:[['SKILL.md'],['references/rhythm.md']],
    visual_design:[['looks/looks.json'],['references/composition.md']],
    storyboard:[['references/rhythm.md'],['references/reference-deconstruction.md']],
    motion_recipes:[['lib/motion.js'],['references/motion-library.md']],
    sound_design:[['scripts/sfx_palette.py'],['scripts/music_map.py']],
    asset_guidance:[['scripts/record_footage.py'],['scripts/step_record.py','references/product-demo.md']],
  },
  resources:['references/rhythm.md','references/reference-deconstruction.md','references/motion-library.md','references/composition.md','references/3d.md','references/sound.md','references/ui-reel.md','references/product-demo.md','looks/looks.json','templates/comp.html','lib/motion.js','lib/ui_kit.js','scripts/render.py','scripts/probe.py','scripts/stills.py','scripts/legible.py','scripts/frame_diff.py','scripts/verify_promo.py','scripts/analyze_ref.py','scripts/record_footage.py','scripts/step_record.py','scripts/look.py','scripts/music_map.py','scripts/sfx_palette.py','scripts/vo_tools.py'],
  phases:[
    {id:'plan',title:'概念与节拍表',description:'拆解参考、三概念、节拍表与 look 选择，产出平台方案',reads:['SKILL.md','references/rhythm.md'],outputs:['creative-plan.json'],platform:'plan',kind:'approval'},
    {id:'compose',title:'合成与草稿',description:'写 comp.html 与依赖、自检并发起整片草稿预览',reads:['SKILL.md','references/motion-library.md'],outputs:['comp.html','storyboard.json','studio-artifacts.json'],platform:'production',kind:'approval'},
    {id:'delivery',title:'成片审核与高清导出',description:'成片审核、返修与 4K60 导出',reads:['SKILL.md'],outputs:['output/final.mp4'],checkpoint:'platform:delivery',platform:'export',kind:'approval'},
  ],
  checkpoints:[
    {id:'plan',title:'创作方案与节拍表确认',stage:'plan',description:'onetake 的概念、节拍表与视觉方向确认'},
    {id:'delivery',title:'成片交付确认',stage:'production',description:'onetake 成片审核与 4K60 高清导出确认'},
  ],
  detail:'一镜到底的 HTML 合成（window.__seek）+ Python/Playwright 逐帧渲染与真实运动模糊；PolyForm Noncommercial 1.0.0（仅限非商业用途）。',
};

export class OnetakeAdapter extends NativeSkillAdapter{
  constructor(options:any={}){super(onetakeSpec,options)}
  async compRenderer(){
    const root=await this.locate();
    return {python:'python3',script:path.join(root,'scripts/render.py')};
  }
  async check(){
    const result:any=await super.check();
    const notes:string[]=[...(result.notes||[])];
    if(!await hasCommand('python3',['--version']))notes.push('缺少 python3：comp 渲染与自检脚本不可用');
    if(!await hasCommand('ffmpeg',['-version']))notes.push('缺少 ffmpeg：comp 渲染与音视频检查不可用');
    if(!await hasCommand('python3',['-c','import playwright, numpy, PIL']))notes.push('Python 缺少 playwright/numpy/Pillow：comp 渲染不可用');
    if(!await hasCommand('python3',['-c','import scipy']))notes.push('Python 缺少 scipy：部分分析与验收脚本不可用（SKILL.md 要求如实说明）');
    if(!await hasCommand('python3',['-c','import cv2']))notes.push('Python 缺少 opencv-python：参考片分析脚本不可用');
    notes.push('许可证提示：onetake 为 PolyForm Noncommercial 1.0.0，仅限非商业用途');
    result.notes=notes;
    return result;
  }
  async prepareTask(task:any){return skillTaskPrompt(task,await this.locate(),'comp')}
  async prepareResumeTask(task:any){return skillTaskPrompt(task,await this.locate(),'comp',true)}
}
