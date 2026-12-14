import React,{useEffect,useState} from 'react';
import {api,uploadManual} from '../api/client';
import {AssetNeeds} from '../components/AssetNeeds';
import {CapabilityPanel} from '../components/CapabilityPanel';

const statusGroups=[
 {key:'existing',title:'已有素材',hint:'已在项目中且已分析'},
 {key:'to_retrieve',title:'待检索素材',hint:'需要从网页、图片库或公开视频获取'},
 {key:'to_generate',title:'待生成素材',hint:'需要 AI 生成或用户补拍/配音'},
 {key:'to_animate',title:'待制作动效',hint:'由 Skill 的动效配方或 Remotion 图形实现'},
 {key:'unavailable',title:'无法满足的需求',hint:'当前能力或授权不允许，制作时会明确跳过'},
];
const analysisLabels:Record<string,string>={pending:'等待分析',probed:'客观信息已提取',described:'已结合 AI 说明',unreadable:'无法读取'};
const kindLabels:Record<string,string>={audio:'音频',video:'视频',image:'图片',subtitle:'字幕',code:'代码',document:'文档',webpage:'网页',graphic:'图形',other:'文件'};

function AssetCard({project,asset,onNote}:{project:any;asset:any;onNote:(id:string,text:string)=>void}){
 const [note,setNote]=useState(asset.description||''),[editing,setEditing]=useState(false);
 const previewable=asset.type==='image'||asset.type==='video';
 const src=previewable?`/asset-input/${project.id}?path=${encodeURIComponent(asset.relativePath)}`:null;
 return <div className="asset-card analysis-asset">
  {asset.type==='image'&&src?<img src={src} alt={asset.relativePath}/>:asset.type==='video'&&src?<video src={src} controls preload="metadata"/>:<div className="asset-icon">{asset.type==='audio'?'♫':asset.type==='code'?'{}':asset.type==='document'?'▤':'▣'}</div>}
  <div className="asset-card-body">
   <strong title={asset.relativePath}>{asset.relativePath}</strong>
   <small>{kindLabels[asset.type]||asset.type} · {analysisLabels[asset.analysisStatus]||asset.analysisStatus}{asset.duration?` · ${asset.duration.toFixed(1)}s`:''}</small>
   {asset.metadata?.subtitleCues?<small>{asset.metadata.subtitleCues} 条字幕</small>:null}
   {asset.metadata?.width?<small>{asset.metadata.width}×{asset.metadata.height}</small>:null}
   {asset.analysisError&&<small className="fail">{asset.analysisError}</small>}
   {asset.inference&&<div className={'inference '+(asset.inference.verified?'verified':'unverified')}><span className="eyebrow">AI 推断 · {asset.inference.verified?'有读取证据':'未在运行记录中验证'}</span><p>{asset.inference.text}</p></div>}
   {asset.description&&!asset.inference&&<p className="muted">{asset.description}</p>}
   {asset.keyframes?.length?<details><summary>关键帧 {asset.keyframes.length} 张</summary><div className="keyframes">{asset.keyframes.map((file:string)=><img key={file} src={`/api/projects/${project.id}/asset-frame/${encodeURIComponent(file.split('/').at(-1))}`} alt="视频关键帧"/>)}</div></details>:null}
   {asset.license?.status&&<small className="muted">授权：{({unknown:'未知',clear:'明确',pending_review:'待确认',accepted:'已确认',user_owned:'自有'}[asset.license.status]||asset.license.status)}</small>}
   {editing?<div className="note-editor"><textarea value={note} onChange={e=>setNote(e.target.value)} placeholder="说明这个素材内容与用途（用户说明，会作为已确认描述）"/><div className="actions"><button onClick={()=>{onNote(asset.id,note);setEditing(false)}}>保存说明</button><button className="secondary" onClick={()=>{setNote(asset.description||'');setEditing(false)}}>取消</button></div></div>:<button className="link" onClick={()=>setEditing(true)}>{asset.description?'修改说明':'补充说明'}</button>}
  </div>
 </div>;
}

