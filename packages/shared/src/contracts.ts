import {createHash} from 'node:crypto';
import {existsSync,readFileSync} from 'node:fs';
import path from 'node:path';
export const stages=['plan','keyframes','storyboard','production','export'];
export function assert(ok,message){if(!ok)throw new Error(message)}
export const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
// CLI transcripts are incomplete, so missing read events cannot prove a Skill
// file was not opened. Keep the existence check and report read evidence without
// turning a best-effort observation into a workflow failure.
export function verifySkillSources({claimed,observed,roots}:{claimed:string[];observed?:string[];roots:string[]}){
 const norm=(value:string)=>value.replace(/\\/g,'/');
 const seen=new Set((observed||[]).map(norm));
 const missing:string[]=[];
 for(const source of claimed){
  const relative=norm(source).replace(/^\.?\//,'');
  const candidates=[...roots.map(root=>norm(path.join(root,relative))),norm(source)];
  const existing=candidates.find(candidate=>existsSync(candidate));
  assert(existing,`大纲列出的 Skill 资源不存在：${source}。请写实际读取的相对路径，如 references/cinematography.md`);
  // Bare filenames (SKILL.md) must match the resolved file, otherwise another
  // Skill's SKILL.md could satisfy the evidence check.
  const matched=[...seen].some(entry=>entry===norm(source)||entry===norm(existing)||(relative.includes('/')&&entry.endsWith('/'+relative)));
  if(!matched)missing.push(source);
 }
 if(!observed)return {existence:'passed',readEvidence:'未记录（该执行器不提供读取记录）'};
 if(missing.length)return {existence:'passed',readEvidence:`运行记录未能核实 ${missing.length} 项读取：${missing.join('、')}`};
 return {existence:'passed',readEvidence:`${claimed.length} 项全部在运行记录中找到`};
}
// The plan is the machine-checkable record of what the agent understood and
// decided before writing any animation. Human review happens on this record;
// the storyboard stage may not start until the user approves it.
export function validatePlan(plan){
 assert(plan&&(plan.schemaVersion===1||plan.schemaVersion===2),'方案 schemaVersion 必须为 1 或 2');
 assert(plan.understanding&&typeof plan.understanding.summary==='string'&&plan.understanding.summary.trim(),'方案必须包含素材理解摘要');
 if(plan.understanding.narrationAsset!==undefined)assert(typeof plan.understanding.narrationAsset==='string','narrationAsset 必须是字符串');
 assert(plan.style&&typeof plan.style.direction==='string'&&plan.style.direction.trim(),'方案必须包含视觉方向');
 assert(Array.isArray(plan.scenes)&&plan.scenes.length>0&&plan.scenes.length<=200,'方案必须包含镜头规划');
 const ids=new Set();
 for(const scene of plan.scenes){
  assert(typeof scene.id==='string'&&scene.id&&!ids.has(scene.id),'方案镜头 ID 缺失或重复');ids.add(scene.id);
  assert(typeof scene.purpose==='string'&&scene.purpose.trim(),'方案镜头缺少叙事目的：'+scene.id);
  assert(typeof scene.narration==='string','方案镜头缺少口播字段：'+scene.id);
  assert(typeof scene.visual==='string'&&scene.visual.trim(),'方案镜头缺少画面设计：'+scene.id);
  if(scene.durationSeconds!==undefined)assert(Number.isFinite(scene.durationSeconds)&&scene.durationSeconds>0,'方案镜头时长无效：'+scene.id);
  if(scene.motion!==undefined){assert(Array.isArray(scene.motion),'镜头的动效建议必须是数组：'+scene.id);for(const item of scene.motion)assert(['motion_recipe','remotion_graphic','native_editor','none'].includes(item?.kind),'镜头动效建议类型无效：'+scene.id)}
 }
 assert(Array.isArray(plan.skillSources)&&plan.skillSources.length>0,'方案必须列出实际读取的 Skill 资源');
 for(const source of plan.skillSources)assert(typeof source==='string'&&source.trim(),'Skill 资源条目必须是非空字符串');
 if(plan.openQuestions!==undefined)assert(Array.isArray(plan.openQuestions)&&plan.openQuestions.every(q=>typeof q==='string'),'openQuestions 必须是字符串数组');
 return plan;
}
// schemaVersion 2 is the creative plan: on top of the outline it must say, for
// every asset need, whether the material already exists, still has to be
// retrieved, has to be made, or cannot be satisfied at all. Each planning
// task validates its own structure without relying on another task's assets.
export function validateCreativePlan(plan){
 validatePlan(plan);
 assert(plan.schemaVersion===2,'创作方案 schemaVersion 必须为 2');
 assert(plan.assets&&Array.isArray(plan.assets.existing)&&plan.assets.existing.every(v=>typeof v==='string'),'创作方案必须列出已有素材');
 assert(Array.isArray(plan.assets.needs),'创作方案必须列出素材需求');
 const sceneIds=new Set(plan.scenes.map(s=>s.id));
 const needIds=new Set();
 for(const need of plan.assets.needs){
  assert(typeof need.id==='string'&&need.id&&!needIds.has(need.id),'素材需求 ID 缺失或重复');needIds.add(need.id);
  assert(['image','video','webpage','audio','graphic','document'].includes(need.kind),'素材需求类型无效：'+need.id);
  assert(typeof need.description==='string'&&need.description.trim(),'素材需求缺少具体描述：'+need.id);
  assert(typeof need.purpose==='string'&&need.purpose.trim(),'素材需求缺少用途：'+need.id);
  assert(Array.isArray(need.scenes)&&need.scenes.length>0,'素材需求必须关联镜头：'+need.id);
  for(const scene of need.scenes)assert(sceneIds.has(scene),'素材需求引用了不存在的镜头：'+need.id+' → '+scene);
  assert(['existing','to_retrieve','to_generate','to_animate','unavailable'].includes(need.status),'素材需求状态无效：'+need.id);
 }
 for(const scene of plan.scenes){
  for(const ref of scene.assetRefs||[])assert(typeof ref==='string'&&ref.trim(),'镜头素材引用 ID 格式无效：'+scene.id);
  for(const asset of scene.assets||[])assert(typeof asset==='string'&&asset.trim(),'镜头素材路径格式无效：'+scene.id);
 }
 if(plan.script!==undefined){
  assert(plan.script&&typeof plan.script==='object'&&!Array.isArray(plan.script),'创作方案 script 必须是对象');
  if(plan.script.source!==undefined)assert(typeof plan.script.source==='string','script.source 必须是字符串');
  if(plan.script.format!==undefined)assert(typeof plan.script.format==='string','script.format 必须是字符串');
  if(plan.script.text!==undefined)assert(typeof plan.script.text==='string','script.text 必须是字符串');
  if(plan.script.notes!==undefined)assert(typeof plan.script.notes==='string','script.notes 必须是字符串');
  if(plan.script.sentences!==undefined){
   assert(Array.isArray(plan.script.sentences),'script.sentences 必须是数组');
   for(const sentence of plan.script.sentences){
    assert(sentence&&typeof sentence.text==='string'&&sentence.text.trim(),'script.sentences 缺少文本');
    if(sentence.startSeconds!==undefined)assert(Number.isFinite(sentence.startSeconds)&&sentence.startSeconds>=0,'script 句子起始时间无效');
    if(sentence.endSeconds!==undefined)assert(Number.isFinite(sentence.endSeconds)&&sentence.endSeconds>=0,'script 句子结束时间无效');
    if(sentence.sceneId!==undefined)assert(typeof sentence.sceneId==='string','script 句子场景 ID 无效');
   }
  }
 }
 return plan;
}
// What the plan promised versus what actually exists on disk. This runs when
// planning finishes so PLAN_REVIEW never shows invented files as finished work.
export function checkPlanAssetReality(plan,{assetIds,dirs=[]}:{assetIds:string[];dirs:string[]}){
 const existing=new Set(assetIds),problems:string[]=[];
 for(const scene of plan.scenes){
  for(const asset of scene.assets||[]){
   const onDisk=dirs.some(dir=>existsSync(path.join(dir,asset)));
   if(!existing.has(asset)&&!onDisk)problems.push(`${scene.id} 引用的素材既不在素材清单也不在工作目录：${asset}`);
   if(onDisk&&!existing.has(asset))problems.push(`${scene.id} 引用了工作目录中未经分析的素材：${asset}`);
  }
 }
 return problems;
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
 if(s.assetRefs!==undefined)assert(Array.isArray(s.assetRefs)&&s.assetRefs.every(v=>typeof v==='string'&&v.trim()),'素材引用 ID 格式无效');
 if(s.assetRequests!==undefined)assert(Array.isArray(s.assetRequests)&&s.assetRequests.every(v=>['image','video'].includes(v.kind)&&typeof v.description==='string'&&v.description.trim()),'补充素材需求格式无效');
 if(s.motionRefs!==undefined)assert(Array.isArray(s.motionRefs)&&s.motionRefs.every(v=>(typeof v==='string'&&v.trim())||(v&&typeof v.skill==='string'&&typeof v.id==='string')),'动效引用格式无效；motionRefs 是卡片 ID 字符串或 {skill,id}');
 if(s.keyframes!==undefined){assert(Array.isArray(s.keyframes),'镜头关键帧必须是数组');for(const frame of s.keyframes){const p=typeof frame==='string'?frame:frame?.path;assert(typeof p==='string'&&p.trim()&&!p.startsWith('/')&&!p.split(/[\\/]/).includes('..'),'镜头关键帧路径无效')}}
 }
 assert(end<=a.fps*600,'V1 单片最长十分钟');
 if(a.entry!==undefined)assert(typeof a.entry==='string'&&!a.entry.startsWith('/')&&!a.entry.split('/').includes('..'),'无效 Remotion 入口路径');
 if(a.compositionId!==undefined)assert(typeof a.compositionId==='string'&&a.compositionId.length>0,'无效 Composition ID');
 // The renderer checks the actual project. Scene implementation labels are
 // optional metadata and must not reject an otherwise renderable AI output.
 return a;
}
// Version of a Skill directory that changes whenever its real content changes.
// mtime alone misses a re-copy; a re-packaged Skill keeps sizes but changes bytes.
export function skillFingerprint(root:string,files:string[]){
 const digest=createHash('sha256');
 for(const file of files.sort()){
  const full=path.join(root,file);
  try{digest.update(file).update('\0').update(readFileSync(full)).update('\0')}catch{digest.update(file).update('\0missing\0')}
 }
 return digest.digest('hex').slice(0,16);
}
