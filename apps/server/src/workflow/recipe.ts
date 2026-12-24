// 内置创作流程（素材创作）的节点模型、任务单与方案新鲜度判定。
// 只描述平台契约：不执行 Agent、不写文件以外的状态；运行时接线在 recipe-runtime.ts。
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {validateCreativePlan,validateScript} from '../../../../packages/shared/src/contracts.ts';
import {isScriptFirstProject} from '../../../../packages/shared/src/review.ts';
import type {StudioCheckInput} from '../../../../packages/shared/src/studio-check.ts';

export const RECIPE_ID='builtin-nodes';
export type RecipeNodeId='read-style'|'read-input'|'plan'|'keyframes'|'code'|'self-check'|'render'|'review'|'deliver';
export type RecipeNodeState='waiting'|'running'|'done'|'skipped'|'failed';
export type RecipeNode={id:RecipeNodeId;label:string;strength:'soft'|'hard'|'platform';state:RecipeNodeState;startedAt?:string;endedAt?:string;detail?:string;evidence?:string};
export type JobRecipe={id:typeof RECIPE_ID;steps:RecipeNode[]};

const labels:Record<RecipeNodeId,string>={'read-style':'读风格','read-input':'看素材',plan:'定方案',keyframes:'确认关键帧',code:'写作品','self-check':'自查',render:'渲染',review:'检查成片',deliver:'交付'};
const strengths:Record<RecipeNodeId,'soft'|'hard'|'platform'>={
 'read-style':'soft','read-input':'soft',plan:'hard',keyframes:'hard',code:'hard','self-check':'hard',render:'platform',review:'platform',deliver:'platform',
};
const STAGE_NODES:Record<string,RecipeNodeId[]>={
 plan:['read-style','read-input','plan'],
 'plan-update':['read-style','read-input','plan'],
 'draft-update':['read-style','read-input','plan'],
 keyframes:['read-input','keyframes'],
 production:['read-style','read-input','code','self-check','render','review','deliver'],
 'review-repair':['code','self-check','render','review','deliver'],
 'editor-apply':['code','self-check','render','review','deliver'],
 'audio-review':['code','self-check','render','review','deliver'],
 conversation:[],
};

export function recipeApplies(project:any):boolean{
 if(!project||project.recipe!==RECIPE_ID)return false;
 const skills=project.config?.creation?.skillIds;
 if(Array.isArray(skills)&&skills.length)return false;
 return project.preset==='chaipian-remake';
}

export function recipeMarkerFor(input:{presetId:string;hasCreationConfig:boolean;skillIds:string[]}):string|null{
 if(input.skillIds?.length)return null;
 if(input.presetId==='chaipian-remake')return RECIPE_ID;
 return null;
}

export function recipeStepsForStage(stage:string):RecipeNode[]{
 return (STAGE_NODES[stage]||[]).map(id=>({id,label:labels[id],strength:strengths[id],state:'waiting'}));
}

export function initRecipeJob(job:any,stage:string):void{
 job.recipe={id:RECIPE_ID,steps:recipeStepsForStage(stage)} satisfies JobRecipe;
}

export function advanceRecipeStep(job:any,id:RecipeNodeId,state:RecipeNodeState,at:string,detail?:string,evidence?:string):void{
 const steps=job?.recipe?.steps as RecipeNode[]|undefined;
 if(!steps)return;
 const index=steps.findIndex(step=>step.id===id);
 if(index<0)return;
 const node=steps[index];
 if(node.state==='done'&&state!=='done'){
  if(detail!==undefined)node.detail=detail;
  if(evidence!==undefined)node.evidence=evidence;
  return;
 }
 for(let i=0;i<index;i++){
  const earlier=steps[i];
  if(earlier.strength!=='soft')continue;
  if(earlier.state==='waiting'){earlier.state='skipped';earlier.detail='未单独执行'}
  else if(earlier.state==='running'){earlier.state='done';earlier.endedAt=at}
 }
 node.state=state;
 if(detail!==undefined)node.detail=detail;
 if(evidence!==undefined)node.evidence=evidence;
 if(state==='running'&&!node.startedAt)node.startedAt=at;
 if(state==='done'||state==='skipped'||state==='failed')node.endedAt=at;
}

