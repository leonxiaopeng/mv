import {readFile,writeFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import path from 'node:path';
import {relativeAssetPath} from '../../../../packages/shared/src/assets.ts';
import {planContract,normalizeAgentEffort} from '../../../../packages/shared/src/contracts.ts';
import {contextPath,ensureContextDir} from './context.ts';
import {compactAgentManifest,compactMessages,interactionAnswerLabels,assetFinderPath,pageCapturePath,sfxSourcePath,_stylePromptMeta} from './agent-view.ts';
import {prepareSoundTools} from '../skills/sound-tools.ts';
import {prepareProjectReference} from '../breakdown/study.ts';
import {hasReferenceBreakdown} from '../breakdown/reference.ts';
import {injectStyleContext} from '../styles/library.ts';
import {writeMotionRegistry} from '../artifacts/motion-registry.ts';
import {motionLibraryFor} from './motion-cards.ts';
import {libraryIndexPath} from '../library/cache.ts';
import {assetManifestFor} from '../assets/manifest.ts';
import {sourceDiscipline} from './prompts.ts';
import {referenceBreakdownNote} from '../breakdown/reference.ts';
import {materialReferenceNote} from '../breakdown/study.ts';
import {styleLibraryNote} from '../styles/library.ts';
import {interactionProtocol} from '../skills/shared-tools.ts';
import {hasRecordedNarration} from './script.ts';


// Single context preparation shared by every creative entry (plan, production,
// revision, conversation, review repair). It only injects what the task can
// use; optional Skills, references, scripts or plans never block creation.


export function effectiveCreationConfig(project:any,stage?:string):any{
 const creation=project?.config?.creation;
 if(creation&&typeof creation==='object'&&!project.config?.legacyStageOverrides)return {
  agent:creation.agent||Object.keys(project?.config?.agents||{})[0],
  model:creation.model||null,
  effort:normalizeAgentEffort(creation.effort??null),
  artifact:creation.artifact||'talkcraft-artifacts',
  skillIds:Array.isArray(creation.skillIds)?creation.skillIds:(creation.skillIds?[String(creation.skillIds)]:[]),
  renderTarget:creation.renderTarget||null,
 };
 const stageKey=stage==='conversation'||stage==='draft-update'||stage==='plan-update'?'plan':stage==='review-repair'||stage==='editor-apply'||stage==='audio-review'?'production':stage;
 const legacy={...(creation||{}),...(project?.config?.[stageKey||'production']||project?.config?.production||project?.config?.plan||project?.config?.storyboard||{})};
 return {
  agent:legacy.agent||Object.keys(project?.config?.agents||{})[0],
  model:legacy.model||null,
  effort:normalizeAgentEffort(legacy.effort??null),
  artifact:legacy.artifact||'talkcraft-artifacts',
  skillIds:legacy.skill?[legacy.skill]:(Array.isArray(legacy.skillIds)?legacy.skillIds:[]),
  renderTarget:project?.template?.renderTarget||legacy.renderTarget||null,
 };
}

export function resolveAgent(ctx:any,project:any,stage?:string,agentOverride?:string){
 const config=effectiveCreationConfig(project,stage);
 if(agentOverride)config.agent=agentOverride;
 const agent=ctx.agents[config.agent]||(!config.agent?Object.values(ctx.agents||{})[0]:null);
 if(!agent)throw new Error('未配置可用的执行器：'+(config.agent||'（空）'));
 return {config,agent};
}

// Keep compatibility filenames while avoiding repeated writes for unchanged
// decisions and identical local helper scripts.
async function writeChanged(file:string,value:string|Buffer){
 const bytes=Buffer.isBuffer(value)?value:Buffer.from(value);
 if(!(await readFile(file).catch(()=>null))?.equals(bytes))await writeFile(file,bytes);
}
export async function prepareCreativeContext({ctx,project,job,cwd,onLog=()=>{}}:{ctx:any;project:any;job:any;cwd:string;projectDir:string;onLog?:(text:string)=>void;intent?:string;extra?:any}){
 const {config,agent}=resolveAgent(ctx,project,job.reviewStage||job.stage,job.reviewAgent);
 const skillIds=config.skillIds||[];
 const primarySkill=skillIds[0]?ctx.skills?.[skillIds[0]]:null;
 const secondarySkills=skillIds.slice(1).map((id:string)=>ctx.skills?.[id]).filter(Boolean);
 await ensureContextDir(cwd);
 // Deterministic, incremental asset manifest. Media probing is cached by file
 // fingerprint; a failed optional probe never blocks the Agent start.
 project.assetManifest=await assetManifestFor(project);
 if(project.assetsDirty)delete project.assetsDirty;
 await ctx.prepareAgentAssets(project,cwd);
 // Optional Skills: fail clearly for a missing explicitly-selected Skill.
 const missingSkills=skillIds.filter((id:string)=>!ctx.skills?.[id]);
 if(missingSkills.length)throw new Error('所选 Skill 不可用：'+missingSkills.join('、')+'；请在项目设置中移除或替换后重试');
 // Reference material (breakdown snapshot, uploaded reference video) is
 // cached by source fingerprint; absent reference means no reference dir.
 let reference:any=null;
 if(hasReferenceBreakdown(project.referenceBreakdown)||project.referenceSource?.id){
  try{reference=await prepareProjectReference({project,cwd,breakdown:ctx.breakdown,onLog})}
  catch(error:any){onLog(`\n[参考材料] 准备失败（不阻塞创作）：${error.message}\n`)}
 }
 const styleContext=await injectStyleContext(cwd,project.template?.style).catch(()=>null);
 // Approved plan/script/board are provided only when they exist.
 if(project.revisions?.plan?.plan)await writeChanged(contextPath(cwd,'approved-plan.json'),JSON.stringify(planContract(project.revisions.plan.plan),null,2)).catch(()=>{});
 if(project.script)await writeChanged(path.join(cwd,'creative-script.json'),JSON.stringify(project.script,null,2)).catch(()=>{});
 const board=project.revisions?.storyboard?.artifact||project.revisions?.keyframes?.artifact;
 if(board)await writeChanged(contextPath(cwd,'approved-storyboard.json'),JSON.stringify(board,null,2)).catch(()=>{});
 if(project.assetManifest)await ctx.writeAgentManifest(cwd,project.assetManifest);
 // Read-only helper scripts are referenced in place rather than copied unless
 // a Skill expects project-relative paths; we keep tiny copies for compatibility.
 for(const file of [assetFinderPath,pageCapturePath])try{await writeChanged(contextPath(cwd,path.basename(file)),await readFile(file))}catch{}
 await writeChanged(contextPath(cwd,'asset-finder.json'),JSON.stringify({prefix:project.sourceFolder||''},null,2)).catch(()=>{});
 const skillManifest:any[]=[];let hasSfxSource=false;
 for(const id of skillIds){
  const adapter=ctx.skills[id],manifest=typeof adapter.describe==='function'?await adapter.describe():null;
  const root=manifest?.root||adapter.root||(typeof adapter.locate==='function'?await adapter.locate().catch(()=>null):null)||(typeof adapter.readDirs==='function'?(await adapter.readDirs().catch(()=>[]))[0]:null);
  skillManifest.push({id,version:manifest?.version||null,fingerprint:manifest?.fingerprint||null,root:root||null,license:manifest?.license||null});
  if(root&&existsSync(sfxSourcePath(root)))try{await writeChanged(contextPath(cwd,'sfx-source.py'),await readFile(sfxSourcePath(root)));hasSfxSource=true}catch{}
 }
 const libraryIndex=ctx.library&&existsSync(libraryIndexPath(ctx.library.root))?libraryIndexPath(ctx.library.root):null;
 const soundDirs=await prepareSoundTools(cwd,undefined,libraryIndex).catch(()=>[]);
 let motionLibrary:any={skill:null,cards:[],labels:{}};
 try{motionLibrary=await motionLibraryFor(project,ctx.skills)}catch{}
 let motionRoot:string|null=null;
 if(motionLibrary.skill){const adapter=ctx.skills[motionLibrary.skill];motionRoot=typeof adapter?.locate==='function'?await adapter.locate().catch(()=>null):(typeof adapter?.root==='string'?adapter.root:null)}
 if(motionLibrary.skill||existsSync(contextPath(cwd,'motion-registry.json')))await writeMotionRegistry(cwd,{skillId:motionLibrary.skill,cards:motionLibrary.cards,root:motionRoot}).catch(()=>{});
 let caseReferences:any[]=[];
 if(ctx.library&&project.creativeReferences?.caseIds?.length&&typeof ctx.library.caseReferences==='function'){
  try{const refs=await ctx.library.caseReferences(project.creativeReferences.caseIds);caseReferences=refs.filter((entry:any)=>entry.available).map((entry:any)=>({...entry,preferences:(entry.preferences||[]).filter((pref:string)=>project.creativeReferences?.preferences?.includes(pref))}));for(const ref of refs.filter((entry:any)=>!entry.available))onLog('\n[案例参考] '+(ref.warning||'案例文件不可用')+'\n')}catch(error:any){onLog('\n[案例参考] '+error.message+'\n')}
 }
 const decisions=ctx.store.interactions(project.id).filter((item:any)=>item.status==='answered').map((item:any)=>({question:item.question,answer:item.answer,stage:item.stage}));
 if(decisions.length)await writeChanged(contextPath(cwd,'user-decisions.json'),JSON.stringify(decisions,null,2));
 const supplies=Array.isArray(project.assetSupplies)?project.assetSupplies:[];
 if(supplies.length)await writeChanged(contextPath(cwd,'content-facts.json'),JSON.stringify(supplies.map((item:any)=>({id:item.id,needId:item.needId,needDescription:item.needDescription,scenes:item.scenes||[],text:item.text||'',urls:item.urls||[],note:item.note||'',at:item.at})),null,2)).catch(()=>{});
 return {config,agent,primarySkill,secondarySkills,skillIds,soundDirs,styleContext,motionLibrary,motionRoot,skillManifest,reference,caseReferences,libraryIndex,hasSfxSource};
}

/** Build the persisted task.json + prompt facts. The prompt is short and only
 *  points to the real resources present in this project. */
export async function writeTaskContext({ctx,project,job,cwd,prepared,extra={},intent='create'}:{ctx:any;project:any;job:any;cwd:string;prepared:any;extra?:any;intent?:string}){
 const {config,skillIds}=prepared;
 const skillManifest=prepared.skillManifest||[];
 const board=project.revisions?.storyboard?.artifact||project.revisions?.keyframes?.artifact||null;
 const resumable=Boolean(job.sessionId);
 const messages=resumable?[]:compactMessages(ctx.store.messages(project.id),4,600);
 const answered=ctx.store.interactions(project.id).filter((item:any)=>item.status==='answered'&&(!resumable||item.interactionId===job.interactionAnswer?.interactionId)).map((item:any)=>({stage:item.stage,type:item.type,question:item.question,options:item.options||[],questions:item.questions||null,answer:item.answer,answerLabels:interactionAnswerLabels(item,item.answer)})).slice(-8);
 const completionFeedback=job.feedbackItem?[job.feedbackItem]:Array.isArray(job.feedback)&&job.feedback.length?job.feedback:[];
 const task:any={
  id:job.id,stage:extra.stage||job.stage,intent,projectId:project.id,projectTitle:project.title,
  currentWork:{stage:project.agentSession?.stage||null,summary:resumable?undefined:compactMessages(ctx.store.messages(project.id).filter((message:any)=>message.role==='assistant'),1,1600),entry:project.revisions?.production?.artifactManifest?.entry||project.revisions?.plan?.artifactManifest?.entry||null},
  brief:project.brief,aspect:project.aspect,preset:project.preset||null,creationMode:project.creationMode||null,
  model:config.model,effort:config.effort||null,agent:config.agent,
  skillIds,skillManifest,
  assets:(project.assets||[]).map(relativeAssetPath),
  assetManifest:compactAgentManifest(project.assetManifest),
  styleReferences:(project.styleReferences||[]).map((reference:any)=>({name:reference.name,path:'public/assets/'+reference.relativePath})),
  template:project.template||null,renderTarget:config.renderTarget||project.template?.renderTarget||null,
  sourceFolder:project.sourceFolder||null,
  referenceSource:project.referenceSource||null,
  referenceBreakdown:hasReferenceBreakdown(project.referenceBreakdown)?project.referenceBreakdown.meta:null,
  approvedPlan:project.revisions?.plan?.plan||null,
  script:project.script||null,
  conversation:messages,answeredInteractions:answered,
  selectedCases:prepared.caseReferences||[],creativePreferences:project.creativeReferences?.preferences||[],libraryIndex:prepared.libraryIndex||null,
  scriptParagraph:job.scriptParagraph||null,
  ...(extra.targetParagraph?{targetParagraph:extra.targetParagraph,targetInstruction:extra.targetInstruction||''}:{}),
  feedback:completionFeedback.length?completionFeedback:(job.sceneId?project.feedback.filter((entry:any)=>entry.sceneId===job.sceneId).slice(-1):job.intent==='revision'||job.stage==='plan'||job.repairOnly?(project.feedback||[]).slice(-1):[]),
  ...(['storyboard','production'].includes(String(job.stage))?{repairOnly:Boolean(job.repairOnly)}:{}),
  approvedStoryboard:job.sceneId&&board?{...board,scenes:(board.scenes||[]).filter((scene:any)=>scene.id===job.sceneId)}:board,
  ...(job.sceneId||extra.sceneId?{sceneId:job.sceneId||extra.sceneId}:{}),
  targetSceneId:job.targetSceneId||null,
  interactionAnswer:job.interactionAnswer||extra.interactionAnswer||null,
  sessionId:job.sessionId||null,
  libraryRoot:ctx.library?.root||null,
  mixManifest:job.mixManifest||null,
  reviewNote:extra.note||null, note:extra.note||null,
  workbench:extra.workbench||null,
 };
 const contextFile='skills_producer/context/task.json';
 await writeFile(contextPath(cwd,'task.json'),JSON.stringify({...task,assets:resumable||job.sceneId?undefined:task.assets,assetManifest:undefined,assetManifestFile:'skills_producer/context/asset-manifest.json',resourcePaths:contextResources(project,cwd,prepared),approvedStoryboard:undefined,script:undefined,approvedPlan:project.revisions?.plan?.plan?contextRelPlan():null,approvedStoryboardFile:board?'skills_producer/context/approved-storyboard.json':null,scriptFile:project.script?'creative-script.json':null,contextFile},null,2));
 return {task,contextFile};
}
const contextRelPlan=()=> 'skills_producer/context/approved-plan.json';

function contextResources(project:any,cwd:string,prepared:any){
 const files=['user-decisions.json','asset-manifest.json','motion-registry.json','sound-tools.json','asset-finder.mjs','page-capture.mjs',
  ...(project.revisions?.plan?.plan?['approved-plan.json']:[]),
  ...(project.revisions?.storyboard?.artifact||project.revisions?.keyframes?.artifact?['approved-storyboard.json']:[]),
  ...(project.assetSupplies?.length?['content-facts.json']:[]),
  ...(prepared.hasSfxSource?['sfx-source.py']:[]),
  ...(project.template?.style&&prepared.styleContext?['style']:[]),
  ...(project.referenceSource&&prepared.reference?['reference']:[]),
  ...(hasReferenceBreakdown(project.referenceBreakdown)?['reference-breakdown']:[])];
 return ['public/assets/',...files.filter(name=>existsSync(contextPath(cwd,name))).map(name=>'skills_producer/context/'+name),...(prepared.libraryIndex?[prepared.libraryIndex]:[])];
}

export async function buildCreativePrompt({ctx,project,job,cwd,prepared,task,contextFile,resumable=false}:{ctx:any;project:any;job:any;cwd:string;prepared:any;task:any;contextFile:string;resumable?:boolean;extra?:any}){
 const {primarySkill,styleContext,secondarySkills}=prepared;
 const skillManifest=task.skillManifest?.[0];
 let skillRoot=skillManifest?.root||null;
 if(!skillRoot&&primarySkill){
  if(typeof primarySkill.locate==='function'){try{skillRoot=await primarySkill.locate()}catch{}}
  else if(typeof primarySkill.root==='string')skillRoot=primarySkill.root;
  if(!skillRoot&&typeof primarySkill.readDirs==='function'){try{skillRoot=(await primarySkill.readDirs())[0]||null}catch{}}
 }
 const skillEntry=primarySkill&&skillRoot?path.join(skillRoot,'SKILL.md'):null;
 const hasSkill=Boolean(primarySkill);
 const target=task.renderTarget||null;
 const available=contextResources(project,cwd,prepared);
 if(prepared.caseReferences?.length)available.push('task.json 的 selectedCases（仅用户选定的已核验参考案例）');
 if(project.script)available.push('creative-script.json（现有脚本）');
 let referenceNote='没有参考材料；直接使用用户素材与需求创作。';
 if(project.referenceSource||project.referenceBreakdown){
  referenceNote=(hasReferenceBreakdown(project.referenceBreakdown)?referenceBreakdownNote(project.referenceBreakdown):materialReferenceNote(project)).trim()||'参考材料只供研究，原片画面、文字与声音不进入成片。';
 }
 const styleMeta=project.template?.style?{...project.template.style,..._stylePromptMeta(project.template.style,styleContext)}:null;
 const styleNote=styleLibraryNote(styleMeta);
 const feedback=Array.isArray(task.feedback)&&task.feedback.length?`\n本轮修改请求：\n${task.feedback.map((entry:any)=>`- ${entry.sceneId?`镜头 ${entry.sceneId}：`:''}${entry.text||''}${entry.visualNotes?`（${entry.visualNotes}）`:entry.notes?`（${entry.notes}）`:''}`).join('\n')}`:'';
 const intent=task.intent||(task.sceneId||task.repairOnly?'revision':['draft-update','plan-update','review-repair','editor-apply'].includes(task.stage)?'revision':task.stage==='keyframes'?'production':task.stage||'create');
 const latestUserMessage=(ctx.store?.messages?.(project.id)||[]).filter((message:any)=>message.role==='user').at(-1)?.text||'';
 const latestUserNote=intent==='conversation'&&latestUserMessage?`\n最新用户消息：${latestUserMessage}`:'';
 const answered=Array.isArray(task.answeredInteractions)&&task.answeredInteractions.length?`\n已由用户回答的问题：${JSON.stringify(task.answeredInteractions.map(({question,answer,answerLabels}:any)=>({question,answer,answerLabels})))}。按用户授权结合当前素材与 Skill 规则自行推进。`:'';
 const recordedNote=project.script&&hasRecordedNarration(project,project.script)?'\n已有录音或字幕的真实口播内容及时间来自原素材，由平台锁定保留。':'';
 const scopeLine=intent==='plan'||intent==='create'
  ? '当前授权：理解素材与需求，提交可审核的创作方案，说明内容、预计时长和待确认决定。仅当用户要求或实际确认需要时制作短样片，并标明它覆盖的片段与整片尚待完成的内容。完整视频制作在方案获批后进行。'
  : intent==='production'
   ? task.stage==='keyframes'?'当前授权：按已批准范围完成当前历史关键帧确认，不进入后续未授权制作。':'当前授权：从现有工程继续，按已批准方案补齐尚未完成的内容；已有完整作品时仅核验并复用，交付可播放的完整预览供用户审核成片；未获成片批准前不执行高清导出。'
   : intent==='storyboard'?'当前授权：按已批准范围完成分镜或首镜样片供审核，不进入未获授权的整片制作。'
   : intent==='revision'
    ? '当前授权：只处理本轮用户反馈涉及的修改；保存并保持其他已确认内容不变，完成后交付新的可播放版本供用户复核。'
    : intent==='conversation'
     ? '当前授权：按用户最新消息协作修改当前作品或讨论；普通对话不要求重新制作，涉及作品修改时交付新版本供复核。'
     : intent==='audio-review'
      ? '当前授权：成片后的可选音频校准。平台已从当前成片抽出实际混音（task.json 的 mixManifest）；使用可用声音工具检查并修正，必要时更新声音或画面，平台会重新合成并再次提供混音。'
      : '当前授权：按用户要求继续创作。';
 const sceneNote=task.sceneId?`本次重点镜头：${task.sceneId}。${task.reviewNote?.scope==='global'?'按用户授权处理同类问题。':'保持其他镜头不变。'}\n`:'';
 const tp=task.targetParagraph||task.scriptParagraph;
 const scriptEdit=tp?`\n【单段修改任务】用户要求只修改创作脚本 ${tp.label||('段落 '+(Number(tp.index)+1))}：${task.targetInstruction||tp.instruction||''}。平台只会采纳 paragraphs[${Number(tp.index)}] 这一段的改动；真实口播原文及时间来自原素材。\n`:'';
 const workbenchNote=task.workbench?`工作台修改摘要：skills_producer/context/workbench-changes.json；按用户手动修改应用回工程源码，不重新设计结构。\n`:'';
 const reviewNote=task.reviewNote?`审片意见 ${task.reviewNote.id}（镜头 ${task.reviewNote.sceneId}）：${task.reviewNote.text||'用户圈注'}。${task.reviewNote.scope==='global'?'其他镜头同类问题一并修改，保持镜头数量、顺序与时长。':'只改该镜头，其他镜头保持原样。'} 附图：${(task.reviewNote.images||[]).join('、')||'无'}。\n`:'';
 const targetLines:string[]=[];
 targetLines.push('可用资源（按真实路径引用）：\n- '+available.filter(Boolean).join('\n- '));
 targetLines.push('作品登记方式（可选，能自动识别时无需额外文件）：如平台需要明确入口或引擎参数，可写 studio-artifacts.json 指向真实入口；没有分镜/脚本/计划等辅助文件也可以交付可播放作品。');
 if(target==='nmt')targetLines.push('当前渲染目标为 NMT HTML：提供确定性的 HTML 入口（window.ready Promise、window.renderAt(t 秒)，依赖在入口/依赖链中真实存在且使用工程内相对路径）；普通实时 HTML 可直接浏览器播放。渲染器每帧截图一次，不依赖外部链接。');
 if(target==='native')targetLines.push('当前渲染目标为原生 Remotion 工程：提供真实 composition 入口与可构建工程；预览可复用已有 MP4。');
 if(target==='timeline')targetLines.push('当前渲染目标为时间线工程：登记真实时间线及实际媒体依赖。');
 if(target==='comp')targetLines.push('当前渲染目标为单文件 HTML 合成：提供 comp 入口（window.__seek 或原生 render.py 协议）与音轨；原生脚本断言与采样由平台按需执行。');
 targetLines.push('平台阶段边界：只在当前项目工作目录写入；平台控制代码、数据库、审批记录和工具安装目录只读。平台登记实际可播放作品，审批由用户完成；不强制固定产物格式。');
 const toolsNote='验证当前视频的画面、声音、时长和播放效果；平台仓库的构建、测试和开发排障不属于视频制作任务。共享运行时通过 STUDIO_RUNTIME_MODULES / NODE_PATH 提供，浏览器通过 CHROME_PATH 提供。未执行的检查如实记录为未检查。';
 const resumeErrorNote=job.resumeFromJobId&&job.resumeError?`上次任务错误：${job.resumeError}。已有文件保留，请从当前文件和进度继续。`:'';
 const baseParts=[
  scopeLine,latestUserNote,resumeErrorNote,answered,recordedNote,
  `用户需求：${project.brief}`,
  `参考材料：${referenceNote}`,
  styleNote,
  sceneNote+scriptEdit+workbenchNote+reviewNote+feedback,
  targetLines.join('\n'),
  toolsNote,
  interactionProtocol,
  sourceDiscipline,
  `任务上下文：${contextFile}（包含已确认决定、素材清单与可用资源${project.template?.style?`，整片风格参考 ${project.template.style.styleId}`:''}）。`,
 ].filter(Boolean);
 const freshIntro=hasSkill?[
  `Skill 入口：${skillEntry||'（由所选 Skill 适配器定位）'}。请先阅读 SKILL.md，按 Skill 的原生方法、工具、目录与验收规则推进；其他 Skill 只作参考。`,
  secondarySkills.length?`其他可选参考 Skill：${(task.skillManifest||[]).slice(1).map((item:any)=>item.root?path.join(item.root,'SKILL.md'):item.id).join('、')}`:'',
  project.creationMode?`用户选择的创作模式：${project.creationMode}${project.creationModeNotice?`（${project.creationModeNotice}）`:''}`:'',
 ].filter(Boolean).join('\n'):'平台只提供工作目录、素材、可用资源和执行环境；按用户需求自主选择创作方法。';
 const prompt=(resumable?[
  '继续当前项目会话，沿用已读规范、工程文件与已确认决定，只补充本轮新增信息。局部修改优先读取目标镜头及其直接依赖，其他资料按需读取。',
  scopeLine,toolsNote,targetLines.find(line=>line.startsWith('当前渲染目标')),latestUserNote,resumeErrorNote,answered,recordedNote,sceneNote+scriptEdit+workbenchNote+reviewNote+feedback,
  job.interactionAnswer?'本轮用户回答：'+JSON.stringify(job.interactionAnswer):'',
  `已确认事实及本轮资源：${contextFile}`,sourceDiscipline,
  '平台阶段边界：只写当前项目工作目录；平台控制代码、数据库、审批记录和工具安装目录只读。',
  interactionProtocol,
 ]:[
  freshIntro,'方案、分镜与脚本为可选 script（不是必交付物），如需维护可用 creative-plan.json 或 creative-script.json，并保留 Skill 原生字段。',
  ...baseParts,
 ]).filter(Boolean).join('\n');
 return prompt;
}
