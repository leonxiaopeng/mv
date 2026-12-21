import {useLayoutEffect,useRef,useState} from 'react';
import {
 mergeActivity,traceBlocks,activityFace,activityGroupKind,activityTarget,toolFileChanges,
 activityGroupSummary,thoughtLine,formatElapsed,
 type ActivityStep,type TraceBlock,
} from '../../../../packages/shared/src/activity';

export type AgentActivityEntry={kind:'message'|'command'|'done'|'error'|'info';text:string};

const compact=(value:any,max=180)=>{
 const text=String(value??'').replace(/\s+/g,' ').trim();
 return text.length>max?text.slice(0,max-1)+'…':text;
};

/** Legacy fallback for jobs recorded before activity events existed: turn the
 *  raw CLI log into a short summary. New jobs render from job.activity. */
export function parseAgentActivity(log:string,limit=6):AgentActivityEntry[]{
 const entries:AgentActivityEntry[]=[];
 const push=(kind:AgentActivityEntry['kind'],text:any)=>{
  const clean=compact(text);if(!clean)return;
  const last=entries[entries.length-1];
  if(last&&last.kind===kind&&last.text===clean)return;
  entries.push({kind,text:clean});
 };
 for(const raw of String(log||'').split(/\r?\n/)){
  const line=raw.trim();if(!line)continue;
  if(line.startsWith('{')){
   let event:any;
   try{event=JSON.parse(line)}catch{continue}
   if(event.type==='error'&&event.message)push('error',event.message);
   else if(event.type==='item.started'&&event.item?.type==='command_execution')push('command','执行命令：'+event.item.command);
   else if(event.type==='item.completed'&&event.item){
    if(event.item.type==='agent_message'&&event.item.text)push('message',event.item.text);
    else if(event.item.type==='command_execution'&&event.item.exit_code&&event.item.exit_code!==0)push('error','命令失败（退出码 '+event.item.exit_code+'）');
    else if(event.item.type==='error'&&event.item.message)push('error',event.item.message);
   }else if(event.type==='assistant'&&Array.isArray(event.message?.content)){
    const text=event.message.content.map((block:any)=>block?.type==='text'?block.text:'').filter(Boolean).join(' ');
    if(text)push('message',text);
   }else if(event.type==='result'&&typeof event.result==='string'&&event.result.trim())push('done',event.result);
   else if(event.type==='turn.started')push('info','开始新一轮思考');
   continue;
  }
  if(/^error/i.test(line)||/失败/.test(line))push('error',line);
  else if(line.startsWith('[')||/[一-鿿]/.test(line))push('info',line);
 }
 return entries.slice(-limit);
}

// —— Tiny inline icons (15px, currentColor) ———————————————————————
type IconProps={size?:number};
const Svg=({children,size=15}:IconProps&{children:any})=><svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{children}</svg>;
const Icons:Record<string,any>={
 thinking:()=><Svg><path d="M9 18h6"/><path d="M10 21h4"/><path d="M12 3a6 6 0 0 0-4 10.5c.6.6 1 1.4 1 2.5h6c0-1.1.4-1.9 1-2.5A6 6 0 0 0 12 3z"/></Svg>,
 command:()=><Svg><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 9l3 3-3 3"/><path d="M13 15h4"/></Svg>,
 read:()=><Svg><path d="M4 5a2 2 0 0 1 2-2h12v18H6a2 2 0 0 1-2-2z"/><path d="M8 7h6"/><path d="M8 11h6"/></Svg>,
 edit:()=><Svg><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/></Svg>,
 search:()=><Svg><circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3"/></Svg>,
 web:()=><Svg><circle cx="12" cy="12" r="9"/><path d="M3 12h18"/><path d="M12 3c3 3 3 15 0 18"/><path d="M12 3c-3 3-3 15 0 18"/></Svg>,
 plan:()=><Svg><path d="M8 6h13"/><path d="M8 12h13"/><path d="M8 18h13"/><path d="M3 6h.01"/><path d="M3 12h.01"/><path d="M3 18h.01"/></Svg>,
 image:()=><Svg><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2"/><path d="M21 16l-5-5-8 9"/></Svg>,
 tool:()=><Svg><path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 0 0 5.4-5.4l-2.8 2.8-2.8-2.8z"/></Svg>,
 error:()=><Svg><path d="M12 3l10 18H2z"/><path d="M12 10v5"/><path d="M12 18h.01"/></Svg>,
 chevron:()=><Svg size={13}><path d="M9 6l6 6-6 6"/></Svg>,
};
const IconForKind=({kind,size}:{kind:string;size?:number})=>{
 const Icon=Icons[kind]||Icons.tool;
 return <Icon size={size}/>;
};

