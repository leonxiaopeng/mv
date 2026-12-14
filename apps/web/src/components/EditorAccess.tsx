import React,{useEffect,useState} from 'react';
import {api} from '../api/client';

export function EditorAccess({project,openEditor,action}:{project:any,openEditor:(id:string)=>Promise<boolean>,action:(name:string,data?:any)=>Promise<boolean>}){
 const [status,setStatus]=useState<any>(null),[busy,setBusy]=useState(false),[opened,setOpened]=useState(false);
 const revision=project.revisions.production||project.revisions.storyboard;
 useEffect(()=>{let live=true;if(!revision)return;api('/api/projects/'+project.id+'/workbench').then(value=>{if(live)setStatus(value)}).catch(e=>{if(live)setStatus({compatible:false,report:e.message})});return()=>{live=false}},[project.id,revision?.jobId]);
 const open=async()=>{setBusy(true);try{if(await openEditor(project.id))setOpened(true)}finally{setBusy(false)}};
 return <section className="panel editor-access"><div className="asset-manager-head"><div><span className="eyebrow">PROFESSIONAL EDITOR</span><h3>Talkcraft Workbench</h3></div><span className="badge">{status?.compatible?'工程可接入':'等待工程契约'}</span></div><p className="muted">多轨时间线、动效卡、字幕与音效编辑由 Talkcraft 原有 Workbench 承担。主平台负责 AI 任务、版本、审批和正式交付。</p><div className="editor-access-actions"><button disabled={!status?.compatible||busy} onClick={open}>{busy?'正在连接…':'打开 Talkcraft 编辑器'}</button>{opened&&<button className="secondary" onClick={async()=>{if(await action('editor/close',{}))setOpened(false)}}>结束编辑会话</button>}</div>{project.status!=='FINAL_REVIEW'&&project.status!=='COMPLETED'&&<small className="muted">制作中可查看 Workbench；“保存并返回主平台”在成片审核阶段可用。</small>}{status&&!status.compatible&&<details><summary>查看缺少的工程契约</summary><pre>{status.report}</pre></details>}</section>
}