export function finishRecipeJob(job:any,at:string):void{
 const steps=job?.recipe?.steps as RecipeNode[]|undefined;
 if(!steps)return;
 for(const step of steps){
  if(step.state==='waiting'){step.state='skipped';step.detail='未执行';step.endedAt=at}
  else if(step.state==='running'){step.state='done';step.endedAt=at;step.detail=step.detail||'本轮已结束'}
 }
}

export function failRecipeJob(job:any,error:string,at:string):void{
 const steps=job?.recipe?.steps as RecipeNode[]|undefined;
 if(!steps)return;
 for(const step of steps){
  if(step.state==='running'){step.state='failed';step.detail=error;step.endedAt=at}
  else if(step.state==='waiting'){step.state='skipped';step.detail='任务失败未执行';step.endedAt=at}
 }
}

const sha256=(value:string|Buffer)=>createHash('sha256').update(value).digest('hex');
const PLAN_FILES=['creative-plan.json','plan.json','skills_producer/context/creative-plan.json'];
const SCRIPT_FILE='creative-script.json';

/** Digest of the plan/script files present at job start. Changed digest means
 *  this job rewrote something; empty string means there was no plan file. */
export async function planBaselineDigest(cwd:string):Promise<string>{
 const entries:[string,string][]=[];
 for(const name of [...PLAN_FILES,SCRIPT_FILE]){
  try{const text=await readFile(path.join(cwd,...name.split('/')),'utf8');entries.push([name,sha256(text)])}catch{}
 }
 return entries.length?JSON.stringify(entries):'';
}

const hasScriptContent=(script:any)=>Boolean(Array.isArray(script?.paragraphs)&&script.paragraphs.length||Array.isArray(script?.sentences)&&script.sentences.length||String(script?.text||'').trim());

export async function planOutputFresh({cwd,baseline,explicitApproval,scriptFirst}:{cwd:string;baseline?:string;explicitApproval:boolean;scriptFirst:boolean}):Promise<{ok:boolean;file?:string;reason?:string;fallback?:boolean}>{
 const order=scriptFirst?[SCRIPT_FILE,...PLAN_FILES]:[...PLAN_FILES,SCRIPT_FILE];
 let invalid=false,empty=false,unchanged=false;
 let baselineMap:Record<string,string>={};
 try{for(const [name,hash] of JSON.parse(baseline||'[]'))if(typeof name==='string'&&typeof hash==='string')baselineMap[name]=hash}catch{}
 for(const name of order){
  let text:string;
  try{text=await readFile(path.join(cwd,...name.split('/')),'utf8')}catch{continue}
  let parsed:any;
  try{
   parsed=JSON.parse(text);
   if(name===SCRIPT_FILE){validateScript(parsed);if(!hasScriptContent(parsed)){empty=true;continue}}
   else{validateCreativePlan(parsed);const summary=String(parsed?.understanding?.summary||'').trim();const hasScript=Boolean(parsed?.script&&hasScriptContent(parsed.script));if(!Array.isArray(parsed?.scenes)||(!parsed.scenes.length&&!hasScript&&!summary)){empty=true;continue}}
  }catch{invalid=true;continue}
  const changed=baselineMap[name]!==sha256(text);
  if(!changed&&!explicitApproval){unchanged=true;continue}
  return {ok:true,file:name,...(changed?{}:{reason:'explicit-approval'})};
 }
 return {ok:false,reason:unchanged?'unchanged':invalid?'invalid':empty?'empty':'missing'};
}

export function buildStudioCheckInput(project:any,prepared:any,stage:string):StudioCheckInput{
 const cards=Array.isArray(prepared?.motionLibrary?.cards)?prepared.motionLibrary.cards:[];
 return {
  stage,
  aspect:project?.aspect||'16:9',
  scriptFirst:isScriptFirstProject(project),
  motionCardIds:cards.map((card:any)=>String(card?.id)).filter(Boolean),
  assetPaths:(project?.assets||[]).map((asset:any)=>String(asset?.relativePath||'')).filter(Boolean),
 };
}

