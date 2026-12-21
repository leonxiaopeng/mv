import {mkdir,writeFile,cp} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {relativeAssetPath} from '../../../../packages/shared/src/assets.ts';
import {planContract} from '../../../../packages/shared/src/contracts.ts';
import {contextPath,ensureContextDir,ensureRuntimeDir,runtimePath} from '../workflow/context.ts';
import {compactAgentManifest,compactMessages,interactionAnswerLabels} from '../workflow/agent-view.ts';
import {presetGuidanceNote} from '../skills/presets.ts';
import {prepareSoundTools} from '../skills/sound-tools.ts';
import {sourceDiscipline} from '../workflow/prompts.ts';
import {prepareProjectReference,materialReferenceNote} from '../breakdown/study.ts';
import {hasReferenceBreakdown,injectReferenceBreakdown} from '../breakdown/reference.ts';
import {injectStyleContext,styleLibraryNote} from '../styles/library.ts';
import {writeMotionRegistry} from '../artifacts/motion-registry.ts';
import {assetFinderPath,pageCapturePath} from '../workflow/agent-view.ts';
import {materialCreatePrompt} from './prompt.ts';

// 素材创作内置流程的 Agent 执行：一个连续会话，平台只给阶段边界与适配契约。
const materialCheckPath=fileURLToPath(new URL('../../../../scripts/check-material-draft.mjs',import.meta.url));
const materialScaffoldPath=fileURLToPath(new URL('./scaffold',import.meta.url));
const materialToolsNote='共享资源（按需使用）：public/assets/，skills_producer/context/ 下的 asset-manifest.json、library-index.json、sound-tools.json、sound-library.json、asset-finder.mjs、page-capture.mjs、check-material-draft.mjs（初稿自检）、scaffold/（最小可运行 NMT 示例工程，可复制到工作目录后按素材改写）；共享运行时通过 STUDIO_RUNTIME_MODULES / NODE_PATH 提供，浏览器通过 CHROME_PATH 提供。配音效先读 sound-tools.json：按注册表的可修改角色/偏好选择可用工具并读取其入口说明（若已安装）；先检索项目 audio/sfx-index.json 与共享素材库，无合适候选才生成，记录查询、候选及不采用原因；工具不可用则降级继续并如实报告未检查项。';
export async function runMaterialAgent({ctx,project,job,cwd,projectDir,onLog,stageOverride}:{ctx:any;project:any;job:any;cwd:string;projectDir:string;onLog:(text:string)=>void;stageOverride?:string}){
 const config=project.config[job.stage]||project.config.plan||{};
 // 素材创作不用任何 Skill：只选执行器（LLM Agent），任务书由平台直接生成。
 const agent=ctx.agents[config.agent];
 if(!agent)throw new Error('未配置可用的执行器：'+(config.agent||'（空）'));
 const skillKey=config.skill||'platform';
 const phase=(text:string)=>onLog(`\n[素材创作] ${text}（${new Date().toLocaleTimeString('zh-CN',{hour12:false})}）\n`);
 phase('检查执行器与素材环境');
 await agent.check();
 await ensureContextDir(cwd);await ensureRuntimeDir(cwd);
 if(project.assetsDirty){phase('扫描上传素材并提取确定性元数据');project.assetManifest=await ctx.refreshAssetManifest(project,projectDir);delete project.assetsDirty}
 phase('准备 Agent 上下文（只复用已存在的素材副本）');
 await ctx.prepareAgentAssets(project,cwd);
 await writeFile(contextPath(cwd,'creative-plan.json'),JSON.stringify(planContract(project.revisions.plan?.plan||{}),null,2)).catch(()=>{});
 if(project.assetManifest)await ctx.writeAgentManifest(cwd,project.assetManifest);
 const liveScript=project.script||null;
 if(liveScript)await writeFile(path.join(cwd,'creative-script.json'),JSON.stringify(liveScript,null,2));
 await prepareProjectReference({project,cwd,breakdown:ctx.breakdown,onLog});
 // 平台校验与共享工具复制到任务上下文：Agent 写完初稿可直接运行自检，不必读平台源码。
 await cp(assetFinderPath,contextPath(cwd,'asset-finder.mjs')).catch(()=>{});
 await writeFile(contextPath(cwd,'asset-finder.json'),JSON.stringify({prefix:project.sourceFolder||''},null,2)).catch(()=>{});
 await cp(pageCapturePath,contextPath(cwd,'page-capture.mjs')).catch(()=>{});
 await cp(materialCheckPath,contextPath(cwd,'check-material-draft.mjs')).catch(()=>{});
 // 最小可运行示例（NMT 每镜入口 + 4 个 JSON）：Agent 复制改造成本远低于读平台源码反推契约。
 await cp(materialScaffoldPath,contextPath(cwd,'scaffold'),{recursive:true,force:true}).catch(()=>{});
 const styleContext=await injectStyleContext(cwd,project.template?.style).catch(()=>null);
 const soundDirs=await prepareSoundTools(cwd);
 const readDirs=[...new Set([...soundDirs,ctx.library?.root].filter(Boolean) as string[])];
 // 素材创作没有外部 Skill 动效卡：写空的注册表让 Agent 知道无卡片可引用。
 await writeMotionRegistry(cwd,{skillId:null,cards:[],root:null}).catch(()=>{});
 const messages=compactMessages(ctx.store.messages(project.id));
 const answered=ctx.store.interactions(project.id).filter((item:any)=>item.status==='answered').map((item:any)=>({stage:item.stage,type:item.type,question:item.question,answer:item.answer,answerLabels:interactionAnswerLabels(item,item.answer)})).slice(-8);
 if(!job.sessionId&&project.agentSession&&project.agentSession.agent===agent.id&&project.agentSession.skill===skillKey&&project.agentSession.sessionId)job.sessionId=project.agentSession.sessionId;
 const stage=stageOverride||job.stage;
 const task:any={
  id:job.id,stage,skillId:null,brief:project.brief,aspect:project.aspect,preset:project.preset,
  assetManifest:compactAgentManifest(project.assetManifest),
  assets:(project.assets||[]).map(relativeAssetPath),
  styleReferences:(project.styleReferences||[]).map((reference:any)=>({name:reference.name,path:'public/assets/'+reference.relativePath})),
  template:project.template||null,renderTarget:project.template?.renderTarget||'nmt',
  sourceFolder:project.sourceFolder,script:liveScript,
  referenceSource:project.referenceSource||null,
  referenceBreakdown:hasReferenceBreakdown(project.referenceBreakdown)?project.referenceBreakdown.meta:null,
  feedback:job.sceneId?project.feedback.filter((entry:any)=>(entry.sceneId||null)===job.sceneId):project.feedback,
  scriptParagraph:job.scriptParagraph||null,
  model:config.model,conversation:messages,answeredInteractions:answered,sessionId:job.sessionId,
  mixManifest:job.mixManifest||null,
 };
 // 每条待处理反馈只交给 Agent 本轮属于本次任务的最新一条；其余标明避免重复处理。
 if(stage==='draft-update'&&job.feedbackItem){
  task.feedback=[job.feedbackItem];
 }else if(stage==='plan'||stage==='audio-review'){
  task.feedback=[];
 }
 const contextFile='skills_producer/context/task.json';
 const promptTask={...task,contextFile};
 await writeFile(contextPath(cwd,'task.json'),JSON.stringify({...task,assetManifest:undefined,approvedPlan:project.revisions.plan?planContract(project.revisions.plan.plan):null,control:{builtin:true,preset:project.preset}},null,2));
 const referenceNote=materialReferenceNote(project);
 const presetNote=presetGuidanceNote(project.preset);
 const styleNote=styleLibraryNote(project.template?.style?{...project.template.style,_hasStyleDoc:Boolean(styleContext?.rules),_hasPoster:Boolean(styleContext?.poster)}:null);
 const commonPrompt=`\n用户需求：${task.brief}\n任务上下文：${contextFile}\n${materialToolsNote}\n【素材创作 · 内置流程】直接依据 public/assets/ 中的用户素材（尤其口播、字幕、图片、视频）与文字需求创作，不依赖参考视频或拆片；不要中途停下来等待确认，不要使用交互协议；缺失信息写入 creative-plan.json 的 assets.needs 与 draft-issues.json，未提供配音时不依赖语音合成，产出无口播初稿并列出配音缺口。${presetNote}${referenceNote}${styleNote}${sourceDiscipline}\n【平台边界】只在当前项目工作目录写入；平台控制代码、数据库和审批记录由平台管理，审批由用户完成；工具安装目录只读。`;
 const resumable=typeof job.sessionId==='string';
 const freshPrompt=async()=>materialCreatePrompt(promptTask,false)+commonPrompt;
 const prompt=resumable?materialCreatePrompt(promptTask,true)+commonPrompt:await freshPrompt();
 const onSession=(sessionId:string)=>{
  if(job.sessionId===sessionId)return;
  job.sessionId=sessionId;ctx.store.job(job);
  project.agentSession={agent:agent.id,skill:skillKey,sessionId,stage,jobId:job.id,at:new Date().toISOString()};
  ctx.store.save(project);
 };
 const started=Date.now();
 const transcriptPath=runtimePath(cwd,'agent-transcript.log');
 // 内置素材创作不读取任何外部 Skill/插件：精简挂载（不链接 skills/commands/plugins），
 // 减少每轮上下文与 Agent 去读无关 Skill 文档的倾向。
 phase('开始一次性生成方案、分镜、HTML 初稿与声音清单');
 const result=await agent.execute(task,{cwd,prompt,onLog,signal:ctx.abort.signal,readDirs,onSession,fallbackPrompt:freshPrompt,minimalResources:true});
 phase('Agent 已返回，开始平台自检与初稿预览');
 job.agentDurationMs=Date.now()-started;ctx.store.job(job);
 if(result?.sessionId){
  job.sessionId=result.sessionId;
  project.agentSession={agent:agent.id,skill:skillKey,sessionId:result.sessionId,stage,jobId:job.id,at:new Date().toISOString()};
  ctx.store.job(job);ctx.store.save(project);
 }
 for(const message of ctx.store.messages(project.id).filter((entry:any)=>entry.status==='queued'))ctx.store.updateMessage({...message,status:'delivered',taskId:job.id});
 if(result?.summary)ctx.store.message({id:(await import('node:crypto')).randomUUID(),projectId:project.id,taskId:job.id,role:'agent',text:result.summary,createdAt:new Date().toISOString()});
 // 内置流程不暂停：Agent 若输出了交互请求，记录下来进入问题清单，由用户集中审稿时回复。
 if(result?.interaction){project.draftInteractions=Array.isArray(project.draftInteractions)?project.draftInteractions:[];project.draftInteractions.push({stage,question:result.interaction.question||'',options:result.interaction.options||[],at:new Date().toISOString()});ctx.store.save(project)}
 await mkdir(path.dirname(transcriptPath),{recursive:true});
 await writeFile(transcriptPath,`agent=${agent.id} stage=${stage} finished=${new Date().toISOString()}\n`);
 return result||{};
}
