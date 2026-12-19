import {randomUUID} from 'node:crypto';
import {mkdir,cp,writeFile,readFile} from 'node:fs/promises';
import path from 'node:path';
import {existsSync} from 'node:fs';
import {assert,hash,validateCreativePlan,verifySkillSources} from '../../../../packages/shared/src/contracts.ts';
import {observedReads} from '../agents/reads.ts';
import {motionCoverage,planCoverageWarnings,assetCoverageWarnings,sameOtherScenes} from './guards.ts';
import {motionLibraryFor} from './motion-cards.ts';
import {setState} from './transitions.ts';
import {validateMediaPlan} from '../media/quality.ts';
import {buildTimelineProject} from '../artifacts/timeline.ts';
import {preparePlanStyleFrames,ensureStoryboardKeyframes} from '../artifacts/style-frames.ts';
import {watchQaImages} from '../artifacts/qa-images.ts';
import {writeMotionRegistry} from '../artifacts/motion-registry.ts';
import {mergePlanInferences} from '../assets/analyzer.ts';
import {planCapabilities} from '../skills/capability-planner.ts';
import {hasReferenceBreakdown,validateReferenceShifts,injectReferenceBreakdown,referenceBreakdownNote} from '../breakdown/reference.ts';
import {injectStyleContext,styleLibraryNote} from '../styles/library.ts';
import {ensureNativePublicAssets} from './native-public.ts';
import {ingestFoundAssets} from './found-assets.ts';
import {safeFile} from '../artifacts/collector.ts';
import {absorbStageIntoLibrary,libraryIndexPath,refreshLibraryDerived,writeLibraryIndex} from '../library/cache.ts';
import {contextPath,ensureContextDir,runtimePath,ensureRuntimeDir} from './context.ts';
import {runVisualQa} from '../qa/visual.ts';
import {compactAgentManifest,compactMessages,qaHelperPath,assetFinderPath,pageCapturePath,sfxSourcePath,interactionAnswerLabels,presetNeedsMotion,customReport,_stylePromptMeta} from './agent-view.ts';
import {outputDiscipline,workspaceGovernance,sourceDiscipline} from './prompts.ts';
import {flowFor,prevStage} from './flow.ts';
import {assertProductionGate} from './production.ts';
import {relativeAssetPath} from '../../../../packages/shared/src/assets.ts';

// Creative stages (plan / keyframes / storyboard / production): pre-checks,
// workspace preparation, task construction, agent execution, and output
// finalization. The job runner owns the log closure, failure archival and
// cleanup; this module owns the stage work itself.

