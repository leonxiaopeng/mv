import React,{useEffect,useRef,useState} from 'react';
import {api} from '../api/client';

const stageNames:Record<string,string>={analysis:'素材分析',plan:'创作方案',keyframes:'关键帧与分镜',storyboard:'首镜样片',production:'整片制作',conversation:'对话'};
const requestLabel=(type:string)=>type==='choice'?'请选择':type==='clarification'?'请回答':type==='approval'?'请审核':type==='revision_request'?'请提出修改意见':'请回答';

const questionKind=(q:any)=>q?.kind==='multi'||q?.multiple?'multi':q?.kind==='choice'||q?.options?.length?'choice':'question';
const interactionQuestions=(item:any):any[]=>Array.isArray(item?.questions)&&item.questions.length?item.questions:(item?.type==='choice'||item?.type==='clarification'||item?.type==='question'||item?.type==='revision_request'?[{id:'answer',kind:item?.type==='choice'?(item.multiple?'multi':'choice'):'question',question:item.question,options:item.options||[],multiple:Boolean(item.multiple),allowAgentDefault:true}]:null);
const emptyAnswers=(item:any)=>{
 const questions=interactionQuestions(item);
 if(!questions)return item?.type==='choice'?null:'';
 const out:Record<string,string|string[]>={};
 for(const q of questions)out[q.id||q.question]=questionKind(q)==='multi'?[]:'';
 return out;
};

