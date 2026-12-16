import React,{useState} from 'react';
import {api} from '../api/client';

const statusLabels:Record<string,string>={existing:'已有素材',to_retrieve:'待检索',to_generate:'待生成',to_animate:'待制作动效',unavailable:'无法满足'};
const kindLabels:Record<string,string>={image:'图片',video:'视频',webpage:'网页/文档',audio:'音频',graphic:'图形',document:'文档'};
const providerKinds:Record<string,string>={image:'image',video:'video',webpage:'webpage',audio:'audio',document:'document',graphic:'document'};

// The gap list: every need the plan declared, with real provider search and
// acquisition. A need stays "to_retrieve" until a real file was analyzed; the
// UI never shows a candidate as if it were already in the project.
const assetLocation=(project:any,asset:any)=>{const base=String(project?.uploadDir||'').replace(/\/+$/,'');if(!base)return asset?.relativePath||'';let rel=String(asset?.relativePath||'');const prefix=project?.sourceFolder?String(project.sourceFolder).replace(/\/+$/,'')+'/':'';if(prefix&&rel.startsWith(prefix))rel=rel.slice(prefix.length);return base+'/'+rel};
export function AssetNeeds({project,plan,needs,assets=[],onChanged,onError}:{project:any;plan:any;needs:any[];assets?:any[];onChanged:()=>void;onError:(e:any)=>void}){
 const [active,setActive]=useState<string|null>(null);
 const [query,setQuery]=useState('');
 const [provider,setProvider]=useState('openverse');
 const [candidates,setCandidates]=useState<any[]>([]);
 const [busy,setBusy]=useState(false);
 const [providers,setProviders]=useState<any[]>([]);
 React.useEffect(()=>{api('/api/providers').then(setProviders).catch(()=>{})},[]);
 if(!needs.length)return <section className="panel"><h3>素材需求清单</h3><p className="muted">方案没有提出额外素材需求。</p></section>;
 const select=(need:any)=>{setActive(need.id);setQuery(need.description);setCandidates([])};
 const search=async()=>{
  if(!active)return;setBusy(true);
  try{
   const kind=needs.find((need:any)=>need.id===active)?.kind;
   const found=await api(`/api/providers/${provider}/search`,{q:query,kind:providerKinds[kind]||kind,projectId:project.id,needId:active,limit:12});
   setCandidates(found);
   if(!found.length)onError(Error('没有找到候选素材；这是真实检索结果，缺口仍保留在需求清单中'));
  }catch(e){onError(e)}finally{setBusy(false)}
 };
 const acquire=async(candidate:any)=>{
  setBusy(true);
  try{await api(`/api/providers/${provider}/acquire`,{projectId:project.id,needId:active,candidate});setCandidates(candidates.filter(item=>item.id!==candidate.id));onChanged()}
  catch(e){onError(e)}finally{setBusy(false)}
 };
 return <section className="panel">
  <h3>素材需求与缺口</h3>
  <p className="muted">每条需求都标了状态。“待检索/待生成/无法满足”在制作时会被明确说明，不会被当成已完成文件。</p>
  {project.uploadDir&&<p className="upload-dir-banner">确认/检索到的素材会直接保存到用户上传目录：<code>{project.uploadDir}</code><small className="muted">新增素材按来源放入该目录的 found/ 子目录，并立即出现在素材清单与分镜素材中。</small></p>}
  <div className="need-list">
   {needs.map((need:any)=>{const asset=assets.find((item:any)=>item.id===need.acquiredAssetId||item.id===need.matchedAssetId);const src=asset?.type==='image'?`/asset-input/${project.id}?path=${encodeURIComponent(asset.relativePath)}`:null;return <article key={need.id} className={'need-row status-'+need.status}>
    <header><span className={'badge '+need.status}>{statusLabels[need.status]||need.status}</span><strong>{need.id}</strong><span>{kindLabels[need.kind]||need.kind}</span><small className="muted">镜头 {need.scenes.join('、')}</small></header>
    <p>{need.description}</p>
    <p className="muted">{need.purpose}</p>
    {asset&&<div className="need-asset-preview">{src&&<img src={src} alt={asset.metadata?.title||asset.relativePath}/>}<div><strong>已出现在项目上传目录：{asset.relativePath}</strong><small className="muted">{assetLocation(project,asset)}</small></div></div>}
    {need.licenseNote&&<p className="muted">授权：{need.licenseNote}</p>}
    {need.providerHints?.length?<p className="muted">允许来源：{need.providerHints.join('、')}</p>:null}
    {need.gap&&<p className="fail">{need.gap}</p>}
    {need.status!=='existing'&&<button className="secondary" onClick={()=>select(need)}>为该需求检索素材</button>}
   </article>})}
  </div>
  {active&&<section className="provider-search">
   <div className="asset-manager-head"><div><span className="eyebrow">ASSET PROVIDER</span><h3>检索素材 · {active}</h3></div><button className="link" onClick={()=>{setActive(null);setCandidates([])}}>关闭</button></div>
   <div className="provider-bar"><label>来源<select value={provider} onChange={e=>setProvider(e.target.value)}>{providers.map((item:any)=><option key={item.id} value={item.id} disabled={!item.ok}>{item.title||item.id}{item.ok?'':'（不可用）'}</option>)}</select></label>
    <label className="grow">检索词<input value={query} onChange={e=>setQuery(e.target.value)}/></label>
    <button disabled={busy||!query.trim()} onClick={search}>{busy?'正在检索…':'检索'}</button></div>
   {providers.find((item:any)=>item.id===provider)&&!providers.find((item:any)=>item.id===provider).ok&&<p className="fail">{providers.find((item:any)=>item.id===provider).detail}</p>}
   {candidates.length>0&&<div className="candidate-grid">{candidates.map((candidate:any)=><article key={candidate.id} className="candidate">
    {candidate.previewUrl&&/\.(png|jpe?g|webp|gif)/i.test(candidate.previewUrl)?<img src={candidate.previewUrl} alt={candidate.title}/>:<div className="asset-icon">◫</div>}
    <div className="candidate-body"><strong>{candidate.title}</strong><small>{candidate.provider} · {candidate.kind}</small>{candidate.description&&<p className="muted">{candidate.description}</p>}
     {candidate.license?.note&&<small className="muted">授权：{candidate.license.note}</small>}
     <small className={candidate.validation?.ok?'ok':'fail'}>{candidate.validation?.ok?'✔ 可以获取':'✖ '+candidate.validation?.detail}</small>
     {candidate.url&&<a href={candidate.url} target="_blank" rel="noreferrer">原始地址</a>}
     <button disabled={busy||!candidate.validation?.ok} onClick={()=>acquire(candidate)}>获取并分析</button>
    </div>
   </article>)}</div>}
   {!candidates.length&&!busy&&<p className="muted">检索失败的缺口会保留；不要用其他图片冒充真实截图。私有页面截图可通过“手动补充素材”上传。</p>}
  </section>}
 </section>;
}
