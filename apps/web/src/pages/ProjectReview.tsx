import React,{useState} from 'react';
import {Assets} from './Assets';
import {Preview} from '../components/Preview';

function PlanReview({project:p,plan,action}:{project:any,plan:any,action:(name:string,data?:any)=>void}){
 const [feedback,setFeedback]=useState(''),review=p.status==='PLAN_REVIEW',data=plan.plan;
 return <div className="review panel">
  <div>
   <h3>镜头规划</h3>
   {data.scenes.map(s=><div className="scene plan-scene" key={s.id}><strong>{s.id}</strong>{s.durationSeconds?` · ${s.durationSeconds}s`:''}<br/><small>{s.purpose}</small></div>)}
  </div>
  <div>
   <h3>素材理解</h3>
   <p>{data.understanding.summary}</p>
   {data.understanding.narrationAsset&&<p><span className="badge">主口播</span> {data.understanding.narrationAsset}</p>}
   {data.understanding.assetNotes?.length?<details><summary>逐件素材说明</summary>{data.understanding.assetNotes.map(n=><p key={n.path}><small>{n.path}</small><br/>{n.note}</p>)}</details>:null}
   <h3>视觉方向</h3>
   <p>{data.style.direction}</p>
   {data.style.references?.length?<p className="muted">参考：{data.style.references.join('、')}</p>:null}
   {data.style.notes?<p className="muted">{data.style.notes}</p>:null}
   <h3>采用的 Skill 依据</h3>
   <p className="muted">{data.skillSources.join('、')}</p>
   {plan.evidence&&<p className="muted">{plan.evidence.existence==='passed'?'文件存在核对通过':'文件存在核对未通过'} · 读取记录：{plan.evidence.readEvidence}</p>}
   <details><summary>运行记录原文</summary><pre>{plan.transcript||'（未保存）'}</pre></details>
   {data.openQuestions?.length?<><h3>需要你决定</h3>{data.openQuestions.map(q=><p key={q}>· {q}</p>)}</>:null}
  </div>
  <div>
   <h3>镜头明细</h3>
   {data.scenes.map(s=><div key={s.id} className="panel plan-card"><strong>{s.id}</strong>{s.durationSeconds?` · ${s.durationSeconds}s`:''}<p>{s.narration||'（无口播）'}</p><p className="muted">{s.visual}</p>{s.assets?.length?<small>{s.assets.join('、')}</small>:null}</div>)}
   <p className="muted">版本 {(plan.hash||'').slice(0,8)}</p>
   <textarea value={feedback} onChange={e=>setFeedback(e.target.value)} placeholder="调整叙事结构、镜头顺序或画面意图"/>
   <button disabled={!review} onClick={()=>action('plan/approve',{hash:plan.hash})}>批准大纲，生成分镜</button>
   <button className="secondary" disabled={!review||!feedback.trim()} onClick={()=>action('revisions',{stage:'plan',feedback})}>提交返修</button>
  </div>
 </div>;
}

export function ProjectReview({project:p,action}:{project:any,action:(name:string,data?:any)=>void}){
 const [selected,setSelected]=useState(0),[feedback,setFeedback]=useState('');
 const stage=p.status==='PLAN_REVIEW'||(!p.revisions.storyboard&&!p.revisions.production)?'plan':(p.status==='STORYBOARD_REVIEW'||!p.revisions.production?'storyboard':'production');
 const revision=stage==='plan'?p.revisions.plan:p.revisions[stage];
 const scene=revision?.artifact?.scenes[selected]||revision?.artifact?.scenes?.[0];
 const review=['PLAN_REVIEW','STORYBOARD_REVIEW','FINAL_REVIEW'].includes(p.status);
 const generating=['ANALYZING','PLANNING','STORYBOARDING','PRODUCING','RENDERING_PREVIEW','EXPORTING'].includes(p.status);
 return <><h2>{p.title}</h2><span className="badge">{p.status}</span><p className="muted">{p.brief}</p>{p.error&&<div className="error">{p.error}</div>}
  {stage==='plan'&&revision?<PlanReview project={p} plan={revision} action={action}/>:revision?<div className="review panel"><div><h3>镜头列表</h3>{revision.artifact.scenes.map((s,i)=><button className="scene" key={s.id} onClick={()=>setSelected(i)}>{s.id} · {(s.startFrame/revision.artifact.fps).toFixed(1)}s<br/><small>{s.narration}</small></button>)}</div><div><Preview project={p} revision={revision} frame={scene.startFrame}/><p className="muted">版本 {revision.hash.slice(0,8)} · {stage==='storyboard'?'首镜动画草稿':'完整动画'}</p></div><div><h3>画面设计</h3><p>{scene.design}</p><h3>使用素材</h3><p>{scene.assets.join('、')||'纯动效'}</p><textarea value={feedback} onChange={e=>setFeedback(e.target.value)} placeholder="指定镜头和修改意见"/><button disabled={!review} onClick={()=>action(stage==='storyboard'?'storyboard/approve':'final/approve',{hash:revision.hash})}>{stage==='storyboard'?'批准分镜，自动制作':'批准成片，自动导出'}</button><button className="secondary" disabled={!review||!feedback.trim()} onClick={()=>action('revisions',{stage,feedback})}>提交返修</button></div></div>:<div className="panel">{generating?'后台正在处理，可在下方查看实时日志。':'等待开始。'}</div>}
  {p.revisions.plan&&stage!=='plan'&&<details className="panel"><summary>已批准大纲 · {p.revisions.plan.hash.slice(0,8)}</summary><p>{p.revisions.plan.plan.understanding.summary}</p><p className="muted">{p.revisions.plan.plan.style.direction}</p>{p.revisions.plan.plan.scenes.map(s=><p key={s.id}><strong>{s.id}</strong> · {s.purpose}</p>)}</details>}
  <div className="actions">{p.status==='FAILED'&&<button onClick={()=>action('retry')}>重试任务</button>}{generating&&<button onClick={()=>action('cancel')}>取消任务</button>}{p.outputJob&&<a href={`/media/${p.id}/final`} download="final.mp4">下载高清 MP4</a>}</div>
  <Assets project={p}/>
  <details className="panel"><summary>素材与分析结果</summary><pre>{JSON.stringify(p.analysis,null,2)}</pre></details>
  <details className="panel" open><summary>实时任务日志</summary>{p.jobs?.map(j=><div key={j.id}><h3>{j.stage} · {j.status}</h3><pre>{j.log}{j.error}</pre></div>)}</details></>;
}
