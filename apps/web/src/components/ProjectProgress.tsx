import {isScriptFirstProject} from '../../../../packages/shared/src/review';
import {useEffect,useState} from 'react';
import {parseRenderProgress} from './render-progress';

const jobStageLabels:Record<string,string>={analysis:'素材分析',plan:'脚本与分镜方案','draft-update':'局部更新与初稿预览',keyframes:'关键帧',storyboard:'分镜与首镜样片',production:'整片制作','audio-review':'音频校准（earshot）',export:'高清导出','editor-preview':'预览更新','preview-refresh':'重新合成整片预览','workbench-preview':'同步工作台修改','review-repair':'单镜返修',conversation:'对话处理'};
const jobStatusLabels:Record<string,string>={running:'执行中',queued:'排队中',waiting:'等待输入',completed:'已完成',failed:'失败',cancelled:'已取消'};

function pendingCheckpoint(project:any){
 return Object.values(project.checkpoints||{}).find((checkpoint:any)=>checkpoint?.status==='pending') as any;
}
function flowOf(project:any){return Array.isArray(project?.flow)&&project.flow.length?project.flow:['plan','keyframes','storyboard','production']}
function statusText(project:any,working:boolean){
 const pending=pendingCheckpoint(project),flow=flowOf(project);
 if(project.status==='FAILED')return project.error||'任务失败';
 if(project.status==='COMPLETED')return project.deliveryMode==='preview'?'网页演示已交付，不含高清 MP4':'项目已完成，可下载高清成片';
  if(project.status==='PLAN_REVIEW'){const checkpoint=project.checkpoints?.plan;return `${checkpoint?.title||'创作方案'}已生成，视频预览将在批准后渲染；等待你审核确认`}
 if(project.status==='PRODUCTION'&&pending)return `${pending.title||'当前节点'}已生成，等待你确认`;
 if(project.status==='PRODUCTION'&&flow.includes('storyboard')&&project.revisions?.keyframes&&!project.revisions?.storyboard)return '正在制作首镜实现';
 if(project.status==='DELIVERY_REVIEW'){const checkpoint=project.checkpoints?.delivery;if(project.revisions?.production?.exportable===false)return `${checkpoint?.title||'成片交付审核'}：当前仅可审阅网页演示，尚无可验证的高清导出工程`;return `${checkpoint?.title||'成片交付审核'}：整片预览已生成，等待你复核后导出`}
 if(project.status==='WAITING_INPUT')return 'Agent 正在等待你的回答';
 if(project.status==='REVISION_REQUIRED')return '正在处理返修内容';
 if(project.status==='CREATED')return '准备开始分析素材';
 if(project.status==='ANALYZING')return '正在扫描素材、提取关键帧与字幕信息';
 if(project.status==='PLANNING')return 'Skill 正在按自身流程生成创作方案';
 if(project.status==='PRODUCTION')return 'Skill 正在按已批准流程制作';
 return working?'后台任务正在执行':'等待下一步操作';
}