export function CreativeAnalysis({project,action,capabilities}:{project:any;action:(name:string,data?:any)=>Promise<boolean>;capabilities:any}){
 const [plan,setPlan]=useState<any>(null),[error,setError]=useState(''),[feedback,setFeedback]=useState(''),[busy,setBusy]=useState(false),[tab,setTab]=useState<'assets'|'plan'|'needs'>('plan');
 const refresh=()=>api('/api/projects/'+project.id+'/creative-plan').then(setPlan).catch(e=>setError(e.message));
 useEffect(()=>{refresh()},[project.id,project.revisions?.plan?.jobId,project.status]);
 const reviewing=project.status==='PLAN_REVIEW';
 const data=plan?.plan;
 const needs=plan?.needs||data?.assets?.needs||[];
 const manifest=plan?.manifest||project.assetManifest;
 const checkpoint=plan?.checkpoint||project.checkpoints?.plan;
 const report=project.capabilityReport;
 const preset=(capabilities?.presets||[]).find((item:any)=>item.id===project.preset);
 if(error&&!data)return <div className="panel error">{error}</div>;
 if(!data)return <div className="panel"><h3>AI 创作分析</h3><p className="muted">{project.status==='ANALYZING'?'正在提取素材信息（FFprobe、字幕、关键帧）…':project.status==='PLANNING'?'正在根据素材与 Skill 规则生成创作方案…':project.status==='FAILED'?project.error||'规划失败':'等待分析结果'}</p></div>;
 const groups=statusGroups.map(group=>({...group,items:needs.filter((need:any)=>need.status===group.key)}));
 const approve=async()=>{setBusy(true);try{await action('plan/approve',{hash:plan?.revision?.hash||project.revisions.plan.hash})}finally{setBusy(false)}};
 const replan=async()=>{if(!feedback.trim())return;setBusy(true);try{if(await action('replan',{feedback}))setFeedback('')}finally{setBusy(false)}};
 const updateNote=async(assetId:string,text:string)=>{try{await api(`/api/projects/${project.id}/assets/note`,{assetId,description:text});refresh()}catch(e:any){setError(e.message)}};
 return <div className="creative-analysis">
  <div className="analysis-head">
   <div><span className="eyebrow">AI CREATIVE ANALYSIS</span><h2>AI 创作分析 · {project.title}</h2><p className="muted">{project.brief}</p></div>
   <div className="analysis-meta"><span className="badge">{preset?.title||project.preset}</span><span className="badge">{(project.mode||'voice')} · {(project.aspect||'16:9')}</span></div>
  </div>
  <div className="analysis-grid">
   <aside className="analysis-side">
    <CapabilityPanel project={project} preset={preset} report={report}/>
    <section className="panel">
     <span className="eyebrow">SOURCE VERSION</span><h3>Skill 来源版本</h3>
     {Object.entries(project.skillVersions||{}).length?Object.entries(project.skillVersions||{}).map(([id,value]:any)=><p key={id}><strong>{id}</strong><br/><small className="muted">{value.version} · 记录于 {new Date(value.at).toLocaleString()}</small></p>):<p className="muted">尚未记录（首次规划完成后写入）</p>}
     {report?.manifest?.requiresRevalidation&&<p className="fail">检测到 Skill 升级，需要重新验证兼容性后再制作。</p>}
    </section>
   </aside>
   <main className="analysis-main">
    <div className="analysis-tabs" role="tablist">
     <button role="tab" aria-selected={tab==='plan'} className={tab==='plan'?'active':''} onClick={()=>setTab('plan')}>创作方案</button>
     <button role="tab" aria-selected={tab==='assets'} className={tab==='assets'?'active':''} onClick={()=>setTab('assets')}>素材识别 {manifest?.assets?.length||0}</button>
     <button role="tab" aria-selected={tab==='needs'} className={tab==='needs'?'active':''} onClick={()=>setTab('needs')}>素材需求 {needs.length}</button>
    </div>
    {tab==='plan'&&<>
     <section className="panel">
      <span className="eyebrow">UNDERSTANDING</span><h3>素材理解</h3><p>{data.understanding.summary}</p>
      {data.understanding.narrationAsset&&<p><span className="badge">主口播</span> {data.understanding.narrationAsset}</p>}
      {data.understanding.assetNotes?.length?<details><summary>逐件素材说明（{data.understanding.assetNotes.length}）</summary>{data.understanding.assetNotes.map((note:any)=><p key={note.path}><small>{note.path}</small><br/>{note.note}</p>)}</details>:null}
     </section>
     <section className="panel">
      <span className="eyebrow">STYLE</span><h3>视觉方向建议</h3><p>{data.style.direction}</p>
      {data.style.references?.length?<p className="muted">参考：{data.style.references.join('、')}</p>:null}
      {data.style.notes?<p className="muted">{data.style.notes}</p>:null}
      {data.capabilityUse?.length?<details><summary>本次用到的 Skill 能力</summary>{data.capabilityUse.map((use:any,i:number)=><p key={i}><strong>{use.capability}</strong> · {use.note||''}<br/><small className="muted">{use.sources.join('、')}</small></p>)}</details>:null}
     </section>
     <section className="panel">
      <span className="eyebrow">SHOT DRAFT</span><h3>镜头草案 · {data.scenes.length} 镜</h3>
      {data.scenes.map((scene:any)=><article key={scene.id} className="plan-card">
       <header><strong>{scene.id}</strong>{scene.durationSeconds?<span>{scene.durationSeconds}s</span>:null}<span className="muted">{scene.purpose}</span></header>
       <p>{scene.narration||'（无口播）'}</p>
       <p className="muted">{scene.visual}</p>
       {scene.motion?.length?<div className="motion-suggestions">{scene.motion.map((motion:any,i:number)=><span key={i} className={'badge motion-'+motion.kind}>{motion.kind==='motion_recipe'?`动效卡 ${motion.skill||''} ${motion.id||''}`:motion.kind==='remotion_graphic'?'Remotion 图形':motion.kind==='native_editor'?'原生编辑器':'无动效'}{motion.note?` · ${motion.note}`:''}</span>)}</div>:null}
       <div className="scene-assets">{scene.assets?.length?scene.assets.map((asset:string)=><span key={asset} className="chip">{asset}</span>):<span className="muted">无现成文件</span>}{scene.assetRefs?.length?scene.assetRefs.map((ref:string)=>{const need=needs.find((item:any)=>item.id===ref);return <span key={ref} className={'chip need-'+need?.status}>{need?.description||ref}</span>}):null}</div>
      </article>)}
     </section>
     <section className="panel">
      <h3>采用的 Skill 依据</h3><p className="muted">{data.skillSources.join('、')}</p>
      {plan?.revision?.evidence&&<p className="muted">{plan.revision.evidence.existence==='passed'?'文件存在核对通过':'文件存在核对未通过'} · 读取记录：{plan.revision.evidence.readEvidence}</p>}
      {data.openQuestions?.length?<><h3>需要你决定</h3>{data.openQuestions.map((question:string)=><p key={question}>· {question}</p>)}</>:null}
      <details><summary>运行记录原文</summary><pre>{plan?.revision?.transcript||'（未保存）'}</pre></details>
     </section>
    </>}
    {tab==='assets'&&<section className="panel"><h3>已上传素材与识别结果</h3><p className="muted">客观信息（时长、画幅、字幕条数、关键帧）来自 FFprobe/FFmpeg；AI 描述单独标注，未被读取记录证实时不会显示为已确认。说明未确认的文件不会进入正式方案。</p>
     <div className="asset-grid">{(manifest?.assets||[]).map((asset:any)=><AssetCard key={asset.id} project={project} asset={asset} onNote={updateNote}/>)}</div>
     {!manifest?.assets?.length&&<p className="muted">还没有素材。</p>}
    </section>}
    {tab==='needs'&&<AssetNeeds project={project} plan={plan} needs={needs} onChanged={refresh} onError={setError}/>}
   </main>
   <aside className="analysis-review">
    <section className="panel sticky">
     <span className="eyebrow">PLAN REVIEW</span><h3>{checkpoint?.title||'创作方案审核'}</h3>
     <p className="muted">{checkpoint?.description||'确认方案后才会开始分镜与制作'}</p>
     <p><span className={'badge '+(checkpoint?.status==='approved'?'ok':'pending')}>{checkpoint?.status==='approved'?'已批准':'待审核'}</span> {plan?.revision?.hash?.slice(0,8)}</p>
     <div className="need-summary">{statusGroups.map(group=>{const count=needs.filter((need:any)=>need.status===group.key).length;return <p key={group.key} className={group.key}><strong>{count}</strong> {group.title}</p>})}</div>
     {reviewing?<>
      <button disabled={busy} onClick={approve}>{busy?'正在提交…':'确认制作方案，进入分镜与制作'}</button>
      <label className="field-label">让 AI 重新规划<textarea value={feedback} onChange={e=>setFeedback(e.target.value)} placeholder="说明方向调整、素材取舍或风格变化；重新规划会使本方案与后续产物失效"/></label>
      <button className="secondary" disabled={busy||!feedback.trim()} onClick={replan}>重新规划</button>
     </>:(project.status==='PRODUCTION'||project.status==='DELIVERY_REVIEW'||project.status==='COMPLETED')?<p className="muted">方案已批准；查看下方分镜与制作结果。修改素材或方案会失效对应审批版本。</p>:<p className="muted">正在处理，方案生成后可在这里审核。</p>}
     {error&&<p className="error">{error}</p>}
    </section>
    <ManualSupplement project={project} needs={needs} onChanged={refresh} onError={setError}/>
   </aside>
  </div>
 </div>;
}

