import React,{useEffect,useState} from 'react';
import {api} from '../api/client';

export function MotionLibrary({project,scene,action}:{project:any,scene:any,action:(name:string,data?:any)=>Promise<boolean>}){
 // The experimental preset borrows another Skill's recipes; the plan's capability
 // report says which family was verified, so the library matches what was checked.
 const skill=project.capabilityReport?.motionSkill?.id||project.config?.storyboard?.skill;
 const nativeEditor=Boolean(project.capabilityReport?.manifest?.capabilities?.native_editor?.available??project.capabilityReport?.checks?.some((c:any)=>c.id==='native-editor'&&c.ok));
 const [cards,setCards]=useState<any[]>([]),[query,setQuery]=useState(''),[selected,setSelected]=useState<any>(null),[error,setError]=useState('');
 const [workbench,setWorkbench]=useState<any>(null);
 useEffect(()=>{let live=true;setCards([]);setSelected(null);if(!skill)return;api('/api/motions/'+encodeURIComponent(skill)).then(value=>{if(live)setCards(value)}).catch(e=>{if(live)setError(e.message)});return()=>{live=false}},[skill]);
 useEffect(()=>{if(!nativeEditor)return;let live=true;api('/api/projects/'+project.id+'/workbench').then(value=>{if(live)setWorkbench(value)}).catch(()=>{});return()=>{live=false}},[nativeEditor,skill,project.id,project.revisions?.storyboard?.jobId,project.revisions?.production?.jobId]);
 const matches=cards.filter(card=>(card.name+' '+card.id+' '+card.category+' '+(card.description||'')).toLowerCase().includes(query.toLowerCase())).slice(0,60);
 const canRevise=Boolean(project.checkpoints?.storyboard?.status==='pending'||project.checkpoints?.delivery?.status==='pending');
 return <section className="panel motion-library"><div className="asset-manager-head"><div><span className="eyebrow">MOTION LIBRARY</span><h3>动效库 · {skill}</h3></div><small>优先复用，也可组合或新写</small></div>
  <p className="muted">当前镜头 {scene.id} 的产物声明：{scene.motionRefs?.length?scene.motionRefs.map((ref:any)=>typeof ref==='string'?ref:ref.id).join('、'):scene.motionNote||'产物尚未记录动效来源'}。指定卡片会发起本镜分镜返修，由 AI 判断如何适配。</p>
  {workbench&&<details className="workbench-status"><summary>Talkcraft Workbench：{workbench.compatible?'拆解契约通过':'当前工程未通过拆解契约'}</summary><p className="muted">Workbench 已有多轨预览与调参能力；接入前须先通过工程契约，审批仍由本工作台控制。</p><pre>{workbench.report}</pre></details>}
  {error?<p className="muted">{error}</p>:<><input aria-label="搜索动效" value={query} onChange={e=>setQuery(e.target.value)} placeholder="搜索动效名称、用途或分类"/><div className="motion-grid">{matches.map(card=><button key={card.id} className={'motion-card '+(selected?.id===card.id?'active':'')} onClick={()=>setSelected(card)}><strong>{card.name}</strong><small>{card.category} · {card.id}</small></button>)}</div>{cards.length>60&&<small className="muted">显示前 60 项，可输入关键词筛选全部 {cards.length} 项。</small>}</>}
  {selected&&<div className="motion-detail"><div className="motion-demo">{!selected.preview?<p className="muted">这张卡暂无可用预览媒体，请参考右侧说明与来源文档。</p>:selected.previewKind==='html'?<iframe sandbox="allow-scripts" title={selected.name+' 动效预览'} src={'/api/motions/'+encodeURIComponent(skill)+'/'+encodeURIComponent(selected.id)+'/preview'}/>:<img src={'/api/motions/'+encodeURIComponent(skill)+'/'+encodeURIComponent(selected.id)+'/preview'} alt={selected.name+' 动效预览'}/>}</div><div><h4>{selected.name}</h4><p>{selected.description||selected.category}</p><p className="muted">来源：{selected.source}</p><button disabled={!canRevise} onClick={()=>action('revisions',{stage:'storyboard',sceneId:scene.id,feedback:'此镜优先复用 '+skill+' 的 '+selected.id+' 动效；按本片风格和素材适配，可组合或新写，不要机械套模板。'})}>指定给 {scene.id} 并返修分镜</button></div></div>}
 </section>
}