const FILE_KIND_LABEL:Record<string,string>={add:'新增',update:'修改',delete:'删除'};

function Step({step}:{step:ActivityStep}){
 const face=activityFace(step);
 const target=activityTarget(step);
 const pending=step.startedAt!==undefined&&step.finishedAt===undefined;
 const failed=Boolean(step.failed)||step.kind==='error';
 const duration=typeof step.startedAt==='number'&&typeof step.finishedAt==='number'?step.finishedAt-step.startedAt:null;
 let label=face.done;
 if(step.kind==='thinking')label=pending?'正在思考':'已思考';
 else if(failed)label=step.kind==='error'?'执行出错':'执行失败';
 else if(pending)label=face.busy;
 else if(face.kind==='command'&&duration!==null&&duration>=1000)label=`已在${formatElapsed(duration)}内运行`;
 const thought=step.kind==='thinking'?thoughtLine(step.text||'',pending):'';
 const changes=step.kind==='tool'?toolFileChanges(step):[];
 const inputText=step.input!==undefined?(()=>{try{return JSON.stringify(step.input,null,2).slice(0,8000)}catch{return String(step.input)}})():'';
 const status=pending?'running':failed?'failed':'done';
 return <div className={`execution-step ${pending?'is-running':''} ${failed?'is-failed':''}`} data-kind={face.kind} data-status={status}>
  <span className="execution-step-icon"><IconForKind kind={failed&&step.kind==='tool'?'error':face.kind}/></span>
  <div className="execution-step-content">
   <details className={`execution-item ${face.kind==='command'?'execution-command':''}`}>
    <summary className="execution-step-title">
     <span>{label}</span>
     {thought&&<span className="execution-step-thought">{thought}</span>}
     {target&&step.kind!=='thinking'&&<span className={`execution-step-target ${['read','edit'].includes(face.kind)?'is-file':''}`} title={target}>{target}</span>}
     {failed&&<span className="execution-step-badge">失败</span>}
     <span className="execution-item-chevron"><IconForKind kind="chevron"/></span>
    </summary>
    <div className="execution-item-expanded">
     {duration!==null&&<small className="execution-duration">耗时 {formatElapsed(duration)}</small>}
     {step.kind==='thinking'?
      <pre className="execution-thought">{step.text||thought||'（暂无内容）'}</pre>
      :<div className="execution-item-body">
       {step.tool&&<div className="execution-tool-name">{step.tool}</div>}
       {step.detail&&<pre className="execution-detail">{step.detail}</pre>}
       {changes.length>0&&<ul className="execution-file-changes">
        {changes.map((change,index)=><li key={index+change.path}><span className="execution-file-name">{change.path}</span>{change.add!==undefined?<><span className="execution-add">+{change.add}</span><span className="execution-del">−{change.del??0}</span></>:<span className={`execution-file-kind kind-${change.kind}`}>{FILE_KIND_LABEL[change.kind]||change.kind}</span>}</li>)}
       </ul>}
       {inputText&&step.kind==='tool'&&!changes.length&&<pre className="execution-detail">{inputText}</pre>}
       {step.output&&<pre className="execution-detail execution-output">{step.output}</pre>}
      </div>}
    </div>
   </details>
  </div>
 </div>;
}

