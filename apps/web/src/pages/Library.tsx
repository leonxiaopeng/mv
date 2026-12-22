import {useEffect,useState} from 'react';
import {api} from '../api/client';

const kindLabels:Record<string,string>={image:'图片',video:'视频',audio:'音频',music:'音乐',sfx:'音效',font:'字体',motion:'动效',document:'文档',other:'其他'};
const statusLabels:Record<string,string>={candidate:'待审核',approved:'已入库',rejected:'已拒绝'};
const originLabels:Record<string,string>={generated:'任务生成',upload:'用户上传',provider:'素材检索',manual:'手动补充'};
const tabs=[['','全部'],['image','图片'],['video','视频'],['audio','音频'],['font','字体'],['document','文档']] as const;

const formatSize=(bytes:number)=>{if(!Number.isFinite(bytes))return '—';if(bytes<1024)return `${bytes} B`;if(bytes<1024*1024)return `${(bytes/1024).toFixed(1)} KB`;if(bytes<1024*1024*1024)return `${(bytes/1024/1024).toFixed(1)} MB`;return `${(bytes/1024/1024/1024).toFixed(2)} GB`};
const formatDuration=(seconds:number)=>{if(!Number.isFinite(seconds))return '';const whole=Math.round(seconds);return `${Math.floor(whole/60)}:${String(whole%60).padStart(2,'0')}`};

function AssetPreview({asset,large=false}:{asset:any;large?:boolean}){
 const src=`/api/library/${asset.id}/file`;
 if(asset.metadata?.creativeCase)return asset.metadata.creativeCase.preview?.kind==='video'?<video className={large?'library-preview-large':''} src={`/api/library/${asset.id}/case-preview`} controls preload="metadata"/>:<a href={`/api/library/${asset.id}/case-preview`} target="_blank" rel="noreferrer">打开实际案例预览 ↗</a>;
 if(asset.metadata?.componentCandidate)return <div className="library-icon-fallback">组件候选 · 待工程验证</div>;
 if(asset.kind==='font')return <div className="library-font-sample" style={{fontFamily:`"${asset.metadata?.family||'sans-serif'}"`}}>Aa 字体样张 123</div>;
 if(asset.kind==='image'){
  if(!large&&asset.thumbnail)return <img src={`/api/library/${asset.id}/thumb`} alt={asset.title} loading="lazy"/>;
  return <img className={large?'library-preview-large':''} src={src} alt={asset.title}/>;
 }
 if(asset.kind==='video')return <video className={large?'library-preview-large':''} src={src} controls preload="metadata"/>;
 if(['audio','music','sfx'].includes(asset.kind))return <div className={`library-audio ${large?'large':''}`}><div className="library-audio-icon">{asset.kind==='sfx'?'✦':asset.kind==='music'?'♫':'◉'}</div><audio src={src} controls preload="metadata"/></div>;
 return <div className="library-icon-fallback">{asset.kind==='document'?'▤':asset.kind==='motion'?'◈':'▣'}</div>;
}

