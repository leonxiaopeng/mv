import React,{useEffect,useState} from 'react';
import {api} from '../api/client';

// Talkcraft projects prefer the native Workbench. Other Skills must not be
// pushed into starting it: when the Skill manifest has no native editor, the
// page says so and relies on the generic Remotion preview + platform review.
export function EditorAccess({project,openEditor,action}:{project:any,openEditor:(id:string)=>Promise<boolean>,action:(name:string,data?:any)=>Promise<boolean>}){
 const [status,setStatus]=useState<any>(null),[busy,setBusy]=useState(false),[opened,setOpened]=useState(false);
 const revision=project.revisions.production||project.revisions.storyboard;
 const talkcraft=project.preset==='talkcraft-complete'||project.config?.production?.skill==='video-talkcraft';
 useEffect(()=>{let live=true;if(!revision)return;api('/api/projects/'+project.id+'/workbench').then(value=>{if(live)setStatus(value)}).catch(e=>{if(live)setStatus({compatible:false,report:e.message})});return()=>{live=false}},[project.id,revision?.jobId]);
 if(!talkcraft)return <section className="panel editor-access"><div className="asset-manager-head"><div><span className="eyebrow">NATIVE EDITOR</span><h3>原生编辑器</h3></div><span className="badge">当前 Skill 无原生编辑器</span></div><p className="muted">{project.preset==='table-sop-complete'?'Table-VideoSOP 没有可接入的原生编辑器；使用通用 Remotion 预览与平台审核，不启动 Talkcraft Workbench。':status?.report||'当前制作预设没有原生编辑器。'}</p></section>;
 const open=async()=>{setBusy(true);try{if(await openEditor(project.id))setOpened(true)}finally{setBusy(false)}};
 return <section className="panel editor-access"><div className="asset-manager-head"><div><span className="eyebrow">PROFESSIONAL EDITOR</span><h3>Talkcraft Workbench</h3></div><span className="badge">{status?.compatible?'工程可接入':'等待工程契约'}</span></div><p className="muted">多轨时间线、动效卡、字幕与音效编辑由 Talkcraft 原有 Workbench 承担。主平台负责 AI 任务、版本、审批和正式交付。</p><div className="editor-access-actions"><button disabled={!status?.compatible||busy} onClick={open}>{busy?'正在连接…':'打开 Talkcraft 编辑器'}</button>{opened&&<button className="secondary" onClick={async()=>{if(await action('editor/close',{}))setOpened(false)}}>结束编辑会话</button>}</div>{project.status!=='DELIVERY_REVIEW'&&project.status!=='COMPLETED'&&<small className="muted">制作中可查看 Workbench；“保存并返回主平台”在成片审核阶段可用。</small>}{status&&!status.compatible&&<details><summary>查看缺少的工程契约</summary><pre>{status.report}</pre></details>}</section>;
}
