import {AgentActivity} from './AgentActivity';
import {useEffect,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {api} from '../api/client';

const stageNames:Record<string,string>={analysis:'素材分析',plan:'创作方案',keyframes:'关键帧与分镜',storyboard:'首镜样片',production:'整片制作',conversation:'对话'};

const questionKind=(q:any)=>q?.kind==='multi'||q?.multiple?'multi':q?.kind==='choice'||q?.options?.length?'choice':'question';
const interactionQuestions=(item:any):any[]=>Array.isArray(item?.questions)&&item.questions.length?item.questions:(item?.type==='choice'||item?.type==='clarification'||item?.type==='question'||item?.type==='revision_request'?[{id:'answer',kind:item?.type==='choice'?(item.multiple?'multi':'choice'):'question',question:item.question,options:item.options||[],multiple:Boolean(item.multiple),allowAgentDefault:true}]:null);
const emptyAnswers=(item:any)=>{
 const questions=interactionQuestions(item);
 if(!questions)return item?.type==='choice'?null:'';
 const out:Record<string,string|string[]>={};
 for(const q of questions)out[q.id||q.question]=questionKind(q)==='multi'?[]:'';
 return out;
};

export function AgentConversation({project,onCancel}:{project:any;onCancel:()=>Promise<boolean>}){
 const [data,setData]=useState<any>({messages:[],interactions:[]});
 const [text,setText]=useState('');const [answers,setAnswers]=useState<Record<string,any>>({});const [error,setError]=useState('');const [busy,setBusy]=useState(false);
 const [cancelling,setCancelling]=useState(false);
 const cancellable=(project.jobs||[]).some((job:any)=>['running','queued','waiting'].includes(job.status));
 const cancelPending=cancelling||(project.jobs||[]).some((job:any)=>job.cancelRequested&&['running','queued'].includes(job.status));
 const cancel=async()=>{if(cancelPending)return;setCancelling(true);setError('');try{await onCancel()}catch(e:any){setError(e.message)}finally{setCancelling(false)}};
 const [dismissed,setDismissed]=useState<string[]>([]);
 const [feedback,setFeedback]=useState('');
 const modalRef=useRef<HTMLDivElement>(null);
 const historyRef=useRef<HTMLDivElement>(null);
 const following=useRef(true);
 useEffect(()=>{let live=true;api(`/api/projects/${project.id}/conversation`).then(value=>{if(live)setData(value)}).catch(e=>{if(live)setError(e.message)});return()=>{live=false}},[project.id,project.status,project.jobs?.at(-1)?.status,project.jobs?.at(-1)?.log]);
 // While a task is running or waiting, poll the conversation as a safety net
 // for SSE hiccups so a pending Skill question still pops up immediately.
 useEffect(()=>{if(!['ANALYZING','PLANNING','PRODUCTION','WAITING_INPUT','REVISION_REQUIRED'].includes(project.status))return;let live=true;const timer=setInterval(()=>{api(`/api/projects/${project.id}/conversation`).then(value=>{if(live)setData(value)}).catch(()=>{})},2500);return()=>{live=false;clearInterval(timer)}},[project.id,project.status]);
 const send=async()=>{if(busy||!text.trim())return;following.current=true;setBusy(true);setError('');try{await api(`/api/projects/${project.id}/conversation/message`,{text});setText('');setFeedback('消息已提交');setData(await api(`/api/projects/${project.id}/conversation`))}catch(e:any){setError(e.message)}finally{setBusy(false)}};
 const answer=async(item:any,value:any)=>{if(busy)return;setBusy(true);setError('');try{await api(`/api/projects/${project.id}/conversation/answer`,{interactionId:item.interactionId,version:item.version,answer:value});setFeedback('回答已提交，任务将自动继续');setData(await api(`/api/projects/${project.id}/conversation`))}catch(e:any){setError(e.message)}finally{setBusy(false)}};
 const linkedPending=(data.interactions||[]).filter((item:any)=>item.status==='pending'&&item.checkpointId&&item.expectedHash);
 const pending=(data.interactions||[]).filter((item:any)=>item.status==='pending'&&!(item.checkpointId&&item.expectedHash));
 const activeModal=pending.find((item:any)=>!dismissed.includes(item.interactionId))||null;
 const overlay=activeModal?'question':null;
 useEffect(()=>{
  if(!overlay)return;
  const previousFocus=document.activeElement instanceof HTMLElement?document.activeElement:null;
  const panel=modalRef.current;
  const root=document.getElementById('root');
  const wasInert=root?.inert;
  const previousOverflow=document.body.style.overflow;
  if(root)root.inert=true;
  document.body.style.overflow='hidden';
  panel?.querySelector<HTMLElement>('textarea:not(:disabled),input:not(:disabled):not([type="hidden"])')?.focus();
  if(!panel?.contains(document.activeElement))panel?.querySelector<HTMLElement>('button:not(:disabled)')?.focus();
  const onKeyDown=(event:KeyboardEvent)=>{
   if(event.key==='Escape'){
    event.preventDefault();event.stopPropagation();
    if(activeModal)setDismissed(current=>current.includes(activeModal.interactionId)?current:[...current,activeModal.interactionId]);
    return;
   }
   if(event.key!=='Tab'||!panel)return;
   const controls=Array.from(panel.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), a[href]')).filter(el=>el.getClientRects().length>0);
   if(!controls.length)return;
   const first=controls[0],last=controls[controls.length-1];
   if(event.shiftKey&&document.activeElement===first){event.preventDefault();last.focus()}
   else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first.focus()}
  };
  document.addEventListener('keydown',onKeyDown,true);
  return()=>{document.removeEventListener('keydown',onKeyDown,true);document.body.style.overflow=previousOverflow;if(root)root.inert=Boolean(wasInert);if(previousFocus?.isConnected)previousFocus.focus()};
 },[overlay,activeModal?.interactionId]);
 useEffect(()=>{if(following.current&&historyRef.current)historyRef.current.scrollTop=historyRef.current.scrollHeight},[data.messages?.length,overlay,project.jobs?.at(-1)?.activityRev,project.jobs?.at(-1)?.log]);
 useEffect(()=>{if(!feedback)return;const timer=setTimeout(()=>setFeedback(''),5000);return()=>clearTimeout(timer)},[feedback]);
 const dismiss=(item:any)=>setDismissed(current=>current.includes(item.interactionId)?current:[...current,item.interactionId]);
 const batchAnswers=(item:any)=>(answers[item.interactionId]&&typeof answers[item.interactionId]==='object'&&!Array.isArray(answers[item.interactionId])?answers[item.interactionId]:emptyAnswers(item))||{};
 const setBatch=(item:any,qid:string,value:any)=>setAnswers(current=>{const batch=current[item.interactionId]&&typeof current[item.interactionId]==='object'&&!Array.isArray(current[item.interactionId])?{...current[item.interactionId]}:batchAnswers(item);return {...current,[item.interactionId]:{...batch,[qid]:value}}});
 const toggleMulti=(item:any,qid:string,value:string)=>setAnswers(current=>{const batch=current[item.interactionId]&&typeof current[item.interactionId]==='object'&&!Array.isArray(current[item.interactionId])?{...current[item.interactionId]}:batchAnswers(item);const list=Array.isArray(batch[qid])?batch[qid] as string[]:[];return {...current,[item.interactionId]:{...batch,[qid]:list.includes(value)?list.filter(entry=>entry!==value):[...list,value]}}});
 const batchSubmit=async(item:any)=>{
  const questions=interactionQuestions(item)||[];
  const batch=batchAnswers(item);
  const payload:Record<string,any>={};
  for(const q of questions){
   const id=q.id||q.question,kind=questionKind(q),value=batch[id];
   if(kind==='multi'){payload[id]=Array.isArray(value)?value:[]}
   else if(kind==='choice'){payload[id]=typeof value==='string'?value:''}
   else{payload[id]=typeof value==='string'?value.trim():''}
  }
  await answer(item,payload);
 };
 const answered=(item:any,q:any)=>{const value=batchAnswers(item)[q.id||q.question];return Array.isArray(value)?value.length>0:typeof value==='string'&&Boolean(value.trim())};
 const questionInput=(item:any,q:any)=>{
  const id=q.id||q.question,kind=questionKind(q),value=batchAnswers(item)[id];
  return <div key={id} className={`interaction-question kind-${kind}`}>
   <div className="interaction-question-title"><strong>{q.question}</strong>{kind==='multi'&&<span className="badge">可多选</span>}{kind==='choice'&&<span className="badge">单选</span>}</div>
   {q.context&&<p className="muted">{q.context}</p>}
   {kind==='question'?<textarea value={String(value||'')} onChange={e=>setBatch(item,id,e.target.value)} placeholder={q.placeholder||'请输入你的回答'} aria-label={q.question}/>
    :<div className="interaction-options">{q.options.map((option:any)=><label key={option.value}><input type={kind==='multi'?'checkbox':'radio'} name={`${item.interactionId}-${id}`} checked={kind==='multi'?(Array.isArray(value)&&value.includes(option.value)):value===option.value} onChange={()=>kind==='multi'?toggleMulti(item,id,option.value):setBatch(item,id,option.value)}/><span>{option.label}</span></label>)}</div>}
   {q.allowAgentDefault&&<small className="muted">留空时由 Agent 自行决定。</small>}
  </div>;
 };
 const interactionBody=(item:any)=><>
  {item.artifactRefs?.map((ref:string)=><div key={ref}>{ref.startsWith('/')?<><a href={ref} target="_blank" rel="noreferrer">查看关联产物：{ref}</a>{/\.(png|jpe?g|webp|gif)(\?|$)/i.test(ref)&&<img src={ref} alt="关联图片预览" style={{maxWidth:'100%',maxHeight:240,display:'block'}}/>}{/\.(mp4|webm)(\?|$)/i.test(ref)&&<video src={ref} controls style={{maxWidth:'100%',maxHeight:240,display:'block'}}/>}</>:<span>关联产物：{ref}</span>}</div>)}
  {item.type==='approval'?<><button disabled={busy} onClick={()=>answer(item,'approve')}>批准此请求</button><button className="secondary" disabled={busy} onClick={()=>answer(item,'reject')}>拒绝此请求</button></>
  :interactionQuestions(item)?<><div className="interaction-questions">{interactionQuestions(item)!.map(q=>questionInput(item,q))}</div><div className="interaction-submit"><small>{interactionQuestions(item)!.filter(q=>answered(item,q)).length} / {interactionQuestions(item)!.length} 已回答</small><button disabled={busy||interactionQuestions(item)!.some(q=>q.allowAgentDefault===false&&!answered(item,q))} onClick={()=>void batchSubmit(item)}>{busy?'正在提交…':'提交并继续'} <span aria-hidden="true">→</span></button></div></>
  :<><textarea value={String(answers[item.interactionId]||'')} onChange={e=>setAnswers({...answers,[item.interactionId]:e.target.value})} placeholder="输入回答或修改意见"/><button disabled={busy||!String(answers[item.interactionId]||'').trim()} onClick={()=>answer(item,String(answers[item.interactionId]))}>发送回答</button></>}
 </>;
 const pendingSummary=(item:any)=>interactionQuestions(item)?.map(q=>q.question).filter(Boolean).join('；')||item.question||'请确认';
 return <>
  {(pending.length>0||linkedPending.length>0)&&<div className={`collaboration-bar ${pending.length?'has-pending':''}`}><span className="collaboration-icon" aria-hidden="true">✦</span><div className="collaboration-detail"><strong>{pending.length?'需要你的决定':linkedPending.length?'请审核当前作品':'创作协作'}</strong><p role="status">{pending.length?pendingSummary(pending[0]):linkedPending.length?'该请求已与当前作品版本的人工审批合并，请使用审核页的批准或返修按钮。':feedback||'与 Agent 讨论创作、补充要求、查看进展'}</p></div>{pending.length>0&&<button className="collaboration-answer" type="button" onClick={()=>setDismissed(current=>current.filter(id=>id!==pending[0].interactionId))}>回答问题 <span>{pending.length}</span></button>}</div>}
  {activeModal&&createPortal(<div className="interaction-modal-backdrop studio-overlay" onMouseDown={e=>{if(e.target===e.currentTarget)dismiss(activeModal)}}>
   <div ref={modalRef} className="interaction-modal" role="dialog" aria-modal="true" aria-labelledby="interaction-modal-title">
    <div className="interaction-modal-head">
     <div className="interaction-title-group"><span className="collaboration-icon" aria-hidden="true">✦</span><div><span className="eyebrow">{stageNames[activeModal.stage]||activeModal.stage} · 等待回答</span><h3 id="interaction-modal-title">{activeModal.source==='platform'?'确认创作决策':'Agent 有问题需要你决定'}</h3></div></div>
     <button className="studio-close" aria-label="稍后处理" title="稍后处理" onClick={()=>dismiss(activeModal)}>×</button>
    </div>
    <p className="muted">当前任务已暂停，提交回答后自动继续。</p>
    <div className="conversation-request interaction-modal-request">
     {activeModal.question&&activeModal.question!==interactionQuestions(activeModal)?.[0]?.question&&<p className="interaction-intro">{activeModal.question}</p>}
     {interactionBody(activeModal)}
    </div>
    {cancellable&&<button type="button" disabled={cancelPending} onClick={()=>void cancel()}>{cancelPending?"正在取消…":"取消任务"}</button>}
    {error&&<p className="error" role="alert">{error}</p>}
   </div>
  </div>,document.body)}
  <section className="agent-conversation conversation-panel" aria-label="创作对话">
   <h3 className="sr-only">创作对话</h3>
   {pending.length>0&&<div className="conversation-alert" role="alert"><strong>等待你的回答</strong><span>{pending.map((item:any)=>`${stageNames[item.stage]||item.stage}：${pendingSummary(item)}`).join('；')}</span><button className="secondary" onClick={()=>setDismissed(current=>current.filter(id=>!pending.some((item:any)=>item.interactionId===id)))}>回答并继续 →</button></div>}
   <div ref={historyRef} aria-live="polite" className="conversation-history" onScroll={e=>{const el=e.currentTarget;following.current=el.scrollHeight-el.scrollTop-el.clientHeight<80}}>
    {!(data.messages||[]).length&&<div className="conversation-empty"><h3>一起创作</h3><p>讨论脚本、画面或具体修改，执行过程会显示在这里。</p></div>}
    {[
     ...(data.messages||[]).map((message:any)=>({kind:'message',at:message.createdAt,id:message.id,message})),
     ...(project.jobs||[]).filter((job:any)=>job.activity?.length||job.log||['running','queued'].includes(job.status)).map((job:any)=>({kind:'activity',at:job.startedAt||job.createdAt,id:'job-'+job.id,job})),
    ].sort((a:any,b:any)=>new Date(a.at||0).getTime()-new Date(b.at||0).getTime()).map((entry:any)=>{
     if(entry.kind==='message'){const message=entry.message;return <div key={entry.id} className={`conversation-message ${message.role}`}><strong>{message.role==='user'?'你':'Agent'}</strong><p>{message.text}</p><small>{new Date(message.createdAt).toLocaleString()}{message.status==='queued'?' · 已排队':''}</small></div>}
     const job=entry.job,active=['running','queued','waiting'].includes(job.status);
     const trace=<AgentActivity job={active?job:{...job,activity:(job.activity||[]).filter((event:any)=>event.kind!=='text')}}/>;
     return active?<div key={entry.id} className="conversation-execution" role="status"><strong>{job.status==='queued'?'已排队':job.status==='waiting'?'等待你的决定':'正在处理'} · {stageNames[job.stage]||job.stage}</strong>{trace}</div>:<details key={entry.id} className="conversation-execution"><summary>{stageNames[job.stage]||job.stage} · {job.status==='failed'?'失败':job.status==='cancelled'?'已取消':'执行记录'}</summary>{trace}</details>;
    })}
   </div>
   <div className="conversation-composer"><div className="conversation-compose"><textarea value={text} onChange={e=>setText(e.target.value)} onKeyDown={e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.nativeEvent.isComposing){e.preventDefault();void send()}}} placeholder="描述你希望如何修改…" aria-label="与你的 Agent 对话"/>{cancellable&&<button type="button" className="conversation-stop" aria-label="取消任务" disabled={cancelPending} onClick={()=>void cancel()}>{cancelPending?"正在取消…":"停止任务"}</button>}<button type="button" aria-label="发送消息" disabled={busy||!text.trim()} onClick={send}>{busy?'…':'↑'}</button></div><small>Enter 发送 · Shift + Enter 换行</small>{feedback&&<p className="conversation-feedback" role="status">{feedback}</p>}{error&&<p className="error" role="alert">{error}</p>}</div>
  </section>
 </>;
}
