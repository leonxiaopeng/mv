import React from 'react';

export type AgentActivityEntry={kind:'message'|'command'|'done'|'error'|'info';text:string};

const compact=(value:any,max=180)=>{
 const text=String(value??'').replace(/\s+/g,' ').trim();
 return text.length>max?text.slice(0,max-1)+'…':text;
};

/** Turn Codex / Claude CLI log streams into a short human-readable activity
 *  feed. Incomplete JSON lines and noisy tool output are ignored rather than
 *  shown as if they were AI decisions. */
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

const icons:Record<string,string>={message:'💬',command:'›',done:'✓',error:'!',info:'·'};

export function AgentActivity({job,limit=4}:{job:any;limit?:number}){
 if(!job)return null;
 const entries=parseAgentActivity(job.log||'',limit);
 const statusText=job.status==='running'?'进行中':job.status==='queued'?'排队中':job.status==='waiting'?'等待你的回答':job.status==='failed'?'失败':job.status;
 const empty=job.status==='queued'?'等待前一个任务完成后开始…':job.status==='waiting'?'等待你的回答后继续…':job.status==='failed'?'没有更多执行动态':'AI 正在准备中，具体动作会显示在这里…';
 return <div className="agent-activity">
  <div className="agent-activity-head">
   {job.status==='running'&&<span className="pulse-dot" aria-hidden="true"/>}
   <strong>AI 实时动态</strong>
   <span className={`job-pill ${job.status}`}>{statusText}</span>
  </div>
  {entries.length?<ul>{[...entries].reverse().map((entry,index)=><li key={index} className={`activity-${entry.kind}`}><span className="activity-icon" aria-hidden="true">{icons[entry.kind]}</span><span>{entry.text}</span></li>)}</ul>:<p className="muted activity-empty">{empty}</p>}
 </div>;
}
