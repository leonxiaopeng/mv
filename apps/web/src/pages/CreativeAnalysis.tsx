import React,{useEffect,useState} from 'react';
import {api,uploadManual,uploadReferenceImages} from '../api/client';
import {AssetNeeds} from '../components/AssetNeeds';
import {CapabilityPanel} from '../components/CapabilityPanel';
import {AgentActivity} from '../components/AgentActivity';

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

const normalizeAssetRef=(ref:string)=>String(ref||'').replace(/^public\/assets\//,'').replace(/^assets\//,'').replace(/^\/+/, '');
const storyboardFolderName=(index:number,scene:any)=>{
 const raw=String(scene.purpose||scene.title||scene.id||'镜头').replace(/[，。！？：；、,.!?:;\s]+/g,' ').trim();
 return `D${String(index+1).padStart(2,'0')}_${raw.slice(0,16).trim()||scene.id}`;
};
function matchSceneAssets(scene:any,assets:any[]){
 const refs=[...(scene.assets||[]),...(scene.assetRefs||[])].filter((ref:any)=>typeof ref==='string');
 const matched:any[]=[];const seen=new Set<string>();
 for(const ref of refs){
  const clean=normalizeAssetRef(ref);
  const asset=assets.find((item:any)=>item.id===ref||item.relativePath===ref||normalizeAssetRef(item.relativePath)===clean||normalizeAssetRef(item.relativePath).endsWith('/'+clean)||item.name===ref);
  if(asset&&asset.id&&!seen.has(asset.id)){seen.add(asset.id);matched.push(asset)}
 }
 return matched;
}
function SceneAssetTile({project,asset}:{project:any;asset:any}){
 const frame=asset.keyframes?.[0];
 const src=asset.type==='image'?`/asset-input/${project.id}?path=${encodeURIComponent(asset.relativePath)}`:frame?`/api/projects/${project.id}/asset-frame/${encodeURIComponent(String(frame).split('/').at(-1)||'')}`:null;
 return <div className="scene-asset-tile">
  {src?<img src={src} alt={asset.relativePath}/>:<span className="tile-icon">{asset.type==='audio'?'♫':asset.type==='code'?'{}':asset.type==='document'||asset.type==='subtitle'?'▤':asset.type==='video'?'▶':'▣'}</span>}
  <div><strong title={asset.relativePath}>{asset.relativePath}</strong><small>{kindLabels[asset.type]||asset.type||'文件'}{asset.duration?` · ${asset.duration.toFixed(1)}s`:''}</small></div>
 </div>;
}

export function CreativeAnalysis({project,action,capabilities}:{project:any;action:(name:string,data?:any)=>Promise<boolean>;capabilities:any}){
 const [plan,setPlan]=useState<any>(null),[error,setError]=useState(''),[feedback,setFeedback]=useState(''),[busy,setBusy]=useState(false),[tab,setTab]=useState<'assets'|'plan'|'needs'|'script'>('plan');
 const [styleConfirmed,setStyleConfirmed]=useState(false);
 const [referenceFiles,setReferenceFiles]=useState<File[]>([]);
 const refresh=()=>api('/api/projects/'+project.id+'/creative-plan').then(setPlan).catch(e=>setError(e.message));
 useEffect(()=>{refresh()},[project.id,project.revisions?.plan?.jobId,project.revisions?.plan?.hash,project.status]);
 useEffect(()=>{setStyleConfirmed(false)},[plan?.revision?.hash,plan?.revision?.jobId]);
 const reviewing=project.status==='PLAN_REVIEW';
 const data=plan?.plan;
 const needs=plan?.needs||data?.assets?.needs||[];
 const manifest=plan?.manifest||project.assetManifest;
 const checkpoint=plan?.checkpoint||project.checkpoints?.plan;
 const styleFrames=plan?.revision?.styleFrames||project.revisions?.plan?.styleFrames||[];
 const report=project.capabilityReport;
 const styleOptions=plan?.styleOptions||[];
 const selectedStyleId=data?.style?.selectedStyleId||plan?.selectedStyleId||null;
 const allAssets=manifest?.assets||[];
 const sceneAssetGroups=(data?.scenes||[]).map((scene:any,index:number)=>({scene,index,assets:matchSceneAssets(scene,allAssets),folder:storyboardFolderName(index,scene)}));
 const groupedAssetIds=new Set(sceneAssetGroups.flatMap((group:any)=>group.assets.map((asset:any)=>asset.id)));
 const unassignedAssets=allAssets.filter((asset:any)=>!groupedAssetIds.has(asset.id));
 const preset=(capabilities?.presets||[]).find((item:any)=>item.id===project.preset);
 if(error&&!data)return <div className="panel error">{error}</div>;
 if(!data){
  const statusMessage=project.status==='ANALYZING'?'正在提取素材信息（FFprobe、字幕、关键帧）…':project.status==='PLANNING'?'Skill 正在生成快速预演草稿：口播稿/字幕、素材用途与粗粒度镜头；静态预览帧由平台同步合成…':project.status==='WAITING_INPUT'?'Skill / Agent 正在等待你的补充回答，请在弹窗中回答，或在上方“创作对话”中回复。':project.status==='FAILED'?project.error||'规划失败':'等待分析结果';
  const latestJob=[...(project.jobs||[])].reverse().find((job:any)=>['running','queued','waiting','failed'].includes(job.status))||(project.jobs||[]).at(-1);
  return <div className="creative-analysis"><div className="panel plan-waiting"><span className="eyebrow">AI PREPRODUCTION</span><h3>AI 素材整理与创作预演</h3><p className="muted">{statusMessage}</p>{latestJob&&<AgentActivity job={latestJob} limit={6}/>}</div></div>;
 }
 const groups=statusGroups.map(group=>({...group,items:needs.filter((need:any)=>need.status===group.key)}));
 const approve=async()=>{setBusy(true);try{await action('plan/approve',{hash:plan?.revision?.hash||project.revisions.plan.hash,styleConfirmed:true})}finally{setBusy(false)}};
 const replan=async()=>{if(!feedback.trim())return;setBusy(true);try{if(await action('replan',{feedback}))setFeedback('')}finally{setBusy(false)}};
 const updateNote=async(assetId:string,text:string)=>{try{await api(`/api/projects/${project.id}/assets/note`,{assetId,description:text});refresh()}catch(e:any){setError(e.message)}};
 const applyStyle=async(styleId:string)=>{setBusy(true);setError('');try{if(await action('plan/style',{styleId}))refresh()}catch(e:any){setError(e.message)}finally{setBusy(false)}};
 const uploadStyleReference=async()=>{const file=referenceFiles[0];if(!file)return;setBusy(true);setError('');try{const uploaded=await uploadReferenceImages([file]);if(uploaded[0]&&await action('plan/style-reference',{image:uploaded[0]})){setReferenceFiles([]);refresh()}}catch(e:any){setError(e.message)}finally{setBusy(false)}};
 return <div className="creative-analysis">
  <div className="analysis-head">
   <div><span className="eyebrow">AI PREPRODUCTION</span><h2>AI 素材整理与创作预演 · {project.title}</h2><p className="muted">{project.brief}</p></div>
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
     <button role="tab" aria-selected={tab==='plan'} className={tab==='plan'?'active':''} onClick={()=>setTab('plan')}>预演方案</button>
     <button role="tab" aria-selected={tab==='script'} className={tab==='script'?'active':''} onClick={()=>setTab('script')}>口播与字幕</button>
     <button role="tab" aria-selected={tab==='assets'} className={tab==='assets'?'active':''} onClick={()=>setTab('assets')}>素材清单 {manifest?.assets?.length||0}</button>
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
      {data.style.selectedStyleName&&<p><span className="badge ok">当前选择风格</span> {data.style.selectedStyleName}</p>}
      {data.style.references?.length?<p className="muted">参考：{data.style.references.join('、')}</p>:null}
      {data.style.notes?<p className="muted">{data.style.notes}</p>:null}
      {data.capabilityUse?.length?<details><summary>本次用到的 Skill 能力</summary>{data.capabilityUse.map((use:any,i:number)=><p key={i}><strong>{use.capability}</strong> · {use.note||''}<br/><small className="muted">{use.sources.join('、')}</small></p>)}</details>:null}
     </section>
     {styleOptions.length>0&&<section className="panel style-options">
      <div className="style-review-header"><div><span className="eyebrow">STYLE IDEAS</span><h3>推荐风格 · 点选即可重新生成预览</h3></div><span className="badge">保留你的真实素材</span></div>
      <p className="muted">选择喜欢的风格后，平台会把风格配色写入方案并立即用你上传的真实素材重新合成静态预览帧；不会替你批准方案。</p>
      <div className="style-option-grid">{styleOptions.map((option:any)=>{const selected=selectedStyleId===option.id;const previewSrc=(option.previewUrl||`/style-option-preview/${project.id}/${encodeURIComponent(option.id)}`)+`?v=${encodeURIComponent(plan?.revision?.hash||'')}`;return <article key={option.id} className={`style-option ${selected?'selected':''}`}>
       <div className="style-option-preview"><img src={previewSrc} alt={`${option.name} 风格关键帧截图`} loading="lazy"/><span className="style-preview-caption">真实素材 · 关键帧风格预览</span></div>
       <strong>{option.name}{selected?' · 当前':''}</strong>
       <p>{option.description}</p>
       <div className="style-tags">{(option.tags||[]).map((tag:string)=><span key={tag} className="chip">{tag}</span>)}</div>
       <button className="secondary" disabled={busy||!reviewing||selected} onClick={()=>applyStyle(option.id)}>{selected?'当前风格':'用此风格生成预览'}</button>
      </article>})}</div>
      <div className="style-reference-box">
       <div><strong>上传参考图，生成专属风格预览</strong><p className="muted">平台会从参考图提取配色与气质，并结合你的真实素材生成一张风格关键帧截图；不会修改原始素材，也不需要重新调用 AI 重写方案。</p></div>
       <div className="style-reference-actions">
        <label className="file-button"><input type="file" accept="image/png,image/jpeg,image/webp,image/gif" onChange={e=>setReferenceFiles(Array.from(e.target.files||[]).slice(0,1))}/>选择参考图</label>
        {referenceFiles[0]&&<span className="muted">{referenceFiles[0].name}</span>}
        <button className="secondary" disabled={busy||!reviewing||!referenceFiles.length} onClick={uploadStyleReference}>{busy?'生成中…':'根据参考图生成风格预览'}</button>
       </div>
      </div>
      {error&&<p className="fail">{error}</p>}
     </section>}
     <section className="panel plan-style-frames">
      <div className="style-review-header"><div><span className="eyebrow">STATIC PREVIEW</span><h3>静态预览帧</h3></div><span className="badge">确认后进入关键帧与分镜确认</span></div>
      <p className="muted">这些静态预览帧由 Skill 方案结合上传的真实素材生成，或由平台依据方案与真实素材规范化合成，用于确认配色、构图、画面气质与镜头草案；若 Skill 帧未使用真实素材，平台会改用真实素材重新合成。</p>
      {styleFrames.length?<div className="plan-style-grid">{styleFrames.map((frame:any,index:number)=><figure key={index}>
       <img src={`/plan-style-frame/${project.id}/${plan?.revision?.jobId||project.revisions?.plan?.jobId}/${index}`} alt={frame.title||`静态预览帧 ${index+1}`}/>
       <figcaption><strong>{frame.title||`静态预览帧 ${index+1}`}</strong>{frame.note?<span>{frame.note}</span>:null}<small className={frame.generatedBy==='agent'?'ok':'muted'}>{frame.generatedBy==='agent'?'Skill / AI 产出':'平台依据 Skill 方案规范化渲染'}</small></figcaption>
      </figure>)}</div>:<p className="muted">当前方案没有静态预览帧记录（旧项目或生成失败）；可以让 AI 重新规划后再确认视觉方向。</p>}
     </section>
     <section className="panel">
      <span className="eyebrow">STORYBOARD DRAFT</span><h3>分镜草案 · {data.scenes.length} 镜</h3>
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
    {tab==='script'&&<>
     <section className="panel">
      <span className="eyebrow">SCRIPT</span><h3>口播稿 / 字幕整理</h3>
      {data.script?<>
       <p className="muted">来源：{data.script.source||'Skill 整理'}{data.script.format?` · ${data.script.format}`:''}</p>
       {data.script.text&&<div className="script-text">{data.script.text}</div>}
       {data.script.notes&&<p className="history-notice">{data.script.notes}</p>}
       {data.script.sentences?.length?<div className="script-sentences">{data.script.sentences.map((sentence:any,index:number)=><div key={index} className="script-sentence">
        <span className="script-time">{sentence.startSeconds!==undefined?`${Number(sentence.startSeconds).toFixed(1)}s`:'—'}{sentence.endSeconds!==undefined?` – ${Number(sentence.endSeconds).toFixed(1)}s`:''}</span>
        {sentence.sceneId&&<span className="badge">{sentence.sceneId}</span>}
        <span>{sentence.text}</span>
       </div>)}</div>:null}
      </>:<>
       <p className="muted">当前 Skill 没有单独输出 script 字段；以下按分镜草案中的镜头口播汇总，用户可以补充要求或让 AI 重新规划以整理完整口播稿。</p>
       {data.scenes.map((scene:any)=><p key={scene.id}><strong>{scene.id}</strong> · {scene.narration||'（无口播）'}</p>)}
      </>}
     </section>
     {(manifest?.assets||[]).some((asset:any)=>asset.type==='subtitle'||asset.type==='audio')&&<section className="panel">
      <span className="eyebrow">AUDIO &amp; SUBTITLES</span><h3>素材中的音频与字幕</h3>
      {(manifest?.assets||[]).filter((asset:any)=>asset.type==='subtitle'||asset.type==='audio').map((asset:any)=><p key={asset.id}><strong>{asset.relativePath}</strong><br/><small className="muted">{asset.type==='subtitle'?`字幕 ${asset.metadata?.subtitleCues||0} 条`:`${kindLabels[asset.type]||asset.type}${asset.duration?` · ${asset.duration.toFixed(1)}s`:''}`} · {analysisLabels[asset.analysisStatus]||asset.analysisStatus}</small></p>)}
     </section>}
    </>}
    {tab==='assets'&&<section className="panel storyboard-assets">
     <div className="style-review-header"><div><span className="eyebrow">STORYBOARD ASSETS</span><h3>按分镜整理的素材</h3></div><span className="badge">{sceneAssetGroups.length} 段 · {groupedAssetIds.size} 个文件已归类</span></div>
     <p className="muted">素材按当前分镜草案的 scenes[].assets 归类，目录结构参考「03_视觉设计」：每段列出本镜使用的真实素材与素材需求，未引用的文件放在下方折叠区。平台只展示 FFprobe/FFmpeg 客观信息，你可以手动补充说明。</p>
     {sceneAssetGroups.map(({scene,index,assets,folder})=><article key={scene.id} className="storyboard-folder">
      <header><div><span className="folder-icon">📁</span><strong>{folder}</strong><small>{scene.id}{scene.durationSeconds?` · ${scene.durationSeconds}s`:''} · {scene.purpose}</small></div><span className="badge">{assets.length} 个素材</span></header>
      <p className="folder-purpose">{scene.visual||scene.purpose}</p>
      {assets.length?<div className="folder-assets">{assets.map((asset:any)=><SceneAssetTile key={asset.id} project={project} asset={asset}/>)}</div>:<p className="muted folder-empty">本镜暂无已匹配的上传素材，可查看素材需求或在下方未归类素材中确认。</p>}
      {scene.assetRefs?.length?<div className="scene-assets folder-needs">{scene.assetRefs.map((ref:string)=>{const need=needs.find((item:any)=>item.id===ref);return <span key={ref} className={'chip need-'+need?.status}>{need?.description||ref}</span>})}</div>:null}
     </article>)}
     {!sceneAssetGroups.length&&<p className="muted">分镜草案还没有镜头，暂时无法按分镜归类素材。</p>}
     {unassignedAssets.length>0&&<details className="unassigned-assets"><summary>未归类素材（{unassignedAssets.length}）· 展开查看与补充说明</summary>
      <div className="asset-grid">{unassignedAssets.map((asset:any)=><AssetCard key={asset.id} project={project} asset={asset} onNote={updateNote}/>)}</div>
     </details>}
     {!allAssets.length&&<p className="muted">还没有素材。</p>}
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
      {styleFrames.length>0&&<label className="style-confirm"><input type="checkbox" checked={styleConfirmed} onChange={e=>setStyleConfirmed(e.target.checked)}/> 我已确认静态预览帧与分镜草案</label>}
      {styleFrames.length>0&&!styleConfirmed&&<p className="muted">请先查看并确认静态预览帧后再继续。</p>}
      <button disabled={busy||(styleFrames.length>0&&!styleConfirmed)} onClick={approve}>{busy?'正在提交…':'确认预演，进入关键帧与分镜确认'}</button>
      <label className="field-label">让 AI 重新规划<textarea value={feedback} onChange={e=>setFeedback(e.target.value)} placeholder="说明方向调整、素材取舍或风格变化；重新规划会使本方案与后续产物失效"/></label>
      <button className="secondary" disabled={busy||!feedback.trim()} onClick={replan}>重新规划</button>
     </>:(checkpoint?.status==='approved'&&(project.status==='PRODUCTION'||project.status==='DELIVERY_REVIEW'||project.status==='COMPLETED'))?<p className="muted">方案已批准；查看下方分镜与制作结果。修改素材或方案会失效对应审批版本。</p>:<p className="muted">{project.status==='FAILED'?'任务失败，请重试或重新规划。':'创作方案尚未批准；生成后可在这里审核。'}</p>}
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
