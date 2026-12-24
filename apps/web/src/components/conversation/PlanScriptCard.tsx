import {useState} from 'react';

/** 创作方案在对话里的导演脚本卡：先讨论、再批准。数据来自已生成的方案 revision，
 *  script.paragraphs 优先，缺失时用 scenes 推导出同样的四列，避免只给用户看 JSON。 */
export function PlanScriptCard({project,onApprovePlan,onOpenWorkspace}:{
 project:any;
 onApprovePlan?:()=>Promise<boolean>;
 onOpenWorkspace?:()=>void;
}){
 const [busy,setBusy]=useState(false),[error,setError]=useState('');
 const revision=project?.revisions?.plan;
 const checkpoint=project?.checkpoints?.plan;
 if(!revision?.plan||checkpoint?.status==='approved')return null;
 const plan=revision.plan;
 const script=project?.script||plan.script||null;
 const paragraphs=Array.isArray(script?.paragraphs)&&script.paragraphs.length
  ?script.paragraphs
  :(Array.isArray(plan.scenes)?plan.scenes:[]).map((scene:any)=>({
   id:scene.id,title:scene.purpose||scene.id,narration:scene.narration||'',
   visualAction:scene.visual||scene.visualAction||'',rhythm:scene.rhythm||'',
   startSeconds:scene.startSeconds,endSeconds:scene.endSeconds,
  }));
 if(!paragraphs.length)return null;
 const title=script?.title||plan.title||`${project.title||'本项目'}｜导演脚本`;
 const estimated=Number(script?.estimatedDurationSeconds||plan.estimatedDurationSeconds||plan.durationSeconds||0);
 const openNeeds=(plan.assets?.needs||project.assetNeeds||[]).filter((need:any)=>!['existing','supplied'].includes(String(need.status||'')));
 const styleFrames=numberOf(revision.styleFrames);
 const failedFrames=(revision.draft?.failedScenes||[]).length;
 const canApprove=project.status==='PLAN_REVIEW'&&!openNeeds.length&&!styleFrames&&!failedFrames;
 const blocked=openNeeds.length?`还有 ${openNeeds.length} 项素材需求待确认`:styleFrames?'方案预览帧待你在「脚本与作品」确认':failedFrames?`有 ${failedFrames} 个镜头未成功渲染`:'';
 const approve=async()=>{
  if(!onApprovePlan||busy)return;
  setBusy(true);setError('');
  try{
   const ok=await onApprovePlan();
   if(!ok)setError('批准未完成：请到「脚本与作品」检查素材缺口或预览帧后重试。');
  }catch(e:any){setError(e.message||'批准失败')}
  finally{setBusy(false)}
 };
 const next=Array.isArray(project.flow)?project.flow[project.flow.indexOf('plan')+1]:'production';
 const approveLabel=next==='keyframes'?'确认脚本，生成关键帧':next==='storyboard'?'确认方案，进入分镜':'确认方案，进入制作';
 return <section className="cw-plan-script" aria-label="创作方案导演脚本">
  <details open>
   <summary>
    <span className="cw-plan-eyebrow">创作方案 · 导演脚本</span>
    <strong>{title}</strong>
    {estimated>0&&<span className="cw-plan-meta">预计 {formatDuration(estimated)} · 最终时长以真实口播为准</span>}
   </summary>
   <div className="cw-plan-table-wrap">
    <table className="cw-plan-table">
     <thead><tr><th>段落</th><th>口播</th><th>画面与动作</th><th>节奏</th></tr></thead>
     <tbody>{paragraphs.map((paragraph:any,index:number)=><tr key={paragraph.id||index}>
      <td><span className="cw-plan-index">{String(index+1).padStart(2,'0')}</span><strong>{paragraph.title||paragraph.label||`段落 ${index+1}`}</strong></td>
      <td>{paragraph.narration||'（无口播）'}</td>
      <td>{paragraph.visualAction||paragraph.visualIntent||paragraph.visual||'—'}</td>
      <td>{paragraph.rhythm||'—'}</td>
     </tr>)}</tbody>
    </table>
   </div>
   <footer className="cw-plan-footer">
    <p className="muted">可以继续在下方对话框讨论修改；确认内容无误后再批准，批准后才进入{next==='keyframes'?'关键帧确认':next==='storyboard'?'分镜与首镜':'正式制作'}。未定稿的口播或结尾会在制作前再次核对。</p>
    {error&&<p className="error" role="alert">{error}</p>}
    {canApprove
     ? <button type="button" className="primary" disabled={busy} onClick={()=>void approve()}>{busy?'正在确认…':approveLabel}</button>
     : <div className="cw-plan-blocked">{blocked&&<span>{blocked}，</span>}<button type="button" className="secondary" onClick={()=>onOpenWorkspace?.()}>去「脚本与作品」处理并批准</button></div>}
   </footer>
  </details>
 </section>;
}

const numberOf=(value:any)=>Array.isArray(value)?value.length:Number(value?.length)||0;
function formatDuration(seconds:number){const total=Math.round(seconds);const min=Math.floor(total/60),sec=total%60;return min?`${min} 分 ${sec} 秒`:`${sec} 秒`}
