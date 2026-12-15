import React,{useEffect,useState} from 'react';
import {AgentActivity} from './AgentActivity';

const jobStageLabels:Record<string,string>={analysis:'素材分析',plan:'创作方案',keyframes:'关键帧与分镜',storyboard:'首镜样片',production:'整片制作','editor-preview':'预览更新',export:'高清导出',conversation:'对话处理'};
const jobStatusLabels:Record<string,string>={running:'执行中',queued:'排队中',waiting:'等待输入',completed:'已完成',failed:'失败',cancelled:'已取消'};

function statusText(project:any,working:boolean){
 if(project.status==='FAILED')return project.error||'任务失败';
 if(project.status==='COMPLETED')return '项目已完成，可下载高清成片';
 if(project.status==='PLAN_REVIEW')return '方案已生成，等待你审核确认';
 if(project.status==='PRODUCTION'&&project.checkpoints?.keyframes?.status==='pending')return '关键帧与分镜草案已生成，等待你确认后才会触碰 Remotion';
 if(project.status==='PRODUCTION'&&project.revisions?.keyframes&&!project.revisions?.storyboard)return '关键帧已确认，正在生成首镜 Remotion 样片';
 if(project.status==='DELIVERY_REVIEW')return '成片预览已生成，等待你审核后导出';
 if(project.status==='WAITING_INPUT')return 'Agent 正在等待你的回答';
 if(project.status==='REVISION_REQUIRED')return '正在处理返修内容';
 if(project.status==='CREATED')return '准备开始分析素材';
 if(project.status==='ANALYZING')return '正在扫描素材、提取关键帧与字幕信息';
 if(project.status==='PLANNING')return 'Skill 正在生成快速预演草稿：口播稿/字幕、素材用途与粗粒度镜头；静态预览帧由平台同步合成';
 if(project.status==='PRODUCTION')return '正在按已批准分镜制作成片';
 return working?'后台任务正在执行':'等待下一步操作';
}

