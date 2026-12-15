import React,{useEffect,useState} from 'react';
import {api} from '../api/client';

const kindLabels:Record<string,string>={image:'图片',video:'视频',audio:'音频',music:'音乐',sfx:'音效',motion:'动效',document:'文档',other:'其他'};
const statusLabels:Record<string,string>={candidate:'待审核',approved:'已入库',rejected:'已拒绝'};
const originLabels:Record<string,string>={generated:'任务生成',upload:'用户上传',provider:'素材检索',manual:'手动补充'};
const tabs=[['','全部'],['image','图片'],['video','视频'],['audio','音频'],['document','文档']] as const;

const formatSize=(bytes:number)=>{if(!Number.isFinite(bytes))return '—';if(bytes<1024)return `${bytes} B`;if(bytes<1024*1024)return `${(bytes/1024).toFixed(1)} KB`;if(bytes<1024*1024*1024)return `${(bytes/1024/1024).toFixed(1)} MB`;return `${(bytes/1024/1024/1024).toFixed(2)} GB`};
const formatDuration=(seconds:number)=>{if(!Number.isFinite(seconds))return '';const whole=Math.round(seconds);return `${Math.floor(whole/60)}:${String(whole%60).padStart(2,'0')}`};

function AssetPreview({asset,large=false}:{asset:any;large?:boolean}){
 const src=`/api/library/${asset.id}/file`;
 if(asset.kind==='image')return <img className={large?'library-preview-large':''} src={src} alt={asset.title}/>;
 if(asset.kind==='video')return <video className={large?'library-preview-large':''} src={src} controls preload="metadata"/>;
 if(['audio','music','sfx'].includes(asset.kind))return <div className={`library-audio ${large?'large':''}`}><div className="library-audio-icon">{asset.kind==='sfx'?'✦':asset.kind==='music'?'♫':'◉'}</div><audio src={src} controls preload="metadata"/></div>;
 return <div className="library-icon-fallback">{asset.kind==='document'?'▤':asset.kind==='motion'?'◈':'▣'}</div>;
}