export function AgentConversation({project}:{project:any}){
 const [data,setData]=useState<any>({messages:[],interactions:[]});
 const [text,setText]=useState('');const [answers,setAnswers]=useState<Record<string,any>>({});const [error,setError]=useState('');const [busy,setBusy]=useState(false);
 const [dismissed,setDismissed]=useState<string[]>([]);
 const modalRef=useRef<HTMLDivElement>(null);
 const returnFocusRef=useRef<HTMLElement|null>(null);
 useEffect(()=>{let live=true;api(`/api/projects/${project.id}/conversation`).then(value=>{if(live)setData(value)}).catch(e=>{if(live)setError(e.message)});return()=>{live=false}},[project.id,project.status,project.jobs?.at(-1)?.status,project.jobs?.at(-1)?.log]);
 // While a task is running or waiting, poll the conversation as a safety net
 // for SSE hiccups so a pending Skill question still pops up immediately.
 useEffect(()=>{if(!['ANALYZING','PLANNING','PRODUCTION','WAITING_INPUT','REVISION_REQUIRED'].includes(project.status))return;let live=true;const timer=setInterval(()=>{api(`/api/projects/${project.id}/conversation`).then(value=>{if(live)setData(value)}).catch(()=>{})},2500);return()=>{live=false;clearInterval(timer)}},[project.id,project.status]);
 const send=async()=>{if(!text.trim())return;setBusy(true);setError('');try{await api(`/api/projects/${project.id}/conversation/message`,{text});setText('');setData(await api(`/api/projects/${project.id}/conversation`))}catch(e:any){setError(e.message)}finally{setBusy(false)}};
 const answer=async(item:any,value:any)=>{setBusy(true);setError('');try{await api(`/api/projects/${project.id}/conversation/answer`,{interactionId:item.interactionId,version:item.version,answer:value});setData(await api(`/api/projects/${project.id}/conversation`))}catch(e:any){setError(e.message)}finally{setBusy(false)}};
 const pending=(data.interactions||[]).filter((item:any)=>item.status==='pending');
 const activeModal=pending.find((item:any)=>!dismissed.includes(item.interactionId))||null;
 useEffect(()=>{
  if(!activeModal)return;
  returnFocusRef.current=document.activeElement instanceof HTMLElement?document.activeElement:null;
  const modal=modalRef.current;
  modal?.querySelector<HTMLElement>('textarea, input:not([type="hidden"]), button')?.focus();
  const onKeyDown=(event:KeyboardEvent)=>{
   if(event.key==='Escape'){event.preventDefault();setDismissed(current=>current.includes(activeModal.interactionId)?current:[...current,activeModal.interactionId]);return}
   if(event.key!=='Tab'||!modal)return;
   const controls=Array.from(modal.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), a[href]'));
   if(!controls.length)return;
   const first=controls[0],last=controls[controls.length-1];
   if(event.shiftKey&&document.activeElement===first){event.preventDefault();last.focus()}
   else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first.focus()}
  };
  document.addEventListener('keydown',onKeyDown);
  return()=>{document.removeEventListener('keydown',onKeyDown);returnFocusRef.current?.focus()};
 },[activeModal?.interactionId]);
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
 const questionInput=(item:any,q:any)=>{
  const id=q.id||q.question,kind=questionKind(q),value=batchAnswers(item)[id];
  return <div key={id} className={`interaction-question kind-${kind}`}>
   <div className="interaction-question-title"><strong>{q.question}</strong>{kind==='multi'&&<span className="badge">可多选</span>}{kind==='choice'&&<span className="badge">单选</span>}</div>
   {q.context&&<p className="muted">{q.context}</p>}
   {kind==='question'?<textarea value={String(value||'')} onChange={e=>setBatch(item,id,e.target.value)} placeholder={q.placeholder||'请输入你的回答'} aria-label={q.question}/>
    :<div className="interaction-options">{q.options.map((option:any)=><label key={option.value}><input type={kind==='multi'?'checkbox':'radio'} name={`${item.interactionId}-${id}`} checked={kind==='multi'?(Array.isArray(value)&&value.includes(option.value)):value===option.value} onChange={()=>kind==='multi'?toggleMulti(item,id,option.value):setBatch(item,id,option.value)}/><span>{option.label}</span></label>)}</div>}
   {q.allowAgentDefault&&<small className="muted">可以补充说明，也可以留空由 Agent 自行决定。</small>}
  </div>;
 };
 const interactionBody=(item:any)=><>
  {item.artifactRefs?.map((ref:string)=><div key={ref}>{ref.startsWith('/')?<><a href={ref} target="_blank" rel="noreferrer">查看关联产物：{ref}</a>{/\.(png|jpe?g|webp|gif)(\?|$)/i.test(ref)&&<img src={ref} alt="关联图片预览" style={{maxWidth:'100%',maxHeight:240,display:'block'}}/>}{/\.(mp4|webm)(\?|$)/i.test(ref)&&<video src={ref} controls style={{maxWidth:'100%',maxHeight:240,display:'block'}}/>}</>:<span>关联产物：{ref}</span>}</div>)}
  {item.type==='approval'?<><button disabled={busy} onClick={()=>answer(item,'approve')}>批准此请求</button><button className="secondary" disabled={busy} onClick={()=>answer(item,'reject')}>拒绝此请求</button></>
  :interactionQuestions(item)?<><div className="interaction-questions">{interactionQuestions(item)!.map(q=>questionInput(item,q))}</div><button disabled={busy} onClick={()=>void batchSubmit(item)}>{item.source==='platform'?'提交确认':'提交回答'}</button></>
  :<><textarea value={String(answers[item.interactionId]||'')} onChange={e=>setAnswers({...answers,[item.interactionId]:e.target.value})} placeholder="输入回答或修改意见"/><button disabled={busy||!String(answers[item.interactionId]||'').trim()} onClick={()=>answer(item,String(answers[item.interactionId]))}>发送回答</button></>}
 </>;
 const pendingSummary=(item:any)=>interactionQuestions(item)?.map(q=>q.question).filter(Boolean).join('；')||item.question||'请确认';
 return <>
  {activeModal&&<div className="interaction-modal-backdrop" onMouseDown={e=>{if(e.target===e.currentTarget)dismiss(activeModal)}}>
   <div ref={modalRef} className="interaction-modal" role="dialog" aria-modal="true" aria-labelledby="interaction-modal-title">
    <div className="interaction-modal-head">
     <div><span className="eyebrow">{activeModal.source==='platform'?'PLATFORM CONFIRMATION':'SKILL INTERACTION'} · {stageNames[activeModal.stage]||activeModal.stage}</span><h3 id="interaction-modal-title">{activeModal.source==='platform'?`进入${stageNames[activeModal.stage]||activeModal.stage}前需要你的确认`:`${stageNames[activeModal.stage]||activeModal.stage}需要你的确认`}</h3></div>
     <button className="link" onClick={()=>dismiss(activeModal)}>稍后处理</button>
    </div>
    <p className="muted">{activeModal.source==='platform'?`平台在进入「${stageNames[activeModal.stage]||activeModal.stage}」阶段前暂停了流程，需要你确认关键素材策略或创作决策；回答后会自动继续。`:`Skill / Agent 在「${stageNames[activeModal.stage]||activeModal.stage}」阶段提出了需要你拍板的问题，当前任务已暂停；回答后会自动继续。`}</p>
    <div className="conversation-request interaction-modal-request">
     <strong>{stageNames[activeModal.stage]||activeModal.stage} · {activeModal.source==='platform'?'平台确认':requestLabel(activeModal.type)}{(interactionQuestions(activeModal)?.length||0)>1?` · ${interactionQuestions(activeModal)!.length} 个问题`:''}</strong>
     {activeModal.question&&<p>{activeModal.question}</p>}
     {interactionBody(activeModal)}
    </div>
    {error&&<p className="error" role="alert">{error}</p>}
   </div>
  </div>}
  <section className="panel agent-conversation"><div className="conversation-head"><h3>创作对话</h3>{pending.length>0&&<span className="badge conversation-waiting">等待你确认 {pending.length}</span>}</div>
   <p className="muted conversation-hint">执行 Skill 时，Agent 可以按 Skill 流程在这里提问或让你选择（一次可包含多个问题，支持单选、多选和文字回答）；需要你确认时会弹出窗口，任务暂停在当前阶段，回答后自动继续。你也可以直接在这里补充创作意图、调整画面文字、纠正素材匹配或优化表达——Agent 会结合所选 Skill 规则直接修改创作脚本，而不是只给建议。</p>
   {pending.length>0&&<div className="conversation-alert" role="alert"><strong>{pending.some((item:any)=>item.source==='platform')?'平台正在等待你的确认':'Agent 正在等待你的回答'}</strong><span>{pending.map((item:any)=>`${stageNames[item.stage]||item.stage}：${pendingSummary(item)}`).join('；')}</span>{!activeModal&&<button className="secondary" onClick={()=>setDismissed(current=>current.filter(id=>!pending.some((item:any)=>item.interactionId===id)))}>打开确认窗口</button>}</div>}
   <div aria-live="polite" className="conversation-history">{(data.messages||[]).map((message:any)=><div key={message.id} className={`conversation-message ${message.role}`}><strong>{message.role==='user'?'你':'Agent'}</strong><p>{message.text}</p><small>{new Date(message.createdAt).toLocaleString()}{message.status==='queued'?' · 已排队':''}</small></div>)}</div>
   {pending.map((item:any)=><div key={item.interactionId} className="conversation-request"><strong>{stageNames[item.stage]||item.stage} · {requestLabel(item.type)}</strong><p>{pendingSummary(item)}</p>
    {activeModal?.interactionId===item.interactionId?<p className="muted">正在弹窗中等待你回答；关闭弹窗后可在此继续。</p>:interactionBody(item)}
   </div>)}
   <div className="conversation-compose"><textarea value={text} onChange={e=>setText(e.target.value)} placeholder="告诉 Agent 你的想法或补充要求"/><button disabled={busy||!text.trim()} onClick={send}>发送消息</button></div>{error&&!activeModal&&<p className="error" role="alert">{error}</p>}
  </section>
 </>;
}