const frameSize=(aspect:string)=>aspect==='9:16'?{width:1080,height:1920}:aspect==='1:1'?{width:1080,height:1080}:{width:1920,height:1080};

const SCRIPT_LIKE=/[.](srt|vtt|md|markdown|txt|docx?|rtf)$/i;
/** 用户已上传的脚本/字幕/文稿（或项目里已有脚本）：方案阶段应沿用原文先讨论，而不是重写。 */
export function userProvidedScriptAssets(project:any):any[]{
 const assets=Array.isArray(project?.assetManifest?.assets)?project.assetManifest.assets:[];
 return assets.filter((asset:any)=>{
  const kind=String(asset?.kind||asset?.type||'').toLowerCase();
  const relative=String(asset?.relativePath||'');
  return ['subtitle','document','text','script'].includes(kind)||SCRIPT_LIKE.test(relative);
 });
}
export function hasUserProvidedScript(project:any):boolean{
 const script=project?.script;
 const hasScript=Boolean((Array.isArray(script?.paragraphs)&&script.paragraphs.length)||String(script?.text||'').trim());
 return hasScript||userProvidedScriptAssets(project).length>0;
}

export function buildRecipeBrief(project:any,prepared:any):string{
 const aspect=project?.aspect||'16:9';
 const {width,height}=frameSize(aspect);
 const lines:string[]=[
  `# ${project?.title||'未命名项目'} · 制作任务单`,
  '',
  '- 模式：素材创作',
  `- 创作要求：${String(project?.brief||'').trim()||'（未填写）'}`,
  `- 画幅：${aspect}（${width}×${height}），帧率 30`,
  '- 时长：按内容定（由方案记录并说明）；用户的创作要求里写了时长时以用户要求为准',
 ];
 const style=project?.template?.style;
 if(style){
  const styleDir=prepared?.styleContext?.dir||'skills_producer/context/style';
  lines.push(`- 风格：${[style.nameCn,style.name,style.category].filter(Boolean).join(' · ')||'已选择风格'}；风格摘要规则在 ${styleDir}（不复制原 STYLE.md，按摘要与已有 styleGuidance 参考）`);
 }else lines.push('- 风格：未指定风格（不用风格），按用户要求与素材设计');
 lines.push('', '## 素材（只读，位于 public/assets/）', '');
 const manifestAssets=Array.isArray(project?.assetManifest?.assets)?project.assetManifest.assets:[];
 const listed=(project?.assets||[]).map((asset:any)=>asset.relativePath).filter(Boolean);
 const assetRows=manifestAssets.length?manifestAssets:(listed.map((relativePath:string)=>({relativePath})));
 if(!assetRows.length)lines.push('- 没有用户素材');
 for(const asset of assetRows){
  const parts=[asset.kind||asset.type||''];
  if(Number.isFinite(Number(asset.duration)))parts.push(`时长 ${asset.duration} 秒`);
  if(asset.width&&asset.height)parts.push(`${asset.width}×${asset.height}`);
  if(asset.fps)parts.push(`${asset.fps} fps`);
  if(asset.hasAudio!==undefined)parts.push(asset.hasAudio?'有音轨':'无音轨');
  if(asset.source)parts.push(`来源 ${asset.source}`);
  if(asset.license?.status)parts.push(`授权 ${asset.license.status}${asset.license.note?`（${asset.license.note}）`:''}`);
  lines.push(`- ${asset.relativePath}${parts.filter(Boolean).length?'：'+parts.filter(Boolean).join('，'):''}`);
 }
 const scriptAssets=userProvidedScriptAssets(project);
 if(scriptAssets.length){
  lines.push('', '## 用户已提供的脚本 / 文稿', '', '- 用户已经上传脚本、字幕或文稿：默认直接沿用原文与真实时间，不要重写或重新创作一份脚本。', '- 方案阶段只整理画面与节奏，并在对话里问用户是否需要修改（哪一段、改口播还是改画面/节奏）；用户没有要求就不要改写口播。', ...scriptAssets.slice(0,8).map((asset:any)=>`- ${asset.relativePath}`));
 }
 const paragraphs=Array.isArray(project?.script?.paragraphs)?project.script.paragraphs:[];
 const narrated=paragraphs.filter((item:any)=>String(item?.narration||'').trim());
 if(narrated.length){
  lines.push('', '## 已有口播 / 字幕', '', '- 以下内容来自已有录音或字幕：真实时间保持原文，不得把拟写口播称为逐字稿；默认不重写，是否需要修改由用户决定。');
  for(const item of narrated.slice(0,6))lines.push(`- ${item.startSeconds??'?'}–${item.endSeconds??'?'} 秒：${String(item.narration).replace(/\s+/g,' ').slice(0,80)}`);
 }
 if(project?.referenceBreakdown||project?.referenceSource)lines.push('', '## 参考材料', '', '- 参考材料只借鉴做法与节奏，不进入成片。');
 const skills=(prepared?.skillManifest||[]).filter((skill:any)=>skill?.root);
 if(skills.length)lines.push('', '## 外部 Skill 入口', '', ...skills.map((skill:any)=>`- ${path.join(skill.root,'SKILL.md')}`));
 const cards=Array.isArray(prepared?.motionLibrary?.cards)?prepared.motionLibrary.cards:[];
 lines.push('', '## 平台工具', '',
  '- 报告进度：`node skills_producer/context/studio.mjs progress <节点> [说明]`（写入 progress.json，仅记录当前任务进度；可用节点：read-style 读风格、read-input 看素材、plan 定方案、code 写作品、self-check 自查）',
  '- 自查：`node skills_producer/context/studio.mjs check`（读取 check-input.json，写入 check-report.json；检查项目入口、索引路径、timeline/storyboard 结构、未知动效组件/卡片、缺素材、字幕时间等）',
  '- check-input.json 是平台写好的检查输入快照；check-report.json 的 sourceDigest 必须对应当前工程（平台会用同一实现复跑，摘要不含 skills_producer/context/ 等平台目录）',
  `- 可用动效卡 ID：${cards.length?cards.map((card:any)=>card?.id).filter(Boolean).join('、'):'无（仅使用共享时间轴已注册组件）'}`);
 lines.push('', '## 节点与产出要求', '',
  '- 自己做完：制作轮不要向用户提问，拿不准的按合理默认决定并写进 REPORT.md；只有方案阶段允许向用户确认方向。',
  '- 方案：写出通过校验的 creative-plan.json 或 creative-script.json（二选一），里面带导演脚本 script.paragraphs（段落标题、口播、画面与动作、节奏）；如果用户已上传脚本/字幕/文稿，直接沿用原文写入并在对话中确认是否需要修改，不要重写；回复用户时用 Markdown 表格展示，先讨论后确认，只回复摘要不算方案。',
  '- 作品：登记可识别的真实入口（如 studio-artifacts.json 指向的真实文件，或可自动发现的 storyboard.json / timeline.json / 原生工程）。',
  '- 自查：完成作品后运行 `studio.mjs check`，修到 0 error 并保留 check-report.json；改了源码后必须重新运行 check，结束前不要让源文件比 check-report.json 更新；不代替平台渲染或导出。',
  '- 节奏：一轮做完，目标 10 分钟内；作品可播放、音轨就绪且 check 0 error 后立即结束本轮，不要写临时 Puppeteer/截图脚本、逐帧巡检、逐像素调样式或为打磨反复返工；画面与声音细节交给审片台由用户审阅，平台会真实渲染整片并记录机检提示后直接进入审片。',
  '- 报告：写 REPORT.md，把用户的每条要求逐行对照，写做到没有、怎么做到及已知问题；平台会在渲染后做真实机检，有问题会再让 Agent 修一轮。',
  '- 审批由用户完成；平台会写 agent 总结消息。');
 return lines.join('\n')+'\n';
}