// A user can always drop files in by hand; they join the project only after
// being linked to a need in the AssetNeeds tab.
function ManualSupplement({project,needs,onChanged,onError}:{project:any;needs:any[];onChanged:()=>void;onError:(e:any)=>void}){
 const [files,setFiles]=useState<File[]>([]),[need,setNeed]=useState(''),[busy,setBusy]=useState(false);
 const upload=async()=>{
  if(!files.length)return;setBusy(true);
  try{
   await uploadManual(project.id,files);
   const listed=await api('/api/providers/manual/search',{projectId:project.id,q:'',limit:50});
   for(const candidate of listed){
    await api('/api/providers/manual/acquire',{projectId:project.id,needId:need||undefined,candidate});
   }
   setFiles([]);onChanged();
  }catch(e){onError(e)}finally{setBusy(false)}
 };
 return <section className="panel"><span className="eyebrow">MANUAL</span><h3>手动补充素材</h3>
  <p className="muted">无法下载或生成的素材（私有页面截图、补拍照片）可以在这里上传；授权状态记为“自有素材”，由你负责使用权限。</p>
  <label className="field-label">关联素材需求<select value={need} onChange={e=>setNeed(e.target.value)}><option value="">不关联</option>{needs.filter((item:any)=>['to_retrieve','to_generate','unavailable'].includes(item.status)).map((item:any)=><option key={item.id} value={item.id}>{item.id} · {item.description}</option>)}</select></label>
  <input type="file" multiple onChange={e=>setFiles(Array.from(e.target.files||[]))}/>
  {files.length>0&&<small className="muted">待上传：{files.map(file=>file.name).join('、')}</small>}
  <button disabled={busy||!files.length} onClick={upload}>{busy?'正在上传并分析…':'上传并加入项目'}</button>
 </section>;
}
