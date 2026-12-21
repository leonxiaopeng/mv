import React from 'react';
import {assetRoleLabel,fileName,fmt,mediaUrl,noteDisplayStatus,noteProgressText,isNoteWorking,agentLabel} from './shared';

// Right-hand notes panel: filter, inline reopen form, and the sorted note list
// with per-note approve/reopen/dispatch actions.
export function NotesPanel({projectId,agents=[],notes,filter,setFilter,now,lockedNow,busy,showReopenForm,reopenText,setReopenText,reopenInputRef,onSubmitReopen,onCancelReopen,onJump,onRespond,onStartReopen,onDispatch}:{
 projectId:string;agents?:string[];notes:any[];filter:string;setFilter:(value:string)=>void;now:number;lockedNow:boolean;busy:boolean;
 showReopenForm:boolean;reopenText:string;setReopenText:(value:string)=>void;reopenInputRef:React.RefObject<HTMLTextAreaElement|null>;
 onSubmitReopen:()=>void;onCancelReopen:()=>void;
 onJump:(note:any)=>void;onRespond:(note:any,action:'approve'|'reopen')=>void;
 onStartReopen:(note:any)=>void;onDispatch:(note:any,agent:string)=>void;
}){
 return <section className="nmt-notes-panel">
  <div className="nmt-notes-heading"><h2>意见</h2><select aria-label="筛选意见" value={filter} onChange={event=>setFilter(event.target.value)}><option value="all">全部</option><option value="open">未完成</option><option value="review">待看</option></select></div>
  {showReopenForm&&<form className="nmt-reopen-form" onSubmit={event=>{event.preventDefault();onSubmitReopen()}}><textarea ref={reopenInputRef} rows={2} value={reopenText} onChange={event=>setReopenText(event.target.value)} placeholder="补充要求，回车发送" onKeyDown={event=>{if(event.key==='Enter'&&!event.shiftKey&&!(event.nativeEvent as any).isComposing){event.preventDefault();onSubmitReopen()}}}/><div className="nmt-reopen-actions"><button type="submit" disabled={busy}>发送补充</button><button type="button" onClick={onCancelReopen}>取消</button></div></form>}
  <div className="nmt-notes-list">
   {notes.length===0&&<p className="nmt-hint-line">暂无意见</p>}
   {notes.map((note:any)=>{
    const displayStatus=noteDisplayStatus(note);
    return <article key={note.id} className="nmt-note" data-status={displayStatus} tabIndex={0} onClick={()=>onJump(note)} onKeyDown={event=>{if(event.key==='Enter'){event.preventDefault();onJump(note)}}}>
     <div className="nmt-note-head"><i className="nmt-status-dot"/><span>{note.id} · {note.sceneId} · {fmt(note.timeSeconds||0)} · {displayStatus}{note.scope==='global'?' · 全片同类':''}</span></div>
     {note.motionCard&&<div className="nmt-note-card"><span>✦ 动效卡</span><strong>{note.motionCard.name||note.motionCard.id}</strong>{note.motionCard.category&&<small>{note.motionCard.category}</small>}</div>}
     {note.assets?.length>0&&<div className="nmt-note-assets"><span>▤ 素材</span>{note.assets.map((asset:any)=><em key={asset.relativePath} title={asset.relativePath}>{asset.name||fileName(asset.relativePath)}{asset.role?` · ${assetRoleLabel(asset.role)}`:''}{asset.startSeconds!==null&&asset.startSeconds!==undefined||asset.endSeconds!==null&&asset.endSeconds!==undefined?` · ${asset.startSeconds??0}-${asset.endSeconds??'尾'}s`:''}</em>)}</div>}
     {noteProgressText(note,now)&&<div className="nmt-progress">{noteProgressText(note,now)}</div>}
     <p>{note.text||'（圈注）'}</p>
     {note.hints?.length>0&&<div className="nmt-warnings"><strong>返修提示</strong><ul>{note.hints.map((hint:string,index:number)=><li key={index}>{hint}</li>)}</ul></div>}
     {(note.replies||[]).map((reply:any,index:number)=><p className="nmt-reply" key={index}>{reply.from==='user'?'补充：':`${agentLabel(reply.from)}：`}{reply.text}</p>)}
     {note.markedImage&&<img src={mediaUrl(projectId,note.markedImage)} loading="lazy" alt={`${note.id} 带圈注截图`}/>}
     {note.originalImage&&<details className="nmt-note-original"><summary>查看同一帧未圈注原图</summary><img src={mediaUrl(projectId,note.originalImage)} loading="lazy" alt={`${note.id} 原图`}/></details>}
     {!lockedNow&&note.status==='待看'&&<div className="nmt-note-actions"><button onClick={event=>{event.stopPropagation();onRespond(note,'approve')}}>通过</button><button onClick={event=>{event.stopPropagation();onJump(note);onStartReopen(note)}}>再改</button></div>}
     {!lockedNow&&['改中','待处理','再改','失败'].includes(note.status)&&!isNoteWorking(note,agents)&&agents.length>0&&<div className="nmt-note-actions">{agents.map(agentName=><button key={agentName} onClick={event=>{event.stopPropagation();onDispatch(note,agentName)}}>转给 {agentLabel(agentName)}</button>)}</div>}
    </article>;
   })}
  </div>
 </section>;
}