export function LibraryPage({onError}:{onError:(e:any)=>void}){
 const [assets,setAssets]=useState<any[]>([]),[counts,setCounts]=useState<any>({total:0,byStatus:{},byKind:{}});
 const [kind,setKind]=useState(''),[status,setStatus]=useState(''),[query,setQuery]=useState('');
 const [loading,setLoading]=useState(true),[selected,setSelected]=useState<any>(null);
 const [edit,setEdit]=useState<any>({title:'',description:'',tags:''}),[busy,setBusy]=useState(false);
 const [checked,setChecked]=useState<Set<string>>(new Set());
 const [copyProject,setCopyProject]=useState(''),[projects,setProjects]=useState<any[]>([]),[exportResult,setExportResult]=useState<any>(null);
 const [caseProject,setCaseProject]=useState(''),[caseRevisions,setCaseRevisions]=useState<any[]>([]),[caseHash,setCaseHash]=useState(''),[caseScene,setCaseScene]=useState(''),[caseTitle,setCaseTitle]=useState(''),[caseDescription,setCaseDescription]=useState(''),[casePrefs,setCasePrefs]=useState(''),[caseLicense,setCaseLicense]=useState(''),[libraryNotice,setLibraryNotice]=useState('');
 const [candidateEntry,setCandidateEntry]=useState(''),[candidateName,setCandidateName]=useState('');
 useEffect(()=>{api('/api/projects').then((list:any)=>setProjects(Array.isArray(list)?list:[])).catch(()=>{})},[]);
 useEffect(()=>{setCaseRevisions([]);setCaseHash('');setCaseScene('');if(!caseProject)return;let alive=true;api('/api/library/recognizable?projectId='+encodeURIComponent(caseProject)).then(value=>{if(alive){setCaseRevisions(value.revisions||[]);setCaseHash(value.revisions?.[0]?.hash||'')}}).catch(onError);return()=>{alive=false}},[caseProject]);
 const selectedCaseRevision=caseRevisions.find(item=>item.hash===caseHash);
 const collect=async()=>{if(!caseProject)return;setBusy(true);try{const result=await api('/api/library/collect',{projectId:caseProject});setLibraryNotice(`收录完成：新增 ${result.added||0}，合并重复 ${result.deduplicated||0}，错误 ${result.errors||0}。`);await load()}catch(e){onError(e)}finally{setBusy(false)}};
 const refreshIndex=async()=>{setBusy(true);try{const result=await api('/api/library/index',{});setLibraryNotice(`素材索引已整理：${result.usable||0} 条可用素材。`)}catch(e){onError(e)}finally{setBusy(false)}};
 const saveCase=async()=>{if(!selectedCaseRevision||!caseLicense.trim())return;setBusy(true);try{const result=await api('/api/library/cases',{projectId:caseProject,stage:selectedCaseRevision.stage,revisionHash:caseHash,sceneId:caseScene||null,title:caseTitle.trim()||undefined,description:caseDescription,preferences:casePrefs.split(/\n/).map(item=>item.trim()).filter(Boolean),license:{status:'accepted',note:caseLicense.trim()}});setLibraryNotice('已核验并保存认可案例：'+result.title);setCaseTitle('');setCaseDescription('');setCasePrefs('');setCaseLicense('');await load()}catch(e){onError(e)}finally{setBusy(false)}};
 const proposeCandidate=async()=>{if(!selected?.metadata?.creativeCase||!candidateName||!candidateEntry)return;setBusy(true);try{const result=await api('/api/library/component-candidates',{caseId:selected.id,name:candidateName,entry:candidateEntry,description:edit.description});setLibraryNotice('已登记组件候选：'+result.title+'；待维护者独立测试与许可核验，不会自动执行。');setCandidateName('');setCandidateEntry('');await load()}catch(e){onError(e)}finally{setBusy(false)}};

 const copyToProject=async()=>{
  if(!selected||!copyProject)return;setBusy(true);
  try{const result=await api(`/api/library/${selected.id}/export`,{projectId:copyProject});setExportResult(result);await load()}catch(e){onError(e)}finally{setBusy(false)}
 };
 const load=async()=>{
  setLoading(true);
  try{
   const params=new URLSearchParams();
   if(kind)params.set('kind',kind);if(status)params.set('status',status);if(query.trim())params.set('q',query.trim());
   const data=await api('/api/library'+(params.toString()?'?'+params.toString():''));
   setAssets(data.assets||[]);setCounts(data.counts||{total:0,byStatus:{},byKind:{}});
   setSelected((current:any)=>current?data.assets?.find((item:any)=>item.id===current.id)||null:null);
   setChecked((current:Set<string>)=>{const ids=new Set((data.assets||[]).map((item:any)=>item.id));const next=new Set([...current].filter(id=>ids.has(id)));return next.size===current.size?current:next});
  }catch(e){onError(e)}finally{setLoading(false)}
 };
 useEffect(()=>{const timer=setTimeout(load,180);return()=>clearTimeout(timer)},[kind,status,query]);
 const open=(asset:any)=>{setCandidateEntry('');setCandidateName('');setSelected(asset);setEdit({title:asset.title||'',description:asset.description||'',tags:(asset.tags||[]).join(', ')})};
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
 const toggleChecked=(id:string,on:boolean)=>setChecked(current=>{const next=new Set(current);if(on)next.add(id);else next.delete(id);return next});
 const allChecked=assets.length>0&&assets.every((asset:any)=>checked.has(asset.id));
 const toggleAll=()=>setChecked(allChecked?new Set():new Set(assets.map((asset:any)=>asset.id)));
 const removeCard=async(asset:any)=>{
  if(!window.confirm(`确定从素材库删除「${asset.title}」吗？库内文件也会被移除，原项目不受影响。`))return;
  setBusy(true);
  try{
   await api(`/api/library/${asset.id}/delete`,{});
   if(selected?.id===asset.id)setSelected(null);
   toggleChecked(asset.id,false);
   await load();
  }catch(e){onError(e)}finally{setBusy(false)}
 };
 const removeChecked=async()=>{
  const ids=[...checked];
  if(!ids.length)return;
  if(!window.confirm(`确定从素材库删除所选 ${ids.length} 个素材吗？库内文件也会被移除，原项目不受影响。`))return;
  setBusy(true);
  try{
   const failed:string[]=[];
   for(const id of ids){
    try{await api(`/api/library/${id}/delete`,{})}catch(e:any){failed.push(e.message||String(e))}
   }
   if(selected&&ids.includes(selected.id))setSelected(null);
   setChecked(new Set());
   await load();
   if(failed.length)onError(Error(`有 ${failed.length} 个素材未能删除：${failed.join('；')}`));
  }finally{setBusy(false)}
 };
 return <div className="library-page">
  <div className="analysis-head library-head">
   <div><span className="eyebrow">ASSET LIBRARY</span><h2>素材库</h2><p className="muted">手动收录真实创作素材、认可案例与动效候选。素材审核与共享索引整理不再阻塞创作；新任务只读取所选案例与偏好。</p></div>
   <div className="library-total"><strong>{counts.total||0}</strong><span>个素材</span></div>
  </div>
  <details className="panel"><summary>收录项目素材 / 保存认可案例</summary><p className="muted">收录将已生成素材登记为待审核候选，不启动 AI；保存案例须明确确认复用授权，并绑定实际作品版本与源码。</p>
   <label className="field-label">来源项目<select value={caseProject} onChange={e=>setCaseProject(e.target.value)}><option value="">选择项目…</option>{projects.map(item=><option key={item.id} value={item.id}>{item.title||item.id}</option>)}</select></label>
   <button disabled={!caseProject||busy} onClick={()=>void collect()}>收录已有项目素材</button> <button className="secondary" disabled={busy} onClick={()=>void refreshIndex()}>整理共享素材索引</button>
   {caseProject&&<><label className="field-label">认可作品<select value={caseHash} onChange={e=>{setCaseHash(e.target.value);setCaseScene('')}}><option value="">请选择可用作品</option>{caseRevisions.map(item=><option value={item.hash} key={item.hash}>{item.stage==='production'?'成片':'首镜'} · {item.engine} · {String(item.hash).slice(0,10)}</option>)}</select></label>
    {selectedCaseRevision&&<><label className="field-label">案例范围<select value={caseScene} onChange={e=>setCaseScene(e.target.value)}><option value="">整片</option>{selectedCaseRevision.scenes.map((scene:any)=><option value={scene.id} key={scene.id}>{scene.id} · {scene.design||''}</option>)}</select></label>
    <label className="field-label">案例标题（可选）<input value={caseTitle} onChange={e=>setCaseTitle(e.target.value)}/></label>
    <label className="field-label">认可的视觉 / 创作经验<textarea rows={2} value={caseDescription} onChange={e=>setCaseDescription(e.target.value)}/></label>
    <label className="field-label">认可的个人偏好（每行一条，可选）<textarea rows={2} value={casePrefs} onChange={e=>setCasePrefs(e.target.value)} placeholder="例如：字幕简洁，开场3秒呈现重点；以后逐项选择"/></label>
    <label className="field-label">复用授权（必填）<input value={caseLicense} onChange={e=>setCaseLicense(e.target.value)} placeholder="说明对作品及引用素材的复用权；如有仅限非商业用途请注明"/></label>
    <button disabled={busy||!caseLicense.trim()} onClick={()=>void saveCase()}>确认认可并保存为案例</button></>}
   </>}
   {libraryNotice&&<p role="status">{libraryNotice}</p>}
  </details>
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
    {assets.length>0&&<label className="library-select-all"><input type="checkbox" checked={allChecked} onChange={toggleAll} disabled={busy}/> 全选</label>}
   </div>
  </div>
  {checked.size>0&&<div className="library-batch-bar"><span>已选 {checked.size} 个素材</span><button className="library-batch-delete" disabled={busy} onClick={()=>void removeChecked()}>{busy?'正在删除…':`批量删除所选（${checked.size}）`}</button><button className="link" disabled={busy} onClick={()=>setChecked(new Set())}>取消选择</button></div>}
  <div className="library-layout">
   <div className="library-main">
    {loading&&!assets.length?<div className="panel"><p className="muted">正在读取素材库…</p></div>:assets.length?
     <div className="library-grid">{assets.map(asset=><div key={asset.id} role="button" tabIndex={0} className={`library-card ${selected?.id===asset.id?'active':''} ${checked.has(asset.id)?'checked':''}`} onClick={()=>open(asset)} onKeyDown={e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();open(asset)}}}>
      <div className="library-thumb">
       <label className="library-card-check" title="选择该素材" onClick={e=>e.stopPropagation()}><input type="checkbox" aria-label={`选择 ${asset.title}`} checked={checked.has(asset.id)} disabled={busy} onChange={e=>toggleChecked(asset.id,e.target.checked)}/></label>
       <button type="button" className="library-card-delete" title="从素材库删除" aria-label={`从素材库删除 ${asset.title}`} disabled={busy} onClick={e=>{e.stopPropagation();void removeCard(asset)}}>删除</button>
       <AssetPreview asset={asset}/>
      </div>
      <div className="library-card-body">
       <div className="library-card-top"><span className={`badge kind-${asset.kind}`}>{kindLabels[asset.kind]||asset.kind}</span><span className={`job-pill ${asset.status}`}>{statusLabels[asset.status]||asset.status}</span></div>
       <strong title={asset.title}>{asset.title}</strong>
       <small>{formatSize(asset.size)}{asset.durationSeconds?` · ${formatDuration(asset.durationSeconds)}`:''}{asset.width&&asset.height?` · ${asset.width}×${asset.height}`:''}</small>
       {asset.tags?.length?<div className="library-tags">{asset.tags.slice(0,3).map((tag:string)=><span key={tag}>{tag}</span>)}</div>:null}
       <small className="library-source">{asset.provenance?.provider||asset.sources?.[0]?.provider||asset.sources?.[0]?.projectTitle||asset.sources?.[0]?.origin||'未知来源'}</small>
      </div>
     </div>)}</div>
    :<div className="panel library-empty"><span className="library-empty-icon">◈</span><h3>素材库还是空的</h3><p className="muted">在上方选择已完成项目手动收录素材。相同内容按指纹去重；认可案例单独登记。</p></div>}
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
      {selected.metadata?.componentCandidate?<span className="muted">候选等待维护者独立测试、许可核验及工程登记</span>:selected.status!=='approved'?<button disabled={busy} onClick={()=>applyUpdate({status:'approved'})}>审核通过</button>:<button className="secondary" disabled={busy} onClick={()=>applyUpdate({status:'candidate'})}>移回待审核</button>}
      {selected.status!=='rejected'&&<button className="secondary" disabled={busy} onClick={()=>applyUpdate({status:'rejected'})}>拒绝</button>}
     </div>
     <details open><summary>来源与元信息</summary>
      <p className="muted">SHA-256：{selected.sha256?.slice(0,16)}…</p>
      <p className="muted">授权：{selected.license?.note||selected.license?.status||'未知'}</p>
      {selected.css&&<p className="muted">字体 CSS：<code style={{wordBreak:'break-all'}}>{selected.css}</code></p>}
      {selected.provenance&&<p className="muted">原始来源：{[selected.provenance.provider,selected.provenance.sourceUrl||selected.provenance.pageUrl].filter(Boolean).join(' · ')}</p>}
      {selected.quality?.best&&selected.quality.best.id!==selected.id&&<p className="muted">更高质量版本已存在：{selected.quality.best.title}（{selected.quality.best.mime}）</p>}
      {selected.metadata?.codec&&<p className="muted">编码：{selected.metadata.codec}{selected.metadata.sampleRate?` · ${selected.metadata.sampleRate}Hz`:''}{selected.metadata.channels?` · ${selected.metadata.channels}声道`:''}</p>}
      {(selected.sources||[]).map((source:any,index:number)=><p key={index} className="library-provenance"><strong>{originLabels[source.origin]||source.origin}</strong> · {source.projectTitle||source.projectId||'—'} {source.stage?`· ${source.stage}`:''} {source.sceneId?`· ${source.sceneId}`:''}<br/><small className="muted">{source.relativePath||''}{source.skillId?` · ${source.skillId}`:''}{source.agentId?` · ${source.agentId}`:''}</small></p>)}
     </details>
     {selected.metadata?.creativeCase&&<details><summary>案例版本 / 动效候选</summary><p className="muted">作品版本 {selected.metadata.creativeCase.revisionHash} · {selected.metadata.creativeCase.engine}</p><p>{selected.metadata.creativeCase.preferences?.join('；')}</p>
     <label className="field-label">候选源码<select value={candidateEntry} onChange={e=>setCandidateEntry(e.target.value)}><option value="">选择实际源文件</option>{selected.metadata.creativeCase.source.files.filter((item:any)=>/\.(tsx?|jsx?|js|mjs|html|css)$/.test(item.path)).map((item:any)=><option key={item.path} value={item.path}>{item.path}</option>)}</select></label>
     <label className="field-label">组件 ID<input value={candidateName} onChange={e=>setCandidateName(e.target.value)} placeholder="my-motion-card"/></label><button disabled={!candidateEntry||!candidateName||busy} onClick={()=>void proposeCandidate()}>登记动效组件候选</button></details>}
     {!selected.metadata?.creativeCase&&!selected.metadata?.componentCandidate&&<div style={{display:'flex',gap:8,alignItems:'center',marginTop:8,flexWrap:'wrap'}}>
      <select aria-label="选择项目" value={copyProject} onChange={e=>{setCopyProject(e.target.value);setExportResult(null)}}>
       <option value="">选择项目…</option>
       {projects.map((project:any)=><option key={project.id} value={project.id}>{project.title||project.id}</option>)}
      </select>
      <button disabled={busy||!copyProject} onClick={copyToProject}>复用到此项目</button>
     </div>}
     {exportResult&&<p className="muted">已复制到：{exportResult.asset?.relativePath}</p>}
     <button className="link library-delete" onClick={remove} disabled={busy}>从素材库删除</button>
    </section>:<section className="panel library-detail-empty"><span className="eyebrow">DETAIL</span><h3>选择一个素材</h3><p className="muted">点击左侧卡片查看预览、来源与元信息，可以审核通过、拒绝或修改标签；卡片右上角可删除，勾选后可批量删除。</p></section>}
   </aside>
  </div>
 </div>;
}
