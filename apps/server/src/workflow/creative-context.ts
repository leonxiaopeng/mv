import {isScriptFirstProject} from '../../../../packages/shared/src/review.ts';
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
import {recipeApplies,buildRecipeBrief,buildStudioCheckInput,hasUserProvidedScript} from './recipe.ts';


// Single context preparation shared by every creative entry (plan, production,
// revision, conversation, review repair). It only injects what the task can
// use; optional Skills, references, scripts or plans never block creation.


export function effectiveCreationConfig(project:any,stage?:string):any{
 const creation=project?.config?.creation;
 const unified=creation&&typeof creation==='object'&&!project.config?.legacyStageOverrides;
 const stageKey=stage==='conversation'||stage==='draft-update'||stage==='plan-update'?'plan':stage==='review-repair'||stage==='editor-apply'||stage==='audio-review'?'production':stage;
 const config=unified?creation:{...(creation||{}),...(project?.config?.[stageKey||'production']||project?.config?.production||project?.config?.plan||project?.config?.storyboard||{})};
 const selectedSkills=!unified&&config.skill?[config.skill]:config.skillIds;
 return {
  agent:config.agent||Object.keys(project?.config?.agents||{})[0],
  model:config.model||null,
  effort:normalizeAgentEffort(config.effort??null),
  artifact:config.artifact||'talkcraft-artifacts',
  skillIds:Array.isArray(selectedSkills)?selectedSkills:(selectedSkills?[String(selectedSkills)]:[]),
  renderTarget:(!unified&&project?.template?.renderTarget)||config.renderTarget||null,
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
 if(project.revisions?.plan?.plan)await writeChanged(contextPath(cwd,'approved-plan.json'),JSON.stringify(isScriptFirstProject(project)?project.revisions.plan.plan:planContract(project.revisions.plan.plan),null,2)).catch(()=>{});
 if(project.script)await writeChanged(path.join(cwd,'creative-script.json'),JSON.stringify(project.script,null,2)).catch(()=>{});
 const board=project.revisions?.storyboard?.artifact||project.revisions?.keyframes?.artifact;
 if(board)await writeChanged(contextPath(cwd,'approved-storyboard.json'),JSON.stringify(board,null,2)).catch(()=>{});
 if(project.assetManifest)await ctx.writeAgentManifest(cwd,project.assetManifest);
 // Read-only helper scripts are referenced in place rather than copied unless
 // a Skill expects project-relative paths; we keep tiny copies for compatibility.
 for(const file of [assetFinderPath,pageCapturePath])try{await writeChanged(contextPath(cwd,path.basename(file)),await readFile(file))}catch{}
 await writeChanged(contextPath(cwd,'asset-finder.json'),JSON.stringify({prefix:project.workspace?.external?'':project.sourceFolder||''},null,2)).catch(()=>{});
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
 let recipe:any=null;
 if(recipeApplies(project)){
  recipe={briefFile:'skills_producer/context/BRIEF.md',checkInput:'skills_producer/context/check-input.json',studioCli:'skills_producer/context/studio.mjs'};
  const checkStage=['plan','keyframes','production'].includes(job.stage)?job.stage:(['plan-update','draft-update'].includes(job.stage)?'plan':'production');
  await writeChanged(contextPath(cwd,'BRIEF.md'),buildRecipeBrief(project,{skillManifest,motionLibrary,styleContext}));
  await writeChanged(contextPath(cwd,'check-input.json'),JSON.stringify(buildStudioCheckInput(project,{motionLibrary},checkStage),null,2));
  const launcher='#!/usr/bin/env node\nimport {main} from '+JSON.stringify(new URL('../../../../packages/shared/src/studio-check.ts',import.meta.url).href)+';\nprocess.exitCode = await main(process.argv.slice(2), process.cwd());\n';
  await writeChanged(contextPath(cwd,'studio.mjs'),launcher);
 }
 return {config,agent,primarySkill,secondarySkills,skillIds,soundDirs,styleContext,motionLibrary,motionRoot,skillManifest,reference,caseReferences,libraryIndex,hasSfxSource,...(recipe?{recipe}:{})};
}

/** Build the persisted task.json + prompt facts. The prompt is short and only
 *  points to the real resources present in this project. */
export async function writeTaskContext({ctx,project,job,cwd,prepared,extra={},intent='create'}:{ctx:any;project:any;job:any;cwd:string;prepared:any;extra?:any;intent?:string}){
 const {config,skillIds}=prepared;
 const skillManifest=prepared.skillManifest||[];
 const board=project.revisions?.storyboard?.artifact||project.revisions?.keyframes?.artifact||null;
 const resumable=Boolean(job.sessionId);
 const history=ctx.store.messages(project.id);
 const messages=resumable?[]:compactMessages(history,4,600);
 const answered=ctx.store.interactions(project.id).filter((item:any)=>item.status==='answered'&&(!resumable||item.interactionId===job.interactionAnswer?.interactionId)).map((item:any)=>({stage:item.stage,type:item.type,question:item.question,options:item.options||[],questions:item.questions||null,answer:item.answer,answerLabels:interactionAnswerLabels(item,item.answer)})).slice(-8);
 const completionFeedback=job.feedbackItem?[job.feedbackItem]:Array.isArray(job.feedback)&&job.feedback.length?job.feedback:[];
 const task:any={
  id:job.id,stage:extra.stage||job.stage,intent,projectId:project.id,projectTitle:project.title,
  currentWork:{stage:project.agentSession?.stage||null,summary:resumable?undefined:compactMessages(history.filter((message:any)=>['agent','assistant'].includes(message.role)),1,1600),entry:project.revisions?.production?.artifactManifest?.entry||project.revisions?.plan?.artifactManifest?.entry||null},
  latestUserMessage:intent==='conversation'?history.filter((message:any)=>message.role==='user').at(-1)?.text:null,
  brief:project.brief,aspect:project.aspect,preset:project.preset||null,creationMode:project.creationMode||null,
  model:config.model,effort:config.effort||null,agent:config.agent,
  skillIds,skillManifest,
  assets:(project.assets||[]).map(relativeAssetPath),
  assetManifest:compactAgentManifest(project.assetManifest),
  styleReferences:(project.styleReferences||[]).map((reference:any)=>({name:reference.name,path:'public/assets/'+reference.relativePath})),
  template:project.template||null,renderTarget:config.renderTarget||project.template?.renderTarget||null,
  sourceFolder:project.sourceFolder||null,
  workspaceFolder:project.workspace?.external?project.workspace.path:null,
  referenceSource:project.referenceSource||null,
  referencePolicy:hasReferenceBreakdown(project.referenceBreakdown)?referenceBreakdownNote(project.referenceBreakdown):project.referenceSource?materialReferenceNote(project):'没有参考材料',
  styleGuidance:styleLibraryNote(project.template?.style?{...project.template.style,..._stylePromptMeta(project.template.style,prepared.styleContext)}:null),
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
  resumeError:job.resumeError||null,
  libraryRoot:ctx.library?.root||null,
  mixManifest:job.mixManifest||null,
  reviewNote:extra.note||null, note:extra.note||null,
  workbench:extra.workbench||null,
  ...(prepared.recipe?{briefFile:prepared.recipe.briefFile,tools:{studio:prepared.recipe.studioCli,checkInput:prepared.recipe.checkInput,checkReport:'skills_producer/context/check-report.json'}}:{}),
 };
 const contextFile='skills_producer/context/task.json';
 await writeFile(contextPath(cwd,'task.json'),JSON.stringify({...task,assets:undefined,conversation:undefined,answeredInteractions:undefined,note:undefined,assetManifest:undefined,assetManifestFile:'skills_producer/context/asset-manifest.json',resourcePaths:contextResources(project,cwd,prepared),approvedStoryboard:undefined,script:undefined,approvedPlan:project.revisions?.plan?.plan?'skills_producer/context/approved-plan.json':null,approvedStoryboardFile:board?'skills_producer/context/approved-storyboard.json':null,scriptFile:project.script?'creative-script.json':null,contextFile},null,2));
 return {task,contextFile};
}

function contextResources(project:any,cwd:string,prepared:any){
 const files=['user-decisions.json','asset-manifest.json','motion-registry.json','sound-tools.json','asset-finder.mjs','page-capture.mjs',
  ...(project.revisions?.plan?.plan?['approved-plan.json']:[]),
  ...(project.revisions?.storyboard?.artifact||project.revisions?.keyframes?.artifact?['approved-storyboard.json']:[]),
  ...(project.assetSupplies?.length?['content-facts.json']:[]),
  ...(prepared.hasSfxSource?['sfx-source.py']:[]),
  ...(project.template?.style&&prepared.styleContext?['style']:[]),
  ...(prepared.recipe?['BRIEF.md','check-input.json','studio.mjs']:[]),
  ...(project.referenceSource&&prepared.reference?['reference']:[]),
  ...(hasReferenceBreakdown(project.referenceBreakdown)?['reference-breakdown']:[])];
 return ['public/assets/',...files.filter(name=>existsSync(contextPath(cwd,name))).map(name=>'skills_producer/context/'+name),...(prepared.libraryIndex?[prepared.libraryIndex]:[])];
}

export async function buildCreativePrompt({project,job,prepared,task,contextFile,resumable=false}:{ctx:any;project:any;job:any;cwd:string;prepared:any;task:any;contextFile:string;resumable?:boolean;extra?:any}){
 const intent=task.intent||(task.sceneId||task.repairOnly?'revision':['draft-update','plan-update','review-repair','editor-apply'].includes(task.stage)?'revision':task.stage==='keyframes'?'production':task.stage||'create');
 const scopes:Record<string,string>={
  plan:'提交可审核的创作方案，说明内容、预计时长和待确认决定。仅当用户要求或确认需要时制作短样片，标明覆盖片段和待完成内容。完整视频制作在方案获批后进行。',
  create:'提交可审核的创作方案，完整视频制作在方案获批后进行。',
  production:'从现有工程继续，按已批准方案补齐尚未完成的内容；已有完整作品时核验并复用，交付完整预览供审核。未获成片批准前不执行高清导出。',
  keyframes:'按已批准范围完成历史关键帧确认，不进入后续制作。',
  storyboard:'按已批准范围完成分镜或首镜样片供审核。',
  revision:'只处理本轮修改要求，保持其他已确认内容不变，交付新版本供复核。',
  conversation:'按最新用户消息协作；普通对话不要求重新制作，涉及作品修改时交付新版本供复核。',
  'audio-review':'音频校准：检查任务中的实际混音，按需修正声音或画面，由平台重新合成供审核。',
 };
 const targets:Record<string,string>={
  nmt:'NMT HTML 使用 window.ready Promise 和 window.renderAt(t 秒)，入口及依赖使用工程内相对路径。',
  native:'原生 Remotion 工程提供可构建的真实 composition 入口。',
  timeline:'时间线工程登记实际时间线和媒体依赖。',
  comp:'HTML 合成提供 comp 入口（window.__seek 或原生 render.py）及音轨。',
 };
 const skills=task.skillManifest||prepared.skillManifest||[];
 const skillEntries=skills.filter((skill:any)=>skill.root).map((skill:any)=>path.join(skill.root,'SKILL.md'));
 const paragraph=task.targetParagraph||task.scriptParagraph;
 const recipe=recipeApplies(project);
 const briefNote=recipe?'先读任务单 skills_producer/context/BRIEF.md：它列出任务、素材、风格、工具与节点产出要求。':'';
 const intro=resumable
  ? '继续当前项目会话，沿用已读规范和已确认决定，只处理本轮新增要求。'
  : skillEntries.length
   ? 'Skill 入口：'+skillEntries.join('、')+'。按所选 Skill 的原生方法、工具、目录与验收规则推进。'+(briefNote?'\n'+briefNote:'')
   : (briefNote||'按用户需求自主选择创作方法。');
 return [
  intro,
  recipe&&['plan','plan-update','draft-update'].includes(String(task.stage))?'本轮要交出可审核方案：写入通过校验的 creative-plan.json 或 creative-script.json（二选一，脚本先行的项目可只写 creative-script.json）；方案必须包含可读的导演脚本，字段 title、estimatedDurationSeconds、paragraphs[{title,narration,visualAction,rhythm}]（放在 creative-plan.json 的 script 或 creative-script.json 顶层）；已有口播/字幕保留真实原文与时间，未定稿的句子在回复中明确标注待确认。回复用户时用中文 Markdown 表格列出 段落/口播/画面与动作/节奏（可加预计时长），方便用户直接在对话里讨论修改；等用户确认后由平台审批，本轮不要自行开始制作。只回复摘要不算方案。需要报告进度时用 node skills_producer/context/studio.mjs progress <节点> [说明]。':'',
  recipe&&['production','keyframes','review-repair','editor-apply','audio-review','conversation'].includes(String(task.stage))?'作品要有可识别的真实入口（如 studio-artifacts.json 指向的真实文件）。完成后运行 node skills_producer/context/studio.mjs check，修到 0 error 并保留 check-report.json；改了源码后必须重新运行 check，结束前不要让源文件比 check-report.json 更新；写 REPORT.md 逐条对照用户要求（做到没有、怎么做到）；本轮自行完成，不要向用户提问，拿不准按合理默认并在 REPORT.md 说明；一轮做完，目标 10 分钟内；作品可播放、音轨就绪且 check 0 error 后立即结束本轮，不要写临时 Puppeteer/截图脚本、逐帧巡检或逐像素调样式，不要为打磨反复返工——平台会真实渲染整片并记录机检提示后直接进入审片台，由用户审阅并在审片/对话中提出修改；不要代替平台渲染、导出或调整审批。需要报告进度时用 node skills_producer/context/studio.mjs progress <节点> [说明]。':'',
  recipe&&['plan','plan-update','draft-update'].includes(String(task.stage))&&hasUserProvidedScript(project)?'用户已经上传脚本/字幕/文稿（见 BRIEF.md 的「用户已提供的脚本 / 文稿」与「已有口播 / 字幕」）：直接沿用原文和真实时间作为导演脚本，不要重写或另写一份；本轮只整理画面与节奏，并在回复里明确问用户是否需要修改（哪一段、改口播还是改画面/节奏）。用户没有要求时保持原文，不自行改写。':'',
  isScriptFirstProject(project)&&task.stage==='plan'?'本轮先讨论导演脚本，按需要分析素材、整理口播与逐字稿。可在脚本中记录段落、口播、visualAction（画面动作）、rhythm（节奏）。已有录音/字幕保留来源与真实时间；转录工具不可用时说明缺口，不能把拟写口播称为逐字稿。脚本由用户确认后才进入制作。':'',
  isScriptFirstProject(project)&&task.stage==='keyframes'?'本轮生成供用户确认的关键帧，选择代表画面和来源，登记 keyframes.json 的 frames 数组（path、sceneId、label、source），也可沿用分镜中的 keyframes 字段；不要求视频工程。等待用户确认画面后才制作整片。':'',
  '当前授权：'+(scopes[task.stage==='keyframes'?'keyframes':intent]||'按用户要求继续当前工作。'),
  '任务上下文：'+contextFile+'。先读取本轮要求和资源路径，其他资料按需读取；局部修改只读取相关镜头及直接依赖。',
  task.sceneId?'本次重点镜头：'+task.sceneId+'。'+(task.reviewNote?.scope==='global'?'处理用户授权的同类问题。':'保持其他镜头不变。'):'',
  paragraph?'单段修改任务：只修改创作脚本 '+(paragraph.label||'段落 '+(Number(paragraph.index)+1))+'；平台只会采纳 paragraphs['+Number(paragraph.index)+'] 的改动。具体要求见任务文件。':'',
  targets[task.renderTarget||''],
  !project.referenceSource&&!project.referenceBreakdown?'没有参考材料，素材在 public/assets/。':'',
  !resumable?'方案、分镜与脚本为可选 script，使用时保留 Skill 原生字段，可写 creative-plan.json 或 creative-script.json。作品登记方式（可选）：无法自动识别时用 studio-artifacts.json 登记真实入口。':'',
  project.script&&hasRecordedNarration(project,project.script)?'已有录音或字幕的真实口播内容及时间来自原素材，保持原文。':'',
  '平台阶段边界：只写当前项目工作目录；平台控制代码、数据库、审批记录和工具安装目录只读，审批由用户完成。',
  recipe&&['production','keyframes','review-repair','editor-apply','audio-review','conversation'].includes(String(task.stage))?'快速确认入口可播放、音轨和时长正确即可；画面与声音细节交给审片台由用户审阅，不要自行逐帧巡检。共享运行时通过 STUDIO_RUNTIME_MODULES / NODE_PATH 提供，浏览器使用 CHROME_PATH。':'验证视频的画面、声音、时长和播放效果。共享运行时通过 STUDIO_RUNTIME_MODULES / NODE_PATH 提供，浏览器使用 CHROME_PATH。',
  interactionProtocol,
  sourceDiscipline,
 ].filter(Boolean).join('\n');
}