export async function runCreativeStage(ctx:any,project:any,job:any,projectDir:string,cwd:string,metaDir:string,onLog:(text:string)=>void){
 const resumeDir=null;
 const copyPreviousArtifact=async(sourceRoot:string,item:any)=>{
  const source=path.join(sourceRoot,item.path),target=path.join(cwd,item.path);
  if(item.path.startsWith('public/assets/'))return;
  if(path.resolve(source)===path.resolve(target))return;
  if(!existsSync(source)){onLog(`\n[恢复] 跳过缺失的旧产物：${item.path}\n`);return}
  await mkdir(path.dirname(target),{recursive:true});await cp(source,target);
 };
   // —— creative stages ——
   // The plan gates storyboard and production; the storyboard checkpoint gates
   // production. Both approvals are bound to the exact revision hash.
   assertProductionGate(project,job.stage);
   // Legacy projects that still expose an independent keyframes checkpoint keep
   // its approval gate; the new flow reviews keyframes together with the pilot.
   if(job.stage==='storyboard'&&project.checkpoints?.keyframes){
    assert(project.checkpoints.keyframes.status==='approved','关键帧与分镜尚未批准，不能开始首镜制作');
    assert(project.checkpoints.keyframes.approvedHash===project.revisions.keyframes?.hash,'关键帧与分镜已变化，必须重新审核');
   }
   // Revisions share the uploaded workdir, so a later stage is expected to
   // extend the same files. Fingerprint checks of an older revision only make
   // sense for legacy isolated directories; the approval hash and per-scene
   // integrity checks still guard the shared workspace.
   if(job.stage==='storyboard'&&project.revisions?.keyframes&&path.resolve(project.revisions.keyframes.cwd)!==path.resolve(cwd)){
    assert(await ctx.fingerprint(project.revisions.keyframes.cwd,project.revisions.keyframes.artifact,project.revisions.keyframes.artifactManifest)===project.revisions.keyframes.hash,'关键帧与分镜已发生变化，请重新生成');
   }
   const flow=flowFor(project);
   if(job.stage==='production'&&prevStage(flow,'production')==='storyboard'){
    assert(project.checkpoints?.storyboard?.status==='approved','首镜样片尚未批准，不能开始制作');
    assert(project.checkpoints.storyboard.approvedHash===project.revisions.storyboard?.hash,'首镜样片已变化，必须重新审核');
    if(path.resolve(project.revisions.storyboard.cwd)!==path.resolve(cwd))assert(await ctx.fingerprint(project.revisions.storyboard.cwd,project.revisions.storyboard.artifact,project.revisions.storyboard.artifactManifest)===project.revisions.storyboard.hash,'已批准首镜发生变化，必须重新审核');
   }

   const config=project.config[job.stage]||project.config.storyboard;
   const agent=ctx.agents[config.agent],skill=ctx.skills[config.skill];
   await agent.check();
   // Capability gate: a preset is only runnable when the real Skill files and
   // tools back every required capability. Custom per-stage configs skip the
   // preset contract but still get a manifest for the planner.
   let report=project.capabilityReport;
   if(project.preset!=='custom'&&project.preset){
    report=await planCapabilities({presetId:project.preset,skills:ctx.skills,editors:ctx.editors});
    assert(report.available,`制作预设「${project.preset}」所需能力不完整：${report.checks.filter((check:any)=>!check.ok).map((check:any)=>check.id+' '+check.detail).join('；')}`);
   }else if(typeof skill.describe==='function'){
    try{const manifest=await skill.describe();report={...customReport(skill),manifest}}catch(e:any){throw new Error('Skill 能力检测失败：'+e.message)}
   }else report=report||customReport(skill);
   project.capabilityReport=report;
   if(job.stage!=='plan'&&job.stage!=='keyframes')await ctx.renderer.check();

   if(project.assetsDirty){project.assetManifest=await ctx.refreshAssetManifest(project,projectDir);delete project.assetsDirty}

   // Continue from the previous version of this same stage (a revision reuses
   // the files the agent already wrote). The approved keyframe/storyboard
   // revision is also copied for the first-shot and production stages.
   const approvedBoard=project.revisions.keyframes?.artifact||project.revisions.storyboard?.artifact;
   const prior=project.revisions[job.stage]||(job.stage==='storyboard'?project.revisions.keyframes:job.stage==='production'?project.revisions.storyboard:null);
   if(job.stage!=='plan'&&job.stage!=='keyframes'&&project.revisions.keyframes?.artifactManifest){
    for(const item of project.revisions.keyframes.artifactManifest.artifacts)await copyPreviousArtifact(project.revisions.keyframes.cwd,item)
   }
   if(prior?.artifactManifest){
    for(const item of prior.artifactManifest.artifacts)await copyPreviousArtifact(prior.cwd,item)
   }
   await ensureContextDir(cwd);
   if(approvedBoard&&job.stage!=='keyframes')await writeFile(contextPath(cwd,'approved-storyboard.json'),JSON.stringify(approvedBoard,null,2));
   if(hasReferenceBreakdown(project.referenceBreakdown))await injectReferenceBreakdown(cwd,project.referenceBreakdown);
   const styleContext=await injectStyleContext(cwd,project.template?.style).catch(()=>null);
   const liveScript=ctx.scriptFor(project);
   if(liveScript)await writeFile(path.join(cwd,'creative-script.json'),JSON.stringify(liveScript,null,2));
   if(resumeDir&&path.resolve(resumeDir)!==path.resolve(cwd)&&existsSync(resumeDir))await cp(resumeDir,cwd,{recursive:true,force:true});
   if(project.revisions.plan&&job.stage!=='plan')await writeFile(path.join(cwd,'creative-plan.json'),JSON.stringify(project.revisions.plan.plan,null,2));
   // Only stages that actually build/run Remotion need the shared runtime link;
   // it lives once in this shared workdir instead of in every task snapshot.
   if((job.stage==='storyboard'||job.stage==='production')&&flow.includes('storyboard'))await ctx.prepareWorkspace(cwd);
   if(job.stage==='plan'||job.stage==='keyframes'){
    await cp(assetFinderPath,contextPath(cwd,'asset-finder.mjs')).catch(()=>{});
    await writeFile(contextPath(cwd,'asset-finder.json'),JSON.stringify({prefix:project.sourceFolder||''},null,2));
   }
   // Skill-declared tools available to the agent inside its workspace: a real
   // browser page-capture CLI and the Skill's Freesound SFX sourcing script.
   // Both are copied read-only into the task context so the agent never needs
   // to install tools or write outside the workspace.
   const skillRuntime=report?.manifest?.runtime||(typeof skill.runtime==='function'?await skill.runtime().catch(()=>null):null);
   const toolNotes:string[]=[];
   if(skillRuntime?.captureCommand&&skillRuntime.captureCommand!=='unavailable'&&['plan','keyframes','storyboard','production'].includes(job.stage)){
    await cp(pageCapturePath,contextPath(cwd,'page-capture.mjs')).catch(()=>{});
    toolNotes.push(`页面截图工具：工作目录提供 skills_producer/context/page-capture.mjs（运行 node skills_producer/context/page-capture.mjs --help 查看用法）。它用真实无头浏览器打开页面，产出整页 2x 截图、按选择器的元素切片和 layout.json 坐标表，写到 public/assets/ 下。公开页面直接传 --url；用户提供的本机 dev server 地址（localhost/127.0.0.1）需加 --allow-local。不要安装 puppeteer/playwright，页面不可达或无法访问时如实说明并改用已有截图或录屏。`);
   }
   if(skillRuntime?.sfxSourcing&&['keyframes','storyboard','production'].includes(job.stage)){
    const root=await skill.locate().catch(()=>null);
    if(root&&existsSync(sfxSourcePath(root))){
     await cp(sfxSourcePath(root),contextPath(cwd,'sfx-source.py')).catch(()=>{});
     toolNotes.push(`音效选材工具：工作目录提供 skills_producer/context/sfx-source.py（Python 3 标准库，需 ffmpeg/ffprobe，无需 API key）：search 在 Freesound 检索候选（默认 CC0 授权，只给候选不下载）、get 下载到工程 public/audio/sfx 并生成 FREESOUND-CREDITS.md 署名清单、analyze 测量时长/峰值/能量位置。前提是先运行 python3 skills_producer/context/sfx-source.py --help 了解参数；下载后必须在分镜/摘要与署名清单里如实记录来源与授权，只用候选时不要下载。`);
    }
   }
   if(project.assetManifest)await ctx.writeAgentManifest(cwd,project.assetManifest);
   const supplies=Array.isArray(project.assetSupplies)?project.assetSupplies:[];
   if(supplies.length){
    await writeFile(contextPath(cwd,'content-facts.json'),JSON.stringify(supplies.map((item:any)=>({id:item.id,needId:item.needId,needDescription:item.needDescription,scenes:item.scenes||[],text:item.text||'',urls:item.urls||[],note:item.note||'',at:item.at})),null,2));
   }
   const contentFactsNote=supplies.length?`\n用户已补充的素材需求内容见 skills_producer/context/content-facts.json（${supplies.length} 条）：${supplies.map((item:any)=>item.needId).join('、')}。请原样沿用这些内容，不要编造或替换。`:''; 
   // The effect registry is written per project: Skill cards for the native
   // Remotion path, platform components only for the shared timeline path.
   const motionLibrary=await motionLibraryFor(project,ctx.skills).catch(()=>({skill:null,cards:[] as any[],labels:{}}));
   let motionRoot:string|null=null;
   if(motionLibrary.skill){
    const motionAdapter=ctx.skills[motionLibrary.skill];
    try{motionRoot=typeof motionAdapter?.locate==='function'?await motionAdapter.locate():(typeof motionAdapter?.root==='string'?motionAdapter.root:null)}catch{}
   }
   await writeMotionRegistry(cwd,{skillId:motionLibrary.skill,cards:motionLibrary.cards,root:motionRoot});
   // Shared material cache: last task's index + any newly found material.
   let libraryIndexNote='';
   if(ctx.library){try{await writeLibraryIndex({library:ctx.library,root:ctx.library.root});const index=await readFile(libraryIndexPath(ctx.library.root),'utf8');await writeFile(contextPath(cwd,'library-index.json'),index);libraryIndexNote=`\n【公共素材库】skills_producer/context/library-index.json 是平台历次项目积累的素材索引（图标/logo、图片、音频、字体等，按审核与复用排序，共 ${JSON.parse(index).usable} 条可用）：其中 bestCopyId 指向同一素材的矢量/高质量版本；条目 source.sourceUrl 是原图地址（如 Iconify 的 SVG）；字体条目带 @font-face 片段与 woff2 文件。先在这里找，找不到再联网检索；新找到的素材在阶段结束后会自动并入公共素材库。`}catch{}}
   const focus=job.stage==='production'&&job.sceneId?approvedBoard?.scenes.find((scene:any)=>scene.id===job.sceneId):null;
   if(job.stage==='production'&&job.sceneId)assert(focus,'制作任务缺少有效镜头');
   const focusedPlan=focus&&project.revisions.plan?.plan?{...project.revisions.plan.plan,scenes:project.revisions.plan.plan.scenes.filter((scene:any)=>scene.id===focus.id)}:project.revisions.plan?.plan;
   const targetSceneId=(job.stage==='keyframes'||job.stage==='storyboard')?job.targetSceneId:null;
   const allMessages=ctx.store.messages(project.id);
   const taskMessages=compactMessages(allMessages);
   const answeredInteractions=ctx.store.interactions(project.id).filter((item:any)=>item.status==='answered').map((item:any)=>({stage:item.stage,type:item.type,question:item.question,options:item.options||[],questions:item.questions||null,answer:item.answer,answerLabels:interactionAnswerLabels(item,item.answer)})).slice(-8);
   const task={
    id:job.id,stage:job.stage,sceneId:focus?.id,targetSceneId,focusScene:focus,repairOnly:Boolean(job.repairOnly),skillId:config.skill,brief:project.brief,
    mode:project.mode,aspect:project.aspect,preset:project.preset,creationMode:project.creationMode||null,
    analysis:undefined,
    assetManifest:compactAgentManifest(project.assetManifest),skillManifest:report?.manifest?{id:report.manifest.id,version:report.manifest.version,root:report.manifest.root}:undefined,
    skillRuntime:skillRuntime?{captureCommand:skillRuntime.captureCommand||null,sfxSourcing:Boolean(skillRuntime.sfxSourcing),workbenchLabel:skillRuntime.workbenchLabel||null,modes:skillRuntime.modes||[]}:undefined,
    assets:focus?[...new Set([...focus.assets,...(project.feedback||[]).filter((entry:any)=>entry.sceneId===focus.id).flatMap((entry:any)=>entry.assets||[]),project.revisions.plan?.plan.understanding?.narrationAsset].filter(Boolean))]:project.assets.map(relativeAssetPath),
    styleReferences:(project.styleReferences||[]).map((reference:any)=>({name:reference.name,path:'public/assets/'+reference.relativePath})),
    template:project.template||null,
    sourceFolder:project.sourceFolder,approvedPlan:focusedPlan,
    approvedStoryboard:focus?{...approvedBoard,scenes:[focus]}:approvedBoard,
    implementedScenes:job.stage==='production'&&!focus&&approvedBoard?.scenes?.length?[approvedBoard.scenes[0].id]:undefined,
    pendingScenes:job.stage==='production'&&!focus&&approvedBoard?.scenes?.length?approvedBoard.scenes.slice(1).map((item:any)=>item.id):undefined,
    script:liveScript,
    referenceBreakdown:hasReferenceBreakdown(project.referenceBreakdown)?project.referenceBreakdown.meta:null,
    feedback:focus?project.feedback.filter((entry:any)=>entry.sceneId===focus.id):job.stage==='production'?project.feedback.filter((entry:any)=>entry.stage==='production'&&!entry.sceneId):project.feedback,
    model:config.model,conversation:taskMessages,interactionAnswer:job.interactionAnswer,answeredInteractions,materialStrategy:project.materialStrategy||null,sessionId:job.sessionId,
   };
   const strategy=project.materialStrategy;
   const materialStrategyNote=strategy?`\n【平台弹窗确认的素材策略 · 优先级高于方案的素材白名单】${strategy.mode==='search'?`用户已确认允许并要求主动检索外部真实素材：优先用工作目录提供的 skills_producer/context/asset-finder.mjs，按方案 assets.needs（to_retrieve/to_generate）和镜头缺口真实检索开放授权图片/视频/品牌图标/公开网页截图，或下载公开直链媒体，保存到项目上传目录下的 public/assets/<上传目录>/found/ 并写入 found-assets.json（工具返回的 relativePath 已包含上传目录前缀，例如 video-001/found/... 或 assets/found/...）；在方案/分镜中直接引用该 relativePath，平台会在本阶段结束后自动收录到当前项目独立的素材库与上传目录。检索无结果、来源受限或工具不可用时如实记录，再降级现有素材/动效，禁止伪造素材；若原方案是纯 MG/排除录屏，仍优先用真实图片、图标、静帧或网页长截图补齐，不要擅自使用 mp4 动态录屏。`:strategy.mode==='video'?`用户已确认允许并使用素材库中的视频录屏（包括方案原本因纯 MG 路线未采用的 mp4；原方案中禁止录屏的文字已被本次平台弹窗确认覆盖）：必须结合 asset-manifest.json 的视频关键帧，为适合的镜头安排真实录屏/视频画面，并在分镜与实现中体现；同时从完整素材库为每镜匹配专属素材，避免整套装饰复用。`:strategy.mode==='explore'?`用户选择充分探索素材库：本阶段必须从 asset-manifest.json 的全部真实素材中为每镜匹配专属素材，避免同一套背景/胶带/印章/贴纸/字体原样复用；若已批准方案为纯 MG 或明确排除录屏，继续不使用 mp4 动态录屏。`:`用户选择保持已批准方案素材：只使用方案列出的素材，不额外探索。`}（用户确认：${strategy.label||strategy.mode}）`:'';
   const canFindMaterials=job.stage==='plan'||job.stage==='keyframes';
   const assetToolNote=canFindMaterials?`\n素材检索工具：工作目录提供 skills_producer/context/asset-finder.mjs（先运行 node skills_producer/context/asset-finder.mjs --help 查看用法）。当 Skill 流程或方案存在素材缺口、镜头缺少真实画面，或用户确认的素材策略要求检索时，可使用该工具检索并下载可用素材到 public/assets/found/，同时写入 found-assets.json（记录 provider/url/pageUrl/query/needId/license）。支持：openverse（开放授权图片/音频，免 key）、iconify（品牌图标/logo）、pexels/pixabay（配置 API key 时）、capture（本机有 Chrome/Chromium 时截公开网页）、fetch（下载公开直链媒体）。下载后在方案或分镜产物中用工具返回的 relativePath（位于当前项目上传目录的 found/... 下，每个项目独立存放）引用，平台会在本阶段结束后自动收录到当前项目素材库并复制给后续阶段。没有结果、授权不合适或工具不可用时如实记录，禁止伪造截图或把占位图当真实素材。\n`:'';
   let planGuidance='';
   if(job.stage==='plan')planGuidance=`\n预创作阶段要求（平台节点）：\n- 创作流程与阶段内做法以所选 Skill 的 SKILL.md 及其 references/template/scripts 为准；平台只定义阶段边界、审批流程与适配产物。\n- 本阶段产出平台审核适配的方案与脚本（creative-plan.json，字段格式见所选 Skill 适配器要求）以及 Skill 要求保留的原生产物；不写动画源码、不建完整制作工程、不导出成片。\n- 静态预览设计产物以所选 Skill 的定义为准并由平台优先采用；仅当 Skill 未定义或未产出可用静态预览产物时，才由平台依据方案与真实素材合成兜底，并在页面明确标注为平台兜底。\n- 方案经用户审核确认后进入后续阶段。`;
   else if(job.stage==='keyframes')planGuidance=`\n关键帧/分镜阶段要求（平台节点）：\n- 按所选 Skill 的规则完成分镜、关键帧或 SHOTBOOK 等设计产物，并输出平台适配的分镜 JSON（storyboard.json）；如 Skill 要求其他原生产物一并产出。\n- 本阶段不写 TSX/JSX/Remotion 动画源码，不创建完整 Remotion 工程、package.json、studio-artifacts.json 或 timeline.json，不运行成片渲染；Skill 定义的静态检查脚本可按需运行，中间产物只写当前任务目录。\n- 分镜与关键帧经用户确认后进入首镜实现阶段。`;
   else if(job.stage==='storyboard')planGuidance=`\n首镜实现阶段要求（平台节点）：\n- 按所选 Skill 的流程实现首镜与必要的工程骨架，并输出可渲染产物索引（studio-artifacts.json 或适配器约定的等价索引）与分镜适配 JSON。\n- 保留已批准分镜/方案的结构与用户确认内容；其余镜头按 Skill 流程处理。\n- 原生 Skill 交付其原生工程；只有适配器明确声明使用共享时间轴引擎时才写 timeline.json。平台在阶段结束后统一验证并渲染首镜预览。`;
   else if(job.stage==='production')planGuidance=!flow.includes('storyboard')?`\n整片制作阶段要求（平台节点）：按所选 Skill 的流程与已批准方案完成整片制作；输出可渲染产物索引（studio-artifacts.json 或适配器约定的等价索引）与平台适配的分镜 JSON（storyboard.json，按 Skill 的节拍或时间轴映射）；按 Skill 规则完成必要检查。平台在阶段结束后统一验证并渲染整片预览。`:(focus?`\n单镜返修阶段要求（平台节点）：本轮只修改镜头 ${focus.id} 所需的源码与素材引用，其他镜头的内容、实现、顺序、时长与素材保持原样；保留已批准分镜结构。输出仍保留完整分镜适配 JSON 与可渲染产物索引；平台统一验证并渲染预览。`:`\n整片制作阶段要求（平台节点）：按所选 Skill 的流程与已批准分镜完成整片制作，保留已批准分镜的镜头 id、时间轴、口播、素材与叙事设计；按 Skill 规则完成必要检查并输出可分镜适配 JSON（storyboard.json）与可渲染产物索引。平台在阶段结束后统一验证并渲染整片预览。`);
   const qaGuidance=`\nQA 图片：平台会自动压缩 out/qa、out/stills 下超过阈值的 QA 大图，并在同目录生成去掉原扩展名的同名 .thumb.jpg（例如 s01_f0.png → s01_f0.thumb.jpg，宽度≤360px），可用缩略图快速查看；需要核对细节时可直接查看原图。需要立即生成缩略图时可运行 node ${qaHelperPath} <图片...>。`;
   const readDirs=[...(typeof skill.readDirs==='function'?await skill.readDirs():[]),...(ctx.library?[ctx.library.root]:[])];
   await ensureRuntimeDir(cwd);
   const transcriptPath=runtimePath(cwd,'agent-transcript.log');let transcript='';
   const appendLog=(text:string)=>{transcript=(transcript+text).slice(-2_000_000);onLog(text)};
   const resumeNote=(job.resumeFromJobId?`\n这是当前任务的继续执行。工作目录保留了上次运行的文件，请在现有进度上完成当前阶段。${job.resumeError?'上次错误：'+job.resumeError+'。':''}`:'');
   const answeredNote=answeredInteractions.length?`\n已由用户回答的问题（均视为已解决，不要原样或换个说法重复询问）：${JSON.stringify(answeredInteractions)}。如果用户回答里表示“由你推荐/根据素材推荐/按 Skill 默认/留空”或类似授权，按用户授权结合当前素材与 Skill 规则自行推进。`:'';
   const conversationNote=`\n平台对话历史与用户回答：${JSON.stringify(task.conversation)}${answeredNote}。按所选 Skill 的规则推进；需要用户决定时，使用统一交互协议提出交互请求（clarification/question/choice/approval/revision_request），形式由你和 Skill 判断：可以一次提交多个问题，也可以混合单选、多选和自由回答；选项只是帮助用户表达，不是限制，用户也可以在选项之外补充自己的答案。平台已有的方案/分镜/成片审核由工作台按钮负责，不需要你用交互协议重复请求批准。`;
   const planClarifyInline=job.stage==='plan'?`\n【规划前澄清 · 与方案生成同一轮】开始写方案前，按所选 Skill 与当前项目真实稿件、口播/字幕、素材、模板和用户要求推进。哪些问题需要问用户、问几个、用什么交互形式，由你结合实际判断；如果确实需要先获得用户输入，再结束本轮并只输出统一交互协议 JSON（type="clarification"，questions 数组可包含任意数量的问题，kind 可用 choice/question/multi，需要多选时 multiple=true；也可以附带 context 说明为什么需要用户决定）。不必强行把问题做成选择题，也不必为了弹窗而造问题；如果没问题或用户已授权，直接产出 creative-plan.json。
用户已回答/已授权（包括在自由回答里表示“你决定/按你推荐/根据素材来”）：视为授权继续推进，不再重复询问同一问题。
不要打印全量素材清单或直接读取/回传原始大图 base64；平台已有的方案/分镜/成片审批由工作台按钮负责，不要重复请求。`:'';
   const runtimeNote=(job.stage==='storyboard'||job.stage==='production')&&flow.includes('storyboard')?`\n依赖约定：工作目录不创建也不安装 node_modules；平台渲染器统一从共享 runtime 解析 react、remotion 等依赖。直接写源码即可，不要运行 npm install，不要创建或软链 node_modules，也不要复制共享依赖包。`:`\n依赖约定：当前阶段不需要运行 Remotion，也不要创建 node_modules、初始化工程或安装依赖。`;
   const referenceNote=referenceBreakdownNote(project.referenceBreakdown);
   const styleNote=styleLibraryNote(project.template?.style?_stylePromptMeta(project.template.style,styleContext):null);
   const skillToolNote=toolNotes.length?`\n${toolNotes.join('\n')}`:'';
   const prompt=(await skill.prepareTask(task))+referenceNote+styleNote+resumeNote+conversationNote+materialStrategyNote+assetToolNote+libraryIndexNote+skillToolNote+planGuidance+planClarifyInline+qaGuidance+runtimeNote+outputDiscipline+sourceDiscipline+workspaceGovernance+contentFactsNote;
   const qaWatcher=watchQaImages(cwd,{onLog:appendLog});
   const workbenchWatcher=['storyboard','production'].includes(job.stage)?await ctx.watchLiveWorkbench(project,cwd,appendLog):null;
   let agentResult;
   try{agentResult=await agent.execute(task,{cwd,prompt,onLog:appendLog,signal:ctx.abort.signal,readDirs})}
   finally{await qaWatcher.close();workbenchWatcher?.close()}
   job.usage=agentResult?.usage||null;if(agentResult?.sessionId)job.sessionId=agentResult.sessionId;ctx.store.job(job);
   for(const message of allMessages.filter((entry:any)=>entry.status==='queued'))ctx.store.updateMessage({...message,status:'delivered',taskId:job.id});
   await writeFile(transcriptPath,transcript);
   if(agentResult?.summary)ctx.store.message({id:randomUUID(),projectId:project.id,taskId:job.id,role:'agent',text:agentResult.summary,createdAt:new Date().toISOString()});
   if(agentResult?.interaction){ctx.pauseForInteraction(project,job,agentResult.interaction,agentResult.sessionId);return false}
   let foundAssets:any[]=[];
   if(['plan','keyframes','storyboard','production'].includes(job.stage)){
    try{foundAssets=await ingestFoundAssets({project,cwd,projectDir,uploadsRoot:ctx.uploadsRoot,onLog});if(foundAssets.length)await ctx.refreshAssetManifestFile(project,projectDir)}catch(error:any){onLog(`\n[素材检索] 自动收录失败（不影响当前阶段）：${error.message}\n`)}
   }
   // Keep the shared cache index fresh after the Agent's discoveries (found
   // assets were ingested above; fonts/CSS may be new).
   if(ctx.library&&['plan','keyframes'].includes(job.stage)){
    try{await refreshLibraryDerived({library:ctx.library});await writeLibraryIndex({library:ctx.library,root:ctx.library.root})}catch(error:any){onLog(`\n[素材库] 索引刷新失败（不影响当前阶段）：${error.message}\n`)}
   }

   if(job.stage!=='plan')await ctx.ingestStageScript(project,cwd,projectDir,onLog);

   if(job.stage==='plan'){
    const raw=await ctx.readPlanFile(cwd);
    if(raw&&typeof raw==='object'&&!raw.script&&project.script)raw.script=project.script;
    if(foundAssets.length&&raw&&typeof raw==='object'&&raw.assets){
     const byNeed=new Map(foundAssets.filter((record:any)=>record.needId).map((record:any)=>[record.needId,record]));
     raw.assets.existing=Array.isArray(raw.assets.existing)?raw.assets.existing:[];
     for(const need of raw.assets.needs||[]){const record=byNeed.get(need?.id);if(!record)continue;need.status='existing';need.assetId=record.id;if(!raw.assets.existing.includes(record.id))raw.assets.existing.push(record.id)}
    }
    let plan:any;
    try{plan=validateCreativePlan(raw)}
    catch(e:any){
     if(raw?.schemaVersion!==2)throw new Error('创作方案必须是 schemaVersion 2 的 creative-plan.json：必须区分已有素材、待检索素材、待生成素材、待制作动效与无法满足的需求');
     throw e;
    }
    if(typeof skill.validatePlan==='function')plan=skill.validatePlan(plan);
    // 拆片复刻：每个新镜头必须写明对应的参考镜头和调整原因，否则方案不成立。
    if(hasReferenceBreakdown(project.referenceBreakdown)){
     const alignment=validateReferenceShifts(plan,project.referenceBreakdown);
     assert(!alignment.problems.length,'拆片复刻方案的对齐表不完整：'+alignment.problems.join('；'));
     if(alignment.warnings.length)plan.warnings=[...(plan.warnings||[]),...alignment.warnings];
    }
    // Motion suggestions in the plan must point at recipes that really exist in
    // the detected family (or its declared motion companion). This is the same
    // index used later to validate the storyboard, so the plan cannot promise a
    // card the Skill does not ship.
    const motionFamilies=[config.skill,...(presetNeedsMotion(project.preset)?[report?.motionSkill?.id].filter(Boolean):[])] as string[];
    const knownRecipes=new Set<string>();
    for(const family of motionFamilies){const adapter=ctx.skills[family];if(adapter&&typeof adapter.motionLibrary==='function'){try{for(const recipe of await adapter.motionLibrary())knownRecipes.add(recipe.id)}catch{}}}
    // Unknown recipe IDs are removed from the plan and reported, not used to
    // abort planning: the user reviews the plan and can ask for a revision.
    const fakeCards:string[]=[];
    for(const scene of plan.scenes)for(const motion of scene.motion||[])if(motion.kind==='motion_recipe'){
     const id=typeof motion.id==='string'?motion.id:null;
     if(!id||!knownRecipes.has(id))fakeCards.push(`${scene.id}: ${id||'（未写 ID）'}`);
    }
    if(fakeCards.length){
     for(const scene of plan.scenes)if(scene.motion)scene.motion=scene.motion.filter((motion:any)=>motion.kind!=='motion_recipe'||knownRecipes.has(String(motion.id)));
     plan.warnings=[...(plan.warnings||[]),`以下动效配方不存在（${motionFamilies.join('+')}），已从方案移除，不计为复用：${fakeCards.join('、')}`];
    }
    const reads=observedReads(transcript,cwd);
    const roots=[...(typeof skill.readDirs==='function'?await skill.readDirs():[]),cwd];
    // 区分已观察到的读取、未观察到读取和执行器没有可解析记录。
    // 日志不完整时只标注未核实，不能据此断定 Agent 没有读取文件。
    const observed=reads.paths.length?reads.paths:reads.toolEvents>0?[]:undefined;
    const evidence=verifySkillSources({claimed:plan.skillSources,observed,roots});
    if(evidence.missing?.length)plan.warnings=[...(plan.warnings||[]),`Skill 资源核对提示：${evidence.readEvidence}`];
    project.assetManifest=mergePlanInferences(project.assetManifest,plan,{transcript,planHash:hash(plan)});
    await ctx.refreshAssetManifestFile(project,projectDir);
    const styleFrames=await preparePlanStyleFrames({cwd,plan,project,jobId:job.id,previewsDir:path.join(projectDir,'previews'),assetManifest:project.assetManifest}).catch((error:any)=>{onLog(`\n[静态预览帧] 生成失败：${error.message}\n`);return []});
    project.revisions.plan={plan,evidence,styleFrames,transcript:transcript.slice(-40_000),cwd,jobId:job.id,hash:hash(plan),provenance:{agentId:agent.id,skillId:skill.id},assetManifestHash:hash(project.assetManifest),createdAt:new Date().toISOString()};
    if(plan.script){project.script=plan.script;project.scriptUpdatedAt=new Date().toISOString();await writeFile(path.join(projectDir,'creative-script.json'),JSON.stringify(plan.script,null,2));await writeFile(path.join(cwd,'creative-script.json'),JSON.stringify(plan.script,null,2))}
    // Record which Skill version produced the plan; an upgrade later is
    // flagged for compatibility re-validation instead of silently assumed.
    project.skillVersions||={};
    for(const manifest of [report?.manifest,report?.motionSkill].filter(Boolean))project.skillVersions[manifest.id]={version:manifest.version,fingerprint:manifest.fingerprint,at:new Date().toISOString()};
    project.assetNeeds=plan.assets?.needs||[];
    await writeFile(path.join(projectDir,'creative-plan.json'),JSON.stringify(plan,null,2));
    await ctx.syncWorkspace(projectDir,project,onLog);
    ctx.openCheckpoint(project,'plan');
    setState(project,'PLAN_REVIEW',x=>ctx.store.save(x));
   }else if(job.stage==='keyframes'){
    const collector=ctx.artifacts[config.artifact];
    const collectKeyframes=()=>collector.collect(cwd,'storyboard').catch((error:any)=>{
     throw new Error(`Agent 没有产出可确认的关键帧与分镜：${error.message}`);
    });
    let artifactManifest=await collectKeyframes();
    artifactManifest.adapterId=config.artifact;
    let artifact=artifactManifest.storyboard;
    if(!artifact.narrationAsset&&project.revisions.plan?.plan?.understanding?.narrationAsset)artifact.narrationAsset=project.revisions.plan.plan.understanding.narrationAsset;
    const keyframeResult=await ensureStoryboardKeyframes({cwd,artifact,project,assetManifest:project.assetManifest});
    if(keyframeResult.changed){
     const storyboardFile=await ctx.storyboardFilePath(cwd);
     await writeFile(storyboardFile,JSON.stringify(artifact,null,2));
     artifactManifest=await collectKeyframes();
     artifactManifest.adapterId=config.artifact;
     artifact=artifactManifest.storyboard;
     if(!artifact.narrationAsset&&project.revisions.plan?.plan?.understanding?.narrationAsset)artifact.narrationAsset=project.revisions.plan.plan.understanding.narrationAsset;
    }
    skill.validateOutput(artifact,'storyboard');
    if(skill.nativeWorkflow?.requiresShotbook){
     assert(artifact.shotbook,'缺少 Skill 要求的 SHOTBOOK：请在工作目录产出 SHOTBOOK，并在 storyboard.json 顶层写 shotbook 字段指向它');
     await safeFile(cwd,artifact.shotbook);
    }
    const reviewWarnings:string[]=[...keyframeResult.warnings];
    if(artifact.scenes.some((scene:any)=>scene.motionRefs?.length)){
     const families=[config.skill,...(presetNeedsMotion(project.preset)?[report?.motionSkill?.id].filter(Boolean):[])];
     const known=new Set<string>();
     for(const family of families){const adapter=ctx.skills[family];if(adapter&&typeof adapter.motionLibrary==='function'){try{for(const recipe of await adapter.motionLibrary())known.add(recipe.id)}catch{}}}
     reviewWarnings.push(...motionCoverage(artifact,known,families.join('+')));
    }
    artifact.source=artifactManifest.source;artifact.previewPath=artifactManifest.preview;artifact.requireAudio=Boolean(artifact.narrationAsset);
    if(project.revisions.plan){
     reviewWarnings.push(...planCoverageWarnings(artifact,project.revisions.plan.plan));
     reviewWarnings.push(...assetCoverageWarnings(artifact,project.revisions.plan.plan,(project.assetManifest?.assets||[]).map((asset:any)=>asset.relativePath)));
    }
    if(prior?.artifact&&targetSceneId){
     try{sameOtherScenes(artifact,prior.artifact,targetSceneId)}
     catch(error:any){throw new Error(error.message+'。如确需改动其他镜头，请返修整个分镜而不是单镜返修')}
    }
    artifact.reviewWarnings=[...new Set(reviewWarnings)];
    const keyframesHash=await ctx.fingerprint(cwd,artifact,artifactManifest);
    if(project.revisions.keyframes){project.revisionHistory||=[];project.revisionHistory.push({stage:'keyframes',revision:project.revisions.keyframes})}
    project.revisions.keyframes={artifactManifest,artifactAdapterId:config.artifact,artifact,cwd,jobId:job.id,hash:keyframesHash,provenance:{agentId:agent.id,skillId:skill.id},createdAt:new Date().toISOString()};
    await writeFile(path.join(metaDir,'storyboard.json'),JSON.stringify(project.revisions.keyframes,null,2));
    await ctx.syncWorkspace(projectDir,project,onLog);
    // Keyframes are an internal fast stage: continue straight into the first-shot
    // pilot and let the user review keyframes + pilot together in one checkpoint.
    job.status='completed';ctx.store.job(job);
    ctx.enqueue(project,'storyboard',job.sessionId?{sessionId:job.sessionId}:{});
    return false;
   }else{
    const collector=ctx.artifacts[config.artifact];
    await ensureNativePublicAssets(cwd);
    const artifactManifest=await collector.collect(cwd,job.stage).catch((error:any)=>{
     // A missing index/storyboard is the agent's output problem, not a platform
     // fault: keep the raw reason so the summary asks for a concrete fix.
     throw new Error(`Agent 没有产出可渲染的产物：${error.message}`);
    });
    await writeFile(path.join(metaDir,'manifest.json'),JSON.stringify(artifactManifest,null,2));
    artifactManifest.adapterId=config.artifact;
    const artifact=artifactManifest.storyboard;
    const nativeWorkflow=skill.nativeWorkflow||null;
    const artifactWarnings:string[]=[];
    if(nativeWorkflow?.requiresShotbook&&!artifactManifest.shotbook)artifactWarnings.push('缺少 Skill 要求的 SHOTBOOK：studio-artifacts.json 未索引 SHOTBOOK 文件（继续渲染，请在审核时确认）');
    if(nativeWorkflow?.engine==='native'&&(artifactManifest.engine!=='native'||!artifactManifest.source))artifactWarnings.push('该 Skill 通常要求原生 Remotion 工程，本次产物未提供原生工程索引（按现有产物继续渲染）');
    // A project that ships storyboard + timeline data is rendered by the one
    // shared engine. Skills that emit their own Remotion project keep the
    // native path; both are real renders, never a stand-in.
    // The plan is where the narration audio is identified; use it when the
    // storyboard did not repeat it, so the shared engine still gets the voice.
    if(!artifact.narrationAsset&&project.revisions.plan?.plan?.understanding?.narrationAsset)artifact.narrationAsset=project.revisions.plan.plan.understanding.narrationAsset;
    let timelineProject:any=null;
    if(artifactManifest.engine==='timeline'){
     // A Skill may ship a timeline sidecar; if it ships nothing but a
     // storyboard, the timeline is derived from the storyboard and flagged as
     // structural placeholder rather than pretending to be finished design.
     timelineProject=await buildTimelineProject({cwd,storyboard:artifact,assetManifest:project.assetManifest}).catch((error:any)=>{
      throw new Error(`时间轴编译失败：${error.message}。请检查 storyboard.json 与 timeline.json 的镜头 id/时长/图层是否一致`);
     });
     artifact.timeline=timelineProject.timeline;
     artifact.renderEngine='timeline';
     artifact.timelineWarnings=timelineProject.warnings;
     artifact.placeholderScenes=timelineProject.placeholderScenes;
    }else if(artifactManifest.engine==='comp'){
     artifact.renderEngine='comp';
     artifact.compPath=artifactManifest.comp;
     artifact.compAudio=artifactManifest.audio;
     artifact.compRenderer=typeof skill?.compRenderer==='function'?await skill.compRenderer():null;
    }else{
     artifact.renderEngine='native';
    }
    skill.validateOutput(artifact,job.stage);
    if(nativeWorkflow?.enforceMotionSources){
     const targetScenes=job.stage==='production'?artifact.scenes:artifact.scenes.slice(0,1);
     const missing:string[]=[];
     for(const scene of targetScenes)for(const ref of scene.motionRefs||[]){const id=typeof ref==='string'?ref:ref?.id;if(id&&!artifactManifest.motionSources?.[id])missing.push(`${scene.id}: ${id}`)}
     if(missing.length)artifactWarnings.push('以下动效卡已声明复用，但 studio-artifacts.json.motionSources 未登记工程内卡片源码：'+missing.join('、'));
    }
    const reviewWarnings:string[]=[...(artifact.timelineWarnings||[]),...artifactWarnings];
    if(artifact.scenes.some((scene:any)=>scene.motionRefs?.length)){
     const families=[config.skill,...(presetNeedsMotion(project.preset)?[report?.motionSkill?.id].filter(Boolean):[])];
     const known=new Set<string>();
     for(const family of families){const adapter=ctx.skills[family];if(adapter&&typeof adapter.motionLibrary==='function'){try{for(const recipe of await adapter.motionLibrary())known.add(recipe.id)}catch{}}}
     const coverage=motionCoverage(artifact,known,families.join('+'));
     reviewWarnings.push(...coverage);
    }
    artifact.source=artifactManifest.source;artifact.previewPath=artifactManifest.preview;artifact.requireAudio=Boolean(artifact.narrationAsset);
    if(job.stage==='storyboard'){
     const missingKeyframes=artifact.scenes.filter((scene:any)=>!Array.isArray(scene.keyframes)||!scene.keyframes.length).map((scene:any)=>scene.id);
     if(missingKeyframes.length)reviewWarnings.push(`以下镜头缺少多节点关键帧设计（对应问题场景/片段不只开头）：${missingKeyframes.join('、')}。可在返修意见中要求补齐每镜入场/中段/落定关键帧`);
    }
    if(project.revisions.plan){
     // Gaps are surfaced at review and handed back on revision; they don't
     // stop the rest of the film from being produced and judged.
     reviewWarnings.push(...planCoverageWarnings(artifact,project.revisions.plan.plan));
     reviewWarnings.push(...assetCoverageWarnings(artifact,project.revisions.plan.plan,(project.assetManifest?.assets||[]).map((asset:any)=>asset.relativePath)));
    }
    // A per-scene repair may not silently rewrite the other approved scenes.
    // This is an integrity error, so it fails the job with a precise diff list.
    if(job.stage==='storyboard'&&prior?.artifact&&targetSceneId){
     try{sameOtherScenes(artifact,prior.artifact,targetSceneId)}
     catch(error:any){throw new Error(error.message+'。如确需改动其他镜头，请返修整个分镜而不是单镜返修')}
    }
    // A targeted production repair may not silently rewrite other scenes.
    if(job.stage==='production'&&job.repairOnly&&job.sceneId&&prior?.artifact){
     try{sameOtherScenes(artifact,prior.artifact,job.sceneId)}
     catch(error:any){throw new Error(error.message+'。单镜返修只能修改指定镜头；如确需改动其他镜头，请提交整片返修')}
    }
    if(job.stage==='production'){
     const unfinished=artifact.scenes.filter((scene:any)=>/待制作|占位|placeholder/i.test(scene.design||'')||/placeholder/i.test(scene.implementation?.componentId||'')).map((scene:any)=>scene.id);
     if(unfinished.length)reviewWarnings.push(`以下镜头仍留有待制作或占位标记：${unfinished.join('、')}`);
    }
    await mkdir(path.join(cwd,'.studio-render'),{recursive:true});
    const quality=await validateMediaPlan(cwd,artifact,project.assetManifest,artifactManifest);
    if(quality?.warnings?.length)reviewWarnings.push(...quality.warnings);
    artifact.reviewWarnings=[...new Set(reviewWarnings)];
    await ctx.fingerprint(cwd,artifact,artifactManifest);
    setState(project,'PRODUCTION',x=>ctx.store.save(x));
    const renderResult:any=await ctx.renderer.render(cwd,artifact,path.join(cwd,'.studio-render/preview.mp4'),job.stage==='storyboard'?'pilot':'preview');
    if(renderResult?.warnings?.length)artifact.reviewWarnings=[...new Set([...(artifact.reviewWarnings||[]),...renderResult.warnings])];
    const visualQa=await runVisualQa(path.join(cwd,'.studio-render/preview.mp4'),artifact,path.join(cwd,'.studio-tmp','visual-qa'));
    if(visualQa.warnings.length)artifact.reviewWarnings=[...new Set([...(artifact.reviewWarnings||[]),...visualQa.warnings])];
    artifact.visualQa={ok:visualQa.ok,warnings:visualQa.warnings,blackFrameCount:visualQa.blackFrameCount,checkedAt:new Date().toISOString()};
    if(ctx.abort.signal.aborted)throw new Error('用户取消');
    const styleFrames=job.stage==='storyboard'&&ctx.renderer.styleFrames?await ctx.renderer.styleFrames(path.join(cwd,'.studio-render/preview.mp4'),artifact.scenes[0].durationFrames,artifact.fps,path.join(cwd,'.studio-render/style-frames')):[];
    if(project.revisions[job.stage]?.quality){project.revisionHistory||=[];project.revisionHistory.push({stage:job.stage,revision:project.revisions[job.stage]})}
    project.revisions[job.stage]={artifactManifest,artifactAdapterId:config.artifact,quality,pilot:job.stage==='storyboard',styleFrames:styleFrames.map((_,i)=>`style-${i+1}.jpg`),artifact,cwd,jobId:job.id,hash:await ctx.fingerprint(cwd,artifact,artifactManifest),provenance:{agentId:agent.id,skillId:skill.id},createdAt:new Date().toISOString()};
    await writeFile(path.join(metaDir,job.stage==='storyboard'?'storyboard.json':'render-manifest.json'),JSON.stringify(project.revisions[job.stage],null,2));
    await ctx.syncWorkspace(projectDir,project,onLog);
    if(ctx.library){
     try{
      const ingested=await absorbStageIntoLibrary({library:ctx.library,project,cwd,projectDir,uploadsRoot:ctx.uploadsRoot,job,artifactManifest,onLog});
      job.libraryIngest={added:ingested?.added||0,deduplicated:ingested?.deduplicated||0,fonts:ingested?.fonts||0,found:ingested?.found||0,errors:ingested?.errors||0};
      await writeLibraryIndex({library:ctx.library,root:ctx.library.root});
     }catch(error:any){job.libraryIngest={error:error.message};onLog(`\n[素材库] 入库失败（不影响项目）：${error.message}\n`)}
    }
    await cp(path.join(cwd,'.studio-render/preview.mp4'),path.join(projectDir,'previews',job.id+'.mp4'));
    for(const [i,file] of styleFrames.entries())await cp(file,path.join(projectDir,'previews',`${job.id}-style-${i+1}.jpg`));
    await ctx.syncWorkspace(projectDir,project,onLog);
    if(job.noteId){
     const note=project.review?.notes?.find((item:any)=>item.id===job.noteId);
     if(note){const at=new Date().toISOString();note.status='待看';note.progressStage='整片已重渲，等待人工复核';note.stageAt=at;note.doneAt=at;note.updatedAt=at;note.log.push({at,stage:'整片已重渲，等待人工复核',owner:note.owner||''})}
    }
    if(job.stage==='storyboard'){
     ctx.openCheckpoint(project,'storyboard');
     setState(project,'PRODUCTION',x=>ctx.store.save(x));
    }else{
     ctx.openCheckpoint(project,'delivery');
     setState(project,'DELIVERY_REVIEW',x=>ctx.store.save(x));
    }
   }
 return true;
}