export function LibraryPage({onError}:{onError:(e:any)=>void}){
 const [assets,setAssets]=useState<any[]>([]),[counts,setCounts]=useState<any>({total:0,byStatus:{},byKind:{}});
 const [kind,setKind]=useState(''),[status,setStatus]=useState(''),[query,setQuery]=useState('');
 const [loading,setLoading]=useState(true),[selected,setSelected]=useState<any>(null);
 const [edit,setEdit]=useState<any>({title:'',description:'',tags:''}),[busy,setBusy]=useState(false);
 const load=async()=>{
  setLoading(true);
  try{
   const params=new URLSearchParams();
   if(kind)params.set('kind',kind);if(status)params.set('status',status);if(query.trim())params.set('q',query.trim());
   const data=await api('/api/library'+(params.toString()?'?'+params.toString():''));
   setAssets(data.assets||[]);setCounts(data.counts||{total:0,byStatus:{},byKind:{}});
   setSelected((current:any)=>current?data.assets?.find((item:any)=>item.id===current.id)||null:null);
  }catch(e){onError(e)}finally{setLoading(false)}
 };
 useEffect(()=>{const timer=setTimeout(load,180);return()=>clearTimeout(timer)},[kind,status,query]);
 const open=(asset:any)=>{setSelected(asset);setEdit({title:asset.title||'',description:asset.description||'',tags:(asset.tags||[]).join(', ')})};
 const applyUpdate=async(extra:any={})=>{
  if(!selected)return;setBusy(true);
  try{
   const tags=String(edit.tags||'').split(/[,，]/).map(tag=>tag.trim()).filter(Boolean);
   const updated=await api(`/api/library/${selected.id}/update`,{title:edit.title,description:edit.description,tags,...extra});
   setSelected(updated);await load();
  }catch(e){onError(e)}finally{setBusy(false)}
 };
 const remove=async()=>{
  if(!selected)return;if(!window.confirm(`确定从素材库删除「${selected.title}」吗？库内文件也会被移除，原项目不受影响。`))return;
  setBusy(true);
  try{await api(`/api/library/${selected.id}/delete`,{});setSelected(null);await load()}catch(e){onError(e)}finally{setBusy(false)}
 };
 return <div className="library-page">
  <div className="analysis-head library-head">
   <div><span className="eyebrow">ASSET LIBRARY</span><h2>素材库</h2><p className="muted">持续积累 AI 生成的图片、视频、音乐与音效。新入库素材先进入“待审核”，通过后才会被后续项目复用。</p></div>
   <div className="library-total"><strong>{counts.total||0}</strong><span>个素材</span></div>
  </div>
  <div className="library-stats">
   <div className="library-stat"><span className="eyebrow">APPROVED</span><strong className="ok">{counts.byStatus?.approved||0}</strong><small>已审核可复用</small></div>
   <div className="library-stat"><span className="eyebrow">CANDIDATE</span><strong className="warn">{counts.byStatus?.candidate||0}</strong><small>等待审核</small></div>
   <div className="library-stat"><span className="eyebrow">REJECTED</span><strong className="fail">{counts.byStatus?.rejected||0}</strong><small>已拒绝</small></div>
   <div className="library-stat"><span className="eyebrow">MEDIA</span><strong>{(counts.byKind?.image||0)+(counts.byKind?.video||0)+(counts.byKind?.music||0)+(counts.byKind?.sfx||0)+(counts.byKind?.audio||0)}</strong><small>图片 / 视频 / 音频</small></div>
  </div>
  <div className="library-toolbar">
   <div className="analysis-tabs library-tabs" role="tablist">
    {tabs.map(([value,label])=><button key={value} role="tab" aria-selected={kind===value} className={kind===value?'active':''} onClick={()=>setKind(value)}>{label}</button>)}
   </div>
   <div className="library-filters">
    <select aria-label="按状态筛选" value={status} onChange={e=>setStatus(e.target.value)}>
     <option value="">全部状态</option><option value="candidate">待审核</option><option value="approved">已入库</option><option value="rejected">已拒绝</option>
    </select>
    <input aria-label="搜索素材库" value={query} onChange={e=>setQuery(e.target.value)} placeholder="搜索标题、标签、来源路径…"/>
   </div>
  </div>
  <div className="library-layout">
   <div className="library-main">
    {loading&&!assets.length?<div className="panel"><p className="muted">正在读取素材库…</p></div>:assets.length?
     <div className="library-grid">{assets.map(asset=><button key={asset.id} className={`library-card ${selected?.id===asset.id?'active':''}`} onClick={()=>open(asset)}>
      <div className="library-thumb"><AssetPreview asset={asset}/></div>
      <div className="library-card-body">
       <div className="library-card-top"><span className={`badge kind-${asset.kind}`}>{kindLabels[asset.kind]||asset.kind}</span><span className={`job-pill ${asset.status}`}>{statusLabels[asset.status]||asset.status}</span></div>
       <strong title={asset.title}>{asset.title}</strong>
       <small>{formatSize(asset.size)}{asset.durationSeconds?` · ${formatDuration(asset.durationSeconds)}`:''}{asset.width&&asset.height?` · ${asset.width}×${asset.height}`:''}</small>
       {asset.tags?.length?<div className="library-tags">{asset.tags.slice(0,3).map((tag:string)=><span key={tag}>{tag}</span>)}</div>:null}
       <small className="library-source">{asset.sources?.[0]?.projectTitle||asset.sources?.[0]?.origin||'未知来源'}</small>
      </div>
     </button>)}</div>
    :<div className="panel library-empty"><span className="library-empty-icon">◈</span><h3>素材库还是空的</h3><p className="muted">项目完成分镜或制作任务后，任务工作目录里新生成的图片、视频、音乐、音效会自动作为“待审核”素材进入这里。同一文件会按内容哈希自动去重。</p></div>}
   </div>
   <aside className="library-detail">
    {selected?<section className="panel">
     <div className="asset-manager-head"><div><span className="eyebrow">LIBRARY ASSET</span><h3>{selected.title}</h3></div><button className="link" onClick={()=>setSelected(null)}>关闭</button></div>
     <div className={`library-preview ${selected.kind}`}><AssetPreview asset={selected} large/></div>
     <div className="library-detail-meta">
      <span className={`badge kind-${selected.kind}`}>{kindLabels[selected.kind]||selected.kind}</span>
      <span className={`job-pill ${selected.status}`}>{statusLabels[selected.status]||selected.status}</span>
      <span className="muted">{formatSize(selected.size)}{selected.durationSeconds?` · ${formatDuration(selected.durationSeconds)}`:''}</span>
     </div>
     <label className="field-label">标题<input value={edit.title} onChange={e=>setEdit({...edit,title:e.target.value})}/></label>
     <label className="field-label">描述<input value={edit.description} onChange={e=>setEdit({...edit,description:e.target.value})} placeholder="说明画面/声音内容与适用场景"/></label>
     <label className="field-label">标签<input value={edit.tags} onChange={e=>setEdit({...edit,tags:e.target.value})} placeholder="用逗号分隔，例如：开场, 科技, 节奏"/></label>
     <div className="library-detail-actions">
      <button disabled={busy} onClick={()=>applyUpdate()}>保存修改</button>
      {selected.status!=='approved'?<button disabled={busy} onClick={()=>applyUpdate({status:'approved'})}>审核通过</button>:<button className="secondary" disabled={busy} onClick={()=>applyUpdate({status:'candidate'})}>移回待审核</button>}
      {selected.status!=='rejected'&&<button className="secondary" disabled={busy} onClick={()=>applyUpdate({status:'rejected'})}>拒绝</button>}
     </div>
     <details open><summary>来源与元信息</summary>
      <p className="muted">SHA-256：{selected.sha256?.slice(0,16)}…</p>
      <p className="muted">授权：{selected.license?.note||selected.license?.status||'未知'}</p>
      {selected.metadata?.codec&&<p className="muted">编码：{selected.metadata.codec}{selected.metadata.sampleRate?` · ${selected.metadata.sampleRate}Hz`:''}{selected.metadata.channels?` · ${selected.metadata.channels}声道`:''}</p>}
      {(selected.sources||[]).map((source:any,index:number)=><p key={index} className="library-provenance"><strong>{originLabels[source.origin]||source.origin}</strong> · {source.projectTitle||source.projectId||'—'} {source.stage?`· ${source.stage}`:''} {source.sceneId?`· ${source.sceneId}`:''}<br/><small className="muted">{source.relativePath||''}{source.skillId?` · ${source.skillId}`:''}{source.agentId?` · ${source.agentId}`:''}</small></p>)}
     </details>
     <button className="link library-delete" onClick={remove} disabled={busy}>从素材库删除</button>
    </section>:<section className="panel library-detail-empty"><span className="eyebrow">DETAIL</span><h3>选择一个素材</h3><p className="muted">点击左侧卡片查看预览、来源与元信息，可以审核通过、拒绝或修改标签。</p></section>}
   </aside>
  </div>
 </div>;
}