function StepList({steps}:{steps:ActivityStep[]}){
 return <div className="execution-list">{steps.map(step=><Step key={step.id} step={step}/>)}</div>;
}

function ActivityGroup({block,live}:{block:TraceBlock&{type:'activity'};live:boolean}){
 const active=live&&Boolean(block.active);
 const steps=block.steps||[];
 const failed=steps.filter(step=>step.failed||step.kind==='error');
 if(steps.length===1&&steps[0].kind!=='thinking'&&!active)return <StepList steps={steps}/>;
 if(active&&steps.some(step=>step.kind!=='thinking')){
  return <div className="execution-group is-running" data-status="running"><StepList steps={steps}/></div>;
 }
 const summary=activityGroupSummary(steps,{active:false});
 const kind=activityGroupKind(steps);
 return <div className={`execution-group ${active?'is-running':''}`} data-status={active?'running':'done'}>
  <details className="execution-group-fold">
   <summary className="execution-group-title">
    <span className="execution-group-icon"><IconForKind kind={kind}/></span>
    <span className="execution-group-label">{summary}</span>
    {failed.length>0&&<span className="execution-group-failed-count">{failed.length} 步失败</span>}
    <span className="execution-item-chevron"><IconForKind kind="chevron"/></span>
   </summary>
   <div className="execution-group-body"><StepList steps={steps}/></div>
  </details>
  {failed.length>0&&<div className="execution-group-body is-failures"><StepList steps={failed}/></div>}
 </div>;
}

function Trace({job}:{job:any}){
 const live=job.status==='running'&&!job.activity.some((event:any)=>event.kind==='agentDone');
 const steps=mergeActivity(job.activity,{finished:job.status!=='running'});
 const blocks=traceBlocks(steps,{live});
 const scrollRef=useRef<HTMLDivElement>(null);
 const followRef=useRef(true);
 useLayoutEffect(()=>{
  const el=scrollRef.current;if(!el||!live)return;
  if(followRef.current)el.scrollTop=el.scrollHeight;
 });
 const onScroll=()=>{
  const el=scrollRef.current;if(!el)return;
  followRef.current=el.scrollHeight-el.scrollTop-el.clientHeight<40;
 };
 return <div className="execution-scroll" ref={scrollRef} onScroll={onScroll}>
  {blocks.map(block=>block.type==='text'
   ?<div key={block.id} className="reply-trace-text">{block.text}</div>
   :<ActivityGroup key={block.id} block={block} live={live}/>)}
 </div>;
}

export function AgentActivity({job}:{job:any}){
 if(!job)return null;
 const statusText=job.status==='running'?'进行中':job.status==='queued'?'排队中':job.status==='waiting'?'等待你的回答':job.status==='failed'?'失败':job.status;
 const empty=job.status==='queued'?'等待前一个任务完成后开始…':job.status==='waiting'?'等待你的回答后继续…':job.status==='failed'?'没有更多执行动态':'AI 正在准备中，具体动作会显示在这里…';
 const hasActivity=Array.isArray(job.activity)&&job.activity.length>0;
 const entries=hasActivity?[]:parseAgentActivity(job.log||'',6);
 const legacyIcons:Record<string,string>={message:'💬',command:'›',done:'✓',error:'!',info:'·'};
 return <div className="agent-activity">
  <div className="agent-activity-head">
   {job.status==='running'&&<span className="pulse-dot" aria-hidden="true"/>}
   <strong>AI 实时动态</strong>
   <span className={`job-pill ${job.status}`}>{statusText}</span>
  </div>
  {hasActivity?<Trace job={job}/>:entries.length?<ul>{[...entries].reverse().map((entry,index)=><li key={index} className={`activity-${entry.kind}`}><span className="activity-icon" aria-hidden="true">{legacyIcons[entry.kind]}</span><span>{entry.text}</span></li>)}</ul>:<p className="muted activity-empty">{empty}</p>}
 </div>;
}