export function ProjectProgress({project:p}:{project:any}){
 const calls=(p.jobs||[]).flatMap((job:any)=>job.agentCalls||[]);
 const count=(...keys:string[])=>calls.reduce((sum:number,call:any)=>sum+Number(keys.map(key=>call.usage?.[key]).find(value=>value!==undefined)||0),0);
 const subtitle=(p.revisions?.production||p.revisions?.plan)?.quality?.subtitleConsistency;
 const evidence=p.revisions?.production?.quality?.sceneResults;
 const failedShots=p.status==='FAILED'?(p.jobs||[]).filter((job:any)=>job.failedScenes?.length).at(-1)?.failedScenes:null;
 const engineering=<div className="engineering-summary">
  {calls.length>0&&<small>AI 执行 {calls.length} 轮{count('request_count')>0?' · 已记录模型请求 '+count('request_count')+' 次':''} · 已记录输入 {count('input_tokens','inputTokens')} · 输出 {count('output_tokens','outputTokens')} · 缓存输入 {count('cached_input_tokens','cache_read_input_tokens','cacheReadInputTokens')}{calls.some((call:any)=>!call.usage||call.agent==='codex'&&call.usage.scope!=='turn')?' · 部分调用缺少完整用量记录':''}</small>}
  {failedShots&&<p className="error">失败镜头 {failedShots.join("、")}，重试会核对并复用已完成的有效镜头。</p>}
  {subtitle&&<p className={['mismatch','error'].includes(subtitle.status)?'error':'muted'}>{subtitle.detail}</p>}
  {evidence?.length>0&&<small>已核验 {evidence.filter((item:any)=>item.verified).length} 个镜头 · 复用 {evidence.filter((item:any)=>item.status==='reused').length} 个</small>}
 </div>;
 const [now,setNow]=useState(Date.now());
 const [expanded,setExpanded]=useState(()=>{try{return localStorage.getItem('studio-progress-expanded')==='1'}catch{return false}});
 useEffect(()=>{const timer=setInterval(()=>setNow(Date.now()),1000);return()=>clearInterval(timer)},[]);
 const toggle=()=>setExpanded(value=>{const next=!value;try{localStorage.setItem('studio-progress-expanded',next?'1':'0')}catch{}return next});
 const jobs=p.jobs||[];
 const flow=flowOf(p),hasStoryboard=flow.includes('storyboard');
 const fallbackSteps=[
  {title:'素材分析',hint:'扫描素材、提取关键帧与字幕',check:Boolean(p.assetManifest)||jobs.some((job:any)=>job.stage==='analysis'&&job.status==='completed'),status:''},
  {title:'创作方案',hint:'由 Skill 生成方案、素材安排与镜头草案，并确认方案',check:p.checkpoints?.plan?.status==='approved',status:''},
  ...(hasStoryboard?[{title:'制作与审片',hint:'在审片工作台确认 Skill 的分镜检查点；通过后完成整片，可逐镜返修',check:Boolean(p.revisions?.production)||['DELIVERY_REVIEW','COMPLETED'].includes(p.status),status:''}]
   :[{title:'整片制作',hint:'按已批准方案完成整片制作并渲染预览',check:Boolean(p.revisions?.production)||['DELIVERY_REVIEW','COMPLETED'].includes(p.status),status:''}]),
  {title:p.deliveryMode==='preview'||p.revisions?.production?.exportable===false?'网页演示审核':'成片审核与导出',hint:p.deliveryMode==='preview'||p.revisions?.production?.exportable===false?'复核网页演示后明确确认仅交付演示（不导出 MP4）':'在审片工作台复核整片后导出高清 MP4',check:p.status==='COMPLETED',status:''},
 ];
 const skillPhases=isScriptFirstProject(p)?[]:p.skillWorkflow?.phases||[];
 const scriptSteps=[{title:'讨论导演脚本',hint:'与 AI 讨论内容、口播和画面',check:p.checkpoints?.plan?.status==='approved',status:''},{title:'确认关键帧',hint:'确认真实画面后才进入制作',check:p.checkpoints?.keyframes?.status==='approved',status:''},{title:'制作与审片',hint:'按镜修改并确认实际成片',check:p.checkpoints?.delivery?.status==='approved',status:''},{title:'导出',hint:'导出已批准版本',check:p.status==='COMPLETED',status:''}];
 const steps=isScriptFirstProject(p)?scriptSteps:skillPhases.length?skillPhases.map((phase:any)=>({title:phase.title,hint:phase.description||(phase.outputs||[]).join('、')||phase.platform||'',check:phase.status==='done',status:phase.status||''})):fallbackSteps;
 const firstUnchecked=steps.findIndex(step=>!step.check);
 const allDone=firstUnchecked===-1;
 const failed=p.status==='FAILED';
 const activeFromPhases=skillPhases.length?steps.findIndex((step:any)=>step.status==='active'):-1;
 const activeIndex=allDone?steps.length-1:(activeFromPhases>=0?activeFromPhases:firstUnchecked);
 const doneCount=steps.filter(step=>step.check).length;
 const currentJob=jobs.filter((job:any)=>['running','queued','waiting'].includes(job.status)).at(-1)||(failed?jobs.filter((job:any)=>job.status==='failed').at(-1):undefined);
 const waitingReview=p.status==='PRODUCTION'&&Boolean(pendingCheckpoint(p));
 const working=(['ANALYZING','PLANNING','PRODUCTION','REVISION_REQUIRED'].includes(p.status)&&!waitingReview)||jobs.some((job:any)=>['running','queued'].includes(job.status));
 let percent=allDone?100:Math.round((doneCount+(working?0.45:0))/steps.length*100);
 if(p.status==='CREATED')percent=Math.max(3,percent);
 if(failed)percent=Math.max(percent,Math.round(doneCount/steps.length*100));
 const headline=failed?'制作中断':p.status==='COMPLETED'?'全部完成':`${(steps[Math.max(0,Math.min(activeIndex,steps.length-1))]?.title)||'处理中'}${working?' · 进行中':''}`;
 const frameProgress=currentJob?.status==='running'?parseRenderProgress(currentJob.log||''):null;
 const renderStatus=frameProgress?(
  frameProgress.done>=frameProgress.total?'画面帧已完成，正在编码与检查':
  `正在渲染 ${frameProgress.done}/${frameProgress.total} 帧 · ${frameProgress.percent}%${frameProgress.workers? ` · ${frameProgress.workers} 路并发`:''}${frameProgress.remainingMinutes? ` · 预计剩余 ${frameProgress.remainingMinutes} 分钟`:''}`
 ):null;
 const statusMessage=renderStatus||statusText(p,working);
 const recipeJob=currentJob?.recipe?.steps?.length?currentJob:(jobs.filter((job:any)=>job.recipe?.steps?.length).at(-1)||null);
 const recipeStateLabels:Record<string,string>={waiting:'待执行',running:'进行中',done:'完成',skipped:'跳过',failed:'失败'};
 if(!expanded)return <section className={`project-progress compact ${failed?'failed':''} ${working?'working':''}`} aria-label="项目进度">
  <div className="progress-compact-row">
   <span className="eyebrow">PROGRESS</span>
   <strong className="progress-compact-title">{headline}</strong>
   <span className="progress-compact-status muted" title={statusMessage}>{statusMessage}</span>
   <span className="progress-compact-percent" aria-label={`完成 ${percent}%`}>{percent}%</span>
   <span className="progress-compact-bar" aria-hidden="true"><i style={{width:`${percent}%`}}/></span>
   <button type="button" className="secondary progress-toggle" aria-expanded={false} onClick={toggle}>展开详情</button>
  </div>
  {engineering}
 </section>;
 return <section className={`project-progress ${failed?'failed':''} ${working?'working':''}`} aria-label="项目进度">
  <div className="progress-head">
   <div>
    <span className="eyebrow">PROJECT PROGRESS</span>
    <h3>{headline}</h3>
    <p className="muted">{statusMessage}</p>
   </div>
   <div className="progress-head-right">
    <div className="progress-percent" aria-label={`完成 ${percent}%`}><strong>{percent}</strong><span>%</span></div>
    <button type="button" className="secondary progress-toggle" aria-expanded={true} onClick={toggle}>收起为一行</button>
   </div>
  </div>
  <div className="progress-bar" role="progressbar" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}>
   <div className="progress-bar-fill" style={{width:`${percent}%`}}/>
  </div>
  <ol className="progress-steps">
   {steps.map((step,index)=>{
    const state=step.check?'done':index===activeIndex?(failed?'is-error':'active'):'pending';
    return <li key={`${index}-${step.title}`} className={`progress-step ${state}`}>
     <span className="progress-dot" aria-hidden="true">{state==='done'?'✓':state==='is-error'?'!':index+1}</span>
     <div><strong>{step.title}</strong><small>{step.hint}</small></div>
    </li>;
   })}
  </ol>
  {currentJob&&<div className={`current-job ${currentJob.status}`} role="status">
   <div className="current-job-line">
    <span className="pulse-dot" aria-hidden="true"/>
    <strong>{currentJob.stage==='export'&&!p.skillWorkflow?.phases?.some((phase:any)=>phase.platform==='export')?jobStageLabels.export:p.skillWorkflow?.phases?.find((phase:any)=>phase.platform===currentJob.stage)?.title||jobStageLabels[currentJob.stage]||currentJob.stage}</strong>
    <span className={`job-pill ${currentJob.status}`}>{jobStatusLabels[currentJob.status]||currentJob.status}</span>
    {currentJob.sceneId&&<span className="muted">镜头 {currentJob.sceneId}</span>}
    {currentJob.createdAt&&<span className="job-elapsed">{currentJob.status==='running'||currentJob.status==='waiting'?`已用 ${Math.floor(Math.max(0,now-new Date(currentJob.createdAt).getTime())/1000/60)}:${String(Math.floor(Math.max(0,now-new Date(currentJob.createdAt).getTime())/1000)%60).padStart(2,'0')}`:`耗时 ${currentJob.finishedAt?(()=>{const seconds=Math.max(0,(new Date(currentJob.finishedAt).getTime()-new Date(currentJob.createdAt).getTime())/1000);return `${Math.floor(seconds/60)}:${String(Math.floor(seconds%60)).padStart(2,'0')}`})():'—'}`}</span>}
    {currentJob.status==='failed'&&currentJob.error&&<span className="current-job-error">{String(currentJob.error).split('\n')[0].slice(0,180)}</span>}
   </div>
   {frameProgress?<div className="job-frame-progress"><p className="muted">{renderStatus}</p><div className="progress-bar" role="progressbar" aria-label="真实渲染进度" aria-valuemin={0} aria-valuemax={100} aria-valuenow={frameProgress.percent}><div className="progress-bar-fill" style={{width:`${frameProgress.percent}%`}}/></div></div>:
    (currentJob.status==='running'||currentJob.status==='queued'||currentJob.status==='waiting')&&<div className="indeterminate-bar" aria-hidden="true"><span/></div>}
  </div>}
  {recipeJob&&<ol className="recipe-steps" aria-label="制作节点">
   {recipeJob.recipe.steps.map((step:any)=><li key={step.id} className={`recipe-step ${step.state}`} title={step.evidence||step.detail||''}>
    <span className="recipe-dot" aria-hidden="true"/><strong>{step.label}</strong><small>{recipeStateLabels[step.state]||step.state}{step.detail?` · ${step.detail}`:''}</small>
   </li>)}
  </ol>}
  {engineering}
  <p className="progress-footnote muted">已完成 {doneCount} / {steps.length} 个阶段{p.status==='COMPLETED'?'':'，审批通过后才会进入下一阶段'}</p>
 </section>;
}