export function ProjectProgress({project:p}:{project:any}){
 const [now,setNow]=useState(Date.now());
 useEffect(()=>{const timer=setInterval(()=>setNow(Date.now()),1000);return()=>clearInterval(timer)},[]);
 const jobs=p.jobs||[];
 const steps=[
  {title:'素材分析',hint:'扫描素材、关键帧与字幕',check:Boolean(p.assetManifest)||jobs.some((job:any)=>job.stage==='analysis'&&job.status==='completed')},
  {title:'创作预演',hint:'Skill 整理口播稿与分镜草案',check:Boolean(p.revisions?.plan)},
  {title:'预演确认',hint:'确认静态预览帧与镜头草案',check:p.checkpoints?.plan?.status==='approved'},
  {title:'关键帧确认',hint:'确认每镜关键帧与分镜 JSON，不触碰 Remotion',check:p.checkpoints?.keyframes?.status==='approved'||(!p.revisions?.keyframes&&Boolean(p.revisions?.storyboard))},
  {title:'首镜样片',hint:'确认首镜 Remotion 样片',check:p.checkpoints?.storyboard?.status==='approved'||Boolean(p.checkpoints?.delivery)||['DELIVERY_REVIEW','COMPLETED'].includes(p.status)},
  {title:'整片制作',hint:'按已批准分镜一次完成整片，可针对单镜返修',check:Boolean(p.revisions?.production)||['DELIVERY_REVIEW','COMPLETED'].includes(p.status)},
  {title:'成片审核与导出',hint:'审核成片后导出高清 MP4',check:p.status==='COMPLETED'},
 ];
 const firstUnchecked=steps.findIndex(step=>!step.check);
 const allDone=firstUnchecked===-1;
 const failed=p.status==='FAILED';
 const activeIndex=allDone?steps.length-1:firstUnchecked;
 const doneCount=steps.filter(step=>step.check).length;
 const currentJob=jobs.filter((job:any)=>['running','queued','waiting'].includes(job.status)).at(-1)||(failed?jobs.filter((job:any)=>job.status==='failed').at(-1):undefined);
 const waitingReview=p.status==='PRODUCTION'&&(p.checkpoints?.keyframes?.status==='pending'||p.checkpoints?.storyboard?.status==='pending');
 const working=(['ANALYZING','PLANNING','PRODUCTION','REVISION_REQUIRED'].includes(p.status)&&!waitingReview)||jobs.some((job:any)=>['running','queued'].includes(job.status));
 let percent=allDone?100:Math.round((doneCount+(working?0.45:0))/steps.length*100);
 if(p.status==='CREATED')percent=Math.max(3,percent);
 if(failed)percent=Math.max(percent,Math.round(doneCount/steps.length*100));
 const headline=failed?'制作中断':p.status==='COMPLETED'?'全部完成':`${steps[Math.min(activeIndex,steps.length-1)].title}${working?' · 进行中':''}`;
 return <section className={`project-progress ${failed?'failed':''} ${working?'working':''}`} aria-label="项目进度">
  <div className="progress-head">
   <div>
    <span className="eyebrow">PROJECT PROGRESS</span>
    <h3>{headline}</h3>
    <p className="muted">{statusText(p,working)}</p>
   </div>
   <div className="progress-percent" aria-label={`完成 ${percent}%`}><strong>{percent}</strong><span>%</span></div>
  </div>
  <div className="progress-bar" role="progressbar" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}>
   <div className="progress-bar-fill" style={{width:`${percent}%`}}/>
  </div>
  <ol className="progress-steps">
   {steps.map((step,index)=>{
    const state=step.check?'done':index===activeIndex?(failed?'error':'active'):'pending';
    return <li key={step.title} className={`progress-step ${state}`}>
     <span className="progress-dot" aria-hidden="true">{state==='done'?'✓':state==='error'?'!':index+1}</span>
     <div><strong>{step.title}</strong><small>{step.hint}</small></div>
    </li>;
   })}
  </ol>
  {currentJob&&<div className={`current-job ${currentJob.status}`} role="status">
   <div className="current-job-line">
    <span className="pulse-dot" aria-hidden="true"/>
    <strong>{jobStageLabels[currentJob.stage]||currentJob.stage}</strong>
    <span className={`job-pill ${currentJob.status}`}>{jobStatusLabels[currentJob.status]||currentJob.status}</span>
    {currentJob.sceneId&&<span className="muted">镜头 {currentJob.sceneId}</span>}
    {currentJob.createdAt&&<span className="job-elapsed">{currentJob.status==='running'||currentJob.status==='waiting'?`已用 ${Math.floor(Math.max(0,now-new Date(currentJob.createdAt).getTime())/1000/60)}:${String(Math.floor(Math.max(0,now-new Date(currentJob.createdAt).getTime())/1000)%60).padStart(2,'0')}`:`耗时 ${currentJob.finishedAt?(()=>{const seconds=Math.max(0,(new Date(currentJob.finishedAt).getTime()-new Date(currentJob.createdAt).getTime())/1000);return `${Math.floor(seconds/60)}:${String(Math.floor(seconds%60)).padStart(2,'0')}`})():'—'}`}</span>}
    {currentJob.status==='failed'&&currentJob.error&&<span className="current-job-error">{String(currentJob.error).split('\n')[0].slice(0,180)}</span>}
   </div>
   {(currentJob.status==='running'||currentJob.status==='queued'||currentJob.status==='waiting')&&<div className="indeterminate-bar" aria-hidden="true"><span/></div>}
   <AgentActivity job={currentJob} limit={3}/>
  </div>}
  <p className="progress-footnote muted">已完成 {doneCount} / {steps.length} 个阶段{p.status==='COMPLETED'?'':'，审批通过后才会进入下一阶段'}</p>
 </section>;
}
