import {createHash} from 'node:crypto';
import {existsSync} from 'node:fs';
import path from 'node:path';
export const stages=['plan','storyboard','production','export'];
export function assert(ok,message){if(!ok)throw new Error(message)}
export const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
// Recorded file reads are the only evidence that an agent actually consulted a
// Skill instead of producing something plausible from memory. Adapters that can
// expose reads (Claude's transcript) return them; Codex's adapters may not, and
// then only the existence check applies. The two results are reported separately
// so the difference stays visible instead of being papered over.
export function verifySkillSources({claimed,observed,roots}:{claimed:string[];observed?:string[];roots:string[]}){
 const norm=(value:string)=>value.replace(/\\/g,'/');
 const seen=new Set((observed||[]).map(norm));
 let projectable=0;
 for(const source of claimed){
  const relative=norm(source).replace(/^\.?\//,'');
  const candidates=[norm(source),...roots.map(root=>norm(path.join(root,relative)))];
  assert(candidates.some(candidate=>existsSync(candidate)),`大纲列出的 Skill 资源不存在：${source}。请写实际读取的相对路径，如 references/cinematography.md`);
  if([...seen].some(entry=>entry===norm(source)||entry.endsWith('/'+relative)))projectable++;
 }
 if(!observed)return {existence:'passed',readEvidence:'未记录（该执行器不提供读取记录）'};
 assert(projectable,'没有证据表明本次运行读取了大纲列出的 Skill 资源；Agent 必须真实读取 Skill 文件');
 return {existence:'passed',readEvidence:`${projectable} 项已在运行记录中找到`};
}
// The plan is the machine-checkable record of what the agent understood and
// decided before writing any animation. Human review happens on this record;
// the storyboard stage may not start until the user approves it.
export function validatePlan(plan){
 assert(plan&&plan.schemaVersion===1,'分镜大纲 schemaVersion 必须为 1');
 assert(plan.understanding&&typeof plan.understanding.summary==='string'&&plan.understanding.summary.trim(),'大纲必须包含素材理解摘要');
 if(plan.understanding.narrationAsset!==undefined)assert(typeof plan.understanding.narrationAsset==='string','narrationAsset 必须是字符串');
 assert(plan.style&&typeof plan.style.direction==='string'&&plan.style.direction.trim(),'大纲必须包含视觉方向');
 assert(Array.isArray(plan.scenes)&&plan.scenes.length>0&&plan.scenes.length<=200,'大纲必须包含镜头规划');
 const ids=new Set();
 for(const scene of plan.scenes){
  assert(typeof scene.id==='string'&&scene.id&&!ids.has(scene.id),'大纲镜头 ID 缺失或重复');ids.add(scene.id);
  assert(typeof scene.purpose==='string'&&scene.purpose.trim(),'大纲镜头缺少叙事目的：'+scene.id);
  assert(typeof scene.narration==='string','大纲镜头缺少口播字段：'+scene.id);
  assert(typeof scene.visual==='string'&&scene.visual.trim(),'大纲镜头缺少画面设计：'+scene.id);
  if(scene.durationSeconds!==undefined)assert(Number.isFinite(scene.durationSeconds)&&scene.durationSeconds>0,'大纲镜头时长无效：'+scene.id);
 }
 assert(Array.isArray(plan.skillSources)&&plan.skillSources.length>0,'大纲必须列出实际读取的 Skill 资源');
 for(const source of plan.skillSources)assert(typeof source==='string'&&source.trim(),'Skill 资源条目必须是非空字符串');
 if(plan.openQuestions!==undefined)assert(Array.isArray(plan.openQuestions)&&plan.openQuestions.every(q=>typeof q==='string'),'openQuestions 必须是字符串数组');
 return plan;
}
export function validateArtifact(a,stage){
 assert(a && a.schemaVersion===1,'产物 schemaVersion 必须为 1');
 assert(Number.isInteger(a.fps)&&a.fps>0&&a.fps<=60,'无效 fps');
 assert(Number.isInteger(a.width)&&a.width>0&&a.width<=3840&&Number.isInteger(a.height)&&a.height>0&&a.height<=3840,'无效画幅');
 assert(Array.isArray(a.scenes)&&a.scenes.length>0,'缺少镜头');
 let end=0;const ids=new Set();
 for(const s of a.scenes){
 assert(typeof s.id==='string'&&!ids.has(s.id),'镜头 ID 缺失或重复');ids.add(s.id);
 assert(s.startFrame===end&&Number.isInteger(s.durationFrames)&&s.durationFrames>0,'镜头时间轴必须连续且帧数为正整数');end+=s.durationFrames;
 assert(typeof s.narration==='string'&&typeof s.design==='string','缺少口播或画面设计');
 assert(Array.isArray(s.assets)&&s.assets.every(v=>typeof v==='string'),'素材必须为字符串数组');
 if(s.assetRequests!==undefined)assert(Array.isArray(s.assetRequests)&&s.assetRequests.every(v=>['image','video'].includes(v.kind)&&typeof v.description==='string'&&v.description.trim()),'补充素材需求格式无效');
 if(s.motionRefs!==undefined)assert(Array.isArray(s.motionRefs)&&s.motionRefs.every(v=>typeof v.skill==='string'&&typeof v.id==='string'),'动效引用格式无效');
 }
 assert(end<=a.fps*600,'V1 单片最长十分钟');
 assert(typeof a.entry==='string'&&!a.entry.startsWith('/')&&!a.entry.split('/').includes('..')&&typeof a.compositionId==='string','缺少合法 Remotion 入口与 Composition ID');
 if(stage==='production')assert(a.scenes.every(s=>s.implementation?.engine==='remotion'&&typeof s.implementation.componentId==='string'),'缺少 Remotion 镜头实现');
 return a;
}
