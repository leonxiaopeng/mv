import React,{useEffect,useRef,useState} from 'react';
import {api,uploadFolder,folderFiles} from '../api/client';
import {assetKind} from '../../../../packages/shared/src/assets';
const kindNames={audio:'音频',video:'视频',image:'图片',subtitle:'字幕',code:'代码',document:'文稿 / 文档',other:'其他文件'};
const DEFAULT_TITLE='',DEFAULT_BRIEF='';
const defaults={mode:'voice',aspect:'16:9'};

// Creating a project now starts at a preset, not at a free-form Skill list.
// The preset decides which Skill is used; capability checks run before the
// creative-analysis stage may begin.
const mediaUrl=(id:string,file:string)=>`/breakdown-media/${id}/${file.split('/').map(encodeURIComponent).join('/')}`;
export function CreateProject({capabilities,capabilitiesLoading=false,onCreate,onError,projects=[],referenceId,onReferenceConsumed}:{capabilities:any;capabilitiesLoading?:boolean;onCreate:(id:string)=>void;onError:(e:any)=>void;projects?:any[];referenceId?:string|null;onReferenceConsumed?:()=>void}){
 const [busy,setBusy]=useState(false),[files,setFiles]=useState<File[]>([]),[progress,setProgress]=useState('');
 const [uploadProgress,setUploadProgress]=useState<{done:number;total:number}|null>(null);
 const [preset,setPreset]=useState(''),[title,setTitle]=useState(DEFAULT_TITLE),[brief,setBrief]=useState(DEFAULT_BRIEF);
 const [mode,setMode]=useState(defaults.mode),[aspect,setAspect]=useState(defaults.aspect);
 const [agent,setAgent]=useState('');
 const [reuse,setReuse]=useState<'new'|'reuse'>('new');
 // 整片风格库（如 Lemo-Opuscar）：独立于制作 Skill，从 /api/style-libraries 读取本机已安装的库。
 const [styleLibrary,setStyleLibrary]=useState<{libraries:any[],styles:any[]}>({libraries:[],styles:[]});
 const [styleError,setStyleError]=useState('');
 const [selectedStyle,setSelectedStyle]=useState<any>(null);
 const [styleQuery,setStyleQuery]=useState('');
 const [styleCategory,setStyleCategory]=useState('');
 const [styleLimit,setStyleLimit]=useState(18);
 const [breakdowns,setBreakdowns]=useState<any[]>([]);
 const [referenceChoice,setReferenceChoice]=useState(referenceId||'');
 const picker=useRef<HTMLInputElement>(null);
 useEffect(()=>{api('/api/breakdowns').then(list=>{const ready=(list||[]).filter((item:any)=>item.stage==='ready'&&Array.isArray(item.outputs?.scenes)&&item.outputs.scenes.length);setBreakdowns(ready);if(referenceId){setPreset('chaipian-remake');setReferenceChoice(referenceId);onReferenceConsumed?.()}else{setReferenceChoice(current=>current||(ready[0]?.id||''))}}).catch(()=>{});},[]);
 useEffect(()=>{const input=picker.current;if(!input)return;input.webkitdirectory=true;input.multiple=true;input.setAttribute('directory','')},[]);
 const agents=(capabilities.adapters||[]).filter((c:any)=>c.kind==='agent');
 const availableAgents=agents.filter((item:any)=>item.ok);
 const chosenAgent=availableAgents.find((item:any)=>item.id===agent)||availableAgents[0];
 const agentDetail=chosenAgent?.detail&&typeof chosenAgent.detail==='object'?chosenAgent.detail:null;
 const defaultModel=typeof agentDetail?.defaultModel==='string'?agentDetail.defaultModel:'';
 const defaultModelAlias=typeof agentDetail?.defaultModelAlias==='string'?agentDetail.defaultModelAlias:'';
 const defaultModelLabel=defaultModel?(defaultModelAlias&&defaultModelAlias!==defaultModel?`${defaultModel}（${defaultModelAlias}）`:defaultModel):'';
 const presets=capabilities.presets||[];
 const current=presets.find((item:any)=>item.id===preset)||presets[0];
 const activePreset=current?.id||'';
 const skillId=current?.skillId||'';
 const remakeMode=Boolean(current?.requiresReference);
 // 只有声明了 styleLibrary 的预设（Table-VideoSOP 系）才提供外部整片风格库；Talkcraft 用 Skill 自己的风格、Shotcraft 用自带主题。
 const allowsStyleLibrary=Boolean(current?.styleLibrary);
 useEffect(()=>{if(!allowsStyleLibrary&&selectedStyle)setSelectedStyle(null)},[allowsStyleLibrary]);
 const selectedReference=breakdowns.find((item:any)=>item.id===referenceChoice)||null;
 const referenceImages=(selectedReference?.outputs?.images||[]).filter((image:any)=>image.group==='frames'||image.group==='overview');
 useEffect(()=>{let live=true;api('/api/style-libraries').then(value=>{if(live)setStyleLibrary({libraries:value.libraries||[],styles:value.styles||[]})}).catch(e=>{if(live)setStyleError(e.message)});return()=>{live=false}},[]);
 const styleCategories=[...new Set((styleLibrary.styles||[]).map((item:any)=>item.category))];
 const styleMatched=(styleLibrary.styles||[]).filter((item:any)=>(!styleCategory||item.category===styleCategory)&&[item.name,item.nameCn,item.id,item.category,item.categoryEn,item.line,item.lineCn,(item.uses||[]).join(' ')].join(' ').toLowerCase().includes(styleQuery.trim().toLowerCase()));
 const visibleStyles=styleMatched.slice(0,styleLimit);
 const selectedStyleLibraryInfo=styleLibrary.libraries.find((library:any)=>library.id===selectedStyle?.library)||null;
 const selected=folderFiles(files),folder=selected[0]?.webkitRelativePath.split('/')[0]||'';
 const counts=selected.reduce((result,file)=>{const kind=assetKind(file.name);result[kind]=(result[kind]||0)+1;return result},{} as Record<string,number>);
 const sameName=(projects||[]).filter((project:any)=>project.title===title.trim());
 const readiness=[
  {label:'创作要求',done:Boolean(title.trim()&&(brief.trim()||remakeMode)),id:'create-brief'},
  {label:'制作模板',done:Boolean(current?.capabilities?.available)&&(!remakeMode||Boolean(selectedReference)),id:'create-preset'},
  {label:'素材文件夹',done:Boolean(selected.length)&&(!remakeMode||selected.some(file=>assetKind(file.name)==='audio')),id:'create-assets'},
  {label:'执行器',done:Boolean(chosenAgent),id:'create-agent'},
 ];
 const ready=readiness.every(item=>item.done);
 const nextStep=readiness.find(item=>!item.done);
 const choose=(event:React.ChangeEvent<HTMLInputElement>)=>{const picked=Array.from(event.target.files||[]);event.target.value='';if(!picked.length)return;
  if(!picked.some(file=>file.webkitRelativePath)){setFiles([]);onError(Error('浏览器按单个文件返回了素材，没有读取整个文件夹。请使用 Chrome、Edge 或 Safari 重新选择素材文件夹。'));return}
  if(!folderFiles(picked).length){setFiles(picked);onError(Error('该文件夹里没有可用素材（隐藏文件和依赖目录会被忽略）'));return}
  setFiles(picked)};
 const submit=async event=>{
  event.preventDefault();
  if(busy)return;
  onError('');
  if(!selected.length){onError(Error('请选择包含素材的文件夹'));return}
  if(!current?.capabilities?.available){onError(Error('当前制作预设缺少必要能力，请查看下方检查结果或更换预设'));return}
  if(remakeMode&&!selectedReference){onError(Error('拆片复刻需要先选择一次已完成的拆片作为参考'));return}
  if(remakeMode&&!selected.some(file=>assetKind(file.name)==='audio')){onError(Error('拆片复刻需要上传你的口播配音音频（mp3/wav/m4a 等），新片的节奏与画面都按你的口播来对齐'));return}
  if(sameName.length&&reuse==='reuse'){onCreate(sameName[0].id);return}
  setBusy(true);
  try{
   const data=new FormData(event.currentTarget);
   const assets=await uploadFolder(files,(done,total,name)=>{setUploadProgress({done,total});setProgress(`正在导入 ${done} / ${total}${name?' · '+name:''}`)});
   const projectTitle=String(data.get('title')||'').trim();
   // A same-name project is never silently overwritten: the user either reuses
   // it or the name is versioned.
   let finalTitle=projectTitle;
   if(sameName.length&&reuse==='new')finalTitle=`${projectTitle} · v${sameName.length+1}`;
   const agentId=chosenAgent?.id||String(data.get('agent')||'');
   const model=String(data.get('model')||'').trim()||undefined;
   const artifactAdapter='talkcraft-artifacts';
   const config={preset:activePreset,plan:{agent:agentId,model},storyboard:{agent:agentId,artifact:artifactAdapter,model},production:{agent:agentId,artifact:artifactAdapter,model},model};
   const styleTemplate=allowsStyleLibrary?selectedStyle:null;
   const template=styleTemplate?{styleLibrary:styleTemplate.library,style:{id:styleTemplate.id,name:styleTemplate.name,nameCn:styleTemplate.nameCn,category:styleTemplate.category,film:styleTemplate.film,filmCn:styleTemplate.filmCn,line:styleTemplate.line,lineCn:styleTemplate.lineCn,uses:styleTemplate.uses}}:null;
   const effectiveBrief=String(data.get('brief')||brief).trim()||(remakeMode&&selectedReference?`复刻拆片「${selectedReference.title}」（${(selectedReference.outputs?.scenes||[]).length} 镜）的画面结构与节奏，口播、文字、画面和声音全部换成我的素材`: '');
   if(!effectiveBrief){onError(Error('请填写创作要求'));return}
   const project=await api('/api/projects',{title:finalTitle,brief:effectiveBrief,assets,sourceFolder:folder,config,preset:activePreset,mode,aspect,template,referenceBreakdownId:remakeMode?selectedReference?.id:undefined});
   await api(`/api/projects/${project.id}/analyze`,{});
   onCreate(project.id);
  }catch(e){onError(e)}finally{setBusy(false);setProgress('');setUploadProgress(null)}
 };
 return <div className="create-workspace">
  <div className="create-heading"><div><h2>创建视频项目</h2><p>从一个想法开始。定义内容、挑选制作方式，再交给 AI 一起创作。</p></div><span className="create-draft"><i/>创作准备</span></div>
 <form className="create-layout" onSubmit={submit}>
  <div className="create-settings">
  <section className="create-section" id="create-brief"><div className="create-section-head"><h3>创作内容</h3><span>基本信息</span></div>
   <label className="create-field">项目名称<input name="title" required disabled={busy} value={title} placeholder="给你的作品起一个名字" onChange={e=>setTitle(e.target.value)}/></label>
   {sameName.length>0&&<div className="panel duplicate-warning"><strong>已有同名项目</strong><p className="muted">{sameName.map((project:any)=>`${project.title} · ${project.status}`).join('；')}</p>
    <label><input type="radio" checked={reuse==='new'} onChange={()=>setReuse('new')}/> 创建新版本（名称自动加 v{sameName.length+1}，不覆盖原工程）</label>
    <label><input type="radio" checked={reuse==='reuse'} onChange={()=>setReuse('reuse')}/> 复用原项目（回到原工程继续）</label>
    {reuse==='reuse'&&<p className="muted">复用会打开已有项目，不重新导入素材。<button type="button" className="secondary" onClick={()=>sameName[0]&&onCreate(sameName[0].id)}>打开 {sameName[0]?.title}</button></p>}
   </div>}
   <label className="create-field">创作要求<textarea name="brief" value={brief} onChange={e=>setBrief(e.target.value)} required={!remakeMode} disabled={busy} placeholder={remakeMode?'补充复刻侧重点（可选）':'这支视频要讲什么？想传达怎样的感觉？'}/></label>
   <div className="create-format-row">
    <fieldset className="create-segment-field" disabled={busy}><legend>制作模式</legend><div className="studio-segmented">{[{value:'voice',label:'口播驱动'},{value:'silent',label:'纯画面'}].map(item=><label key={item.value} className={mode===item.value?'active':''}><input type="radio" name="mode" value={item.value} checked={mode===item.value} onChange={()=>setMode(item.value)}/>{item.label}</label>)}</div></fieldset>
    <fieldset className="create-segment-field" disabled={busy}><legend>画面比例</legend><div className="studio-segmented aspect-segments">{['16:9','9:16','1:1'].map(value=><label key={value} className={aspect===value?'active':''}><input type="radio" name="aspect" value={value} checked={aspect===value} onChange={()=>setAspect(value)}/><i className={'aspect-icon aspect-'+value.replace(':','-')} aria-hidden="true"/>{value}</label>)}</div></fieldset>
   </div>
  </section>
  <section className="create-section" id="create-preset"><div className="create-section-head"><h3>制作方式</h3><span>选择模板</span></div>
   <fieldset className="create-presets" disabled={busy} aria-label="选择制作模板">
   {presets.map((item:any)=><label key={item.id} className={'preset-option '+(activePreset===item.id?'active':'')}>
    <input type="radio" name="preset" value={item.id} checked={activePreset===item.id} onChange={()=>setPreset(item.id)}/>
    <span className="preset-content"><span className="preset-visual" data-kind={item.requiresReference?'reference':item.nativeEditor==='preferred'?'editor':'video'} aria-hidden="true"><i/><i/><i/></span><strong>{item.title}</strong>{item.experimental&&<span className="badge experimental">实验</span>}<small>{item.description}</small>
    <small className="muted">Skill：{item.skillId}{item.motionSkillId?' + 动效 '+item.motionSkillId:''} · {item.nativeEditor==='preferred'?'优先原生编辑器':'通用预览'}</small>
    <small className={item.capabilities?.available?'ok':'fail'}>{item.capabilities?.available?'● 能力检查通过':'○ 能力检查未通过'}</small>
    {!item.capabilities?.available&&<details><summary>查看检查项</summary><ul>{(item.capabilities?.checks||[]).map((check:any)=><li key={check.id}>{check.ok?'✔':'✖'} {check.id} · {check.detail}</li>)}</ul></details>}
    </span></label>)}
   {!presets.length&&<p className="studio-loading" role="status">{capabilitiesLoading?<><span className="studio-spinner"/>正在检查制作模板…</>:'能力注册表未返回制作预设。'}</p>}
  </fieldset>
  </section>
  {remakeMode&&<div className="panel reference-upload">
   <div className="asset-manager-head"><div><span className="eyebrow">CHAIPIAN REMAKE · 拆片复刻</span><h3>选择拆片参考</h3></div><small>只借鉴结构 · 不复制原片内容</small></div>
   <p className="muted">选择一次已完成的拆片。平台会把它的镜头表、统计与总结作为只读参考交给创作流程：按参考的镜头数、节奏、构图关系、字处理和动作复刻；原片的口播、文字、角色和画面必须全部换成你自己的素材、音频与字幕。拆片还没做完？先去左侧「✂ 拆片」完成一次拆片。</p>
   {breakdowns.length?<div className="preset-options">{breakdowns.map((item:any)=>{const scenes=item.outputs?.scenes||[];return <label key={item.id} className={'preset-option '+(referenceChoice===item.id?'active':'')}>
    <input type="radio" name="referenceBreakdown" value={item.id} checked={referenceChoice===item.id} onChange={()=>setReferenceChoice(item.id)}/>
    <span><strong>{item.title}</strong><small>{scenes.length} 镜 · {scenes.reduce((total:number,scene:any)=>total+Math.max(0,Number(scene.end||0)-Number(scene.start||0)),0).toFixed(1)} 秒 · {item.outputs?.markdown?.['总结.md']?'含总结与统计':'仅镜头表'}</small>
    <small className="muted">{(scenes.slice(0,4).map((scene:any)=>scene.role).filter(Boolean) as string[]).join(' / ')||'镜头表'}</small></span></label>})}</div>:<p className="muted">还没有已完成的拆片。请先到「✂ 拆片」上传参考视频并完成拆片。</p>}
   {selectedReference&&<><h4>参考截帧（只读研究，不会进入成片）</h4><div className="reference-grid">{referenceImages.slice(0,8).map((image:any)=><figure key={image.path} className="reference-item"><img loading="lazy" src={mediaUrl(selectedReference.id,image.path)} alt={image.path}/><figcaption title={image.path}>{image.path}</figcaption></figure>)}</div>
    <details><summary>查看镜头表（{selectedReference.outputs.scenes.length} 镜）</summary><div className="breakdown-table-wrap"><table className="breakdown-table"><thead><tr><th>镜号</th><th>起止</th><th>角色</th><th>要观众明白</th><th>动作</th></tr></thead><tbody>{selectedReference.outputs.scenes.map((row:any)=><tr key={row.id}><td>{row.id}</td><td>{Number(row.start).toFixed(2)}–{Number(row.end).toFixed(2)}s</td><td>{row.kind} / {row.role}</td><td>{row.point}</td><td>{row.motion}</td></tr>)}</tbody></table></div></details></>}
   {remakeMode&&!breakdowns.length&&<p className="error" role="alert">当前无法使用「拆片复刻」：没有已完成的拆片。</p>}
  </div>}
  {allowsStyleLibrary&&<div className="panel template-picker style-library-picker">
   <div className="asset-manager-head"><div><span className="eyebrow">STYLE LIBRARY · 整片风格库</span><h3>选择整片视觉风格（可选）</h3></div><small>可选 · 仅 {current?.title||skillId} 提供 · 不选则按 Skill 默认风格</small></div>
   <p className="muted">风格库是独立安装的整片风格参考（每套风格带海报、样片与风格描述），和制作 Skill 自带的动效卡无关：选定后，平台会把这种风格的视觉特征注入创作提示，让整片的材质、配色、字形与镜头语法统一到这个风格，不改动你的素材和口播。只展示本机已安装的风格库；原库文档不会复制进项目。</p>
   {styleError&&<p className="muted">风格库读取失败：{styleError}</p>}
   {!styleError&&!styleLibrary.styles.length&&<p className="muted">本机未检测到已安装的风格库。当前支持：Lemo-Opuscar（安装后自动出现在这里；也可设置环境变量 STYLE_LIBRARY_ROOT 指向风格库目录）。</p>}
   {styleLibrary.styles.length>0&&<>
    {styleLibrary.libraries.map((library:any)=><details key={library.id} className="style-library-info" open={selectedStyle?.library===library.id}><summary>{library.title} · {library.count} 种风格{library.recommendedModel?' · 推荐 Claude 模型':''}</summary><p className="muted">{library.description}</p><p className="muted">来源：{library.attribution} · 协议：{library.license}</p><p className="muted">{library.note}</p>{library.url&&<p className="muted">画廊：<a href={library.url} target="_blank" rel="noreferrer">{library.url}</a></p>}</details>)}
    <div className="style-library-controls">
     <input className="template-search" aria-label="搜索风格" value={styleQuery} onChange={e=>{setStyleQuery(e.target.value);setStyleLimit(18)}} placeholder="搜索风格名称、中文名、分类或适用题材（如 水彩、白板、产品拆解、纪录片）"/>
     <div className="style-category-tabs"><button type="button" className={'secondary'+(styleCategory===''?' active':'')} onClick={()=>{setStyleCategory('');setStyleLimit(18)}}>全部 <span>{styleLibrary.styles.length}</span></button>{styleCategories.map((category:string)=><button type="button" key={category} className={'secondary'+(styleCategory===category?' active':'')} onClick={()=>{setStyleCategory(category);setStyleLimit(18)}}>{category}</button>)}</div>
    </div>
    <div className="template-grid style-grid">{visibleStyles.map((style:any)=><button type="button" key={style.library+'/'+style.id} className={'template-card '+(selectedStyle?.library===style.library&&selectedStyle?.id===style.id?'active':'')} onClick={()=>setSelectedStyle(selectedStyle?.id===style.id&&selectedStyle?.library===style.library?null:style)}>
     {style.poster?<img className="template-thumb" loading="lazy" src={`/api/style-libraries/${encodeURIComponent(style.library)}/styles/${encodeURIComponent(style.id)}/poster`} alt={style.nameCn||style.name}/>:<div className="template-thumb-empty">暂无海报</div>}
     <span className="template-card-body"><strong title={style.nameCn?`${style.nameCn} · ${style.name}`:style.name}>{style.nameCn||style.name}</strong><small>{style.category} · {style.name}</small></span>
    </button>)}</div>
    {!styleMatched.length&&<p className="muted">没有匹配的风格，换个关键词试试。</p>}
    {styleMatched.length>styleLimit&&<button type="button" className="secondary" onClick={()=>setStyleLimit(limit=>limit+24)}>显示更多（还有 {styleMatched.length-styleLimit} 种）</button>}
    {selectedStyle&&<div className="template-detail style-detail"><div className="motion-demo"><img src={`/api/style-libraries/${encodeURIComponent(selectedStyle.library)}/styles/${encodeURIComponent(selectedStyle.id)}/poster`} alt={selectedStyle.nameCn||selectedStyle.name}/></div><div>
     <h4>{selectedStyle.nameCn||selectedStyle.name} <span className="muted">· {selectedStyle.name}</span></h4>
     <p>{selectedStyle.lineCn}</p><p className="muted">{selectedStyle.line}</p>
     <p className="muted">分类：{selectedStyle.category} · 样片：《{selectedStyle.filmCn||selectedStyle.film}》</p>
     {selectedStyle.uses?.length>0&&<p className="muted">适用题材：{selectedStyle.uses.join(' · ')}</p>}
     {selectedStyleLibraryInfo?.recommendedModel==='claude'&&<p className="muted">注意：{selectedStyleLibraryInfo.title} 的原始说明是为 Claude 模型调校的，用其他模型制作时风格可能不够稳定。</p>}
     <button type="button" className="secondary" onClick={()=>setSelectedStyle(null)}>不选风格 / 取消选择</button>
    </div></div>}
   </>}
  </div>}
  <section className="create-section folder-picker" id="create-assets"><div className="create-section-head"><h3>{remakeMode?'我的素材':'素材文件夹'}</h3><span>{selected.length?`${selected.length} 个文件`:'导入素材'}</span></div><p className="muted">{remakeMode?'选择包含口播配音音频（必须）、字幕、图片和视频的文件夹。请勿放入参考原片。':'选择一个包含视频、图片、音频和文稿的文件夹，自动分析素材并保留子目录。'}</p>
   <input ref={picker} type="file" hidden {...({webkitdirectory:'',directory:''} as any)} disabled={busy} onChange={choose}/>
   <button type="button" className="create-folder-control" disabled={busy} onClick={()=>picker.current?.click()}><span className="create-folder-icon" aria-hidden="true"/><span><strong>{folder?folder:'选择素材文件夹'}</strong><small>{folder?`${selected.length} 个文件 · ${Object.entries(counts).map(([kind,count])=>`${kindNames[kind]||kind} ${count}`).join(' · ')}`:'浏览本地文件夹，自动识别素材类型'}</small></span><span className="create-folder-link">{folder?'更换':'浏览'} ↗</span></button>
   {folder&&<>{files.length>selected.length&&<small>已忽略隐藏文件和依赖目录。</small>}<details className="create-files-list"><summary>查看文件（{selected.length}）</summary><pre>{selected.map(file=>file.webkitRelativePath).join('\n')}</pre></details></>}
  </section>
  <details className="create-section create-agent" id="create-agent"><summary><span>执行器与模型</span><small>{chosenAgent?.id||'尚无可用 Agent'} · {defaultModelLabel||'CLI 默认模型'}</small></summary><fieldset disabled={busy} aria-label="执行器（可选覆盖）">
   <label>Agent<select name="agent" value={chosenAgent?.id||''} onChange={e=>setAgent(e.target.value)}>{agents.map((item:any)=><option disabled={!item.ok} key={item.id} value={item.id}>{item.id}</option>)}</select></label>
   <label>模型（可选）<input name="model" placeholder="留空使用 CLI 默认模型"/></label>
   {chosenAgent&&<p className="muted">当前 CLI 默认模型：{defaultModelLabel||'未读取到具体模型名（由 CLI 决定）'}{defaultModelLabel?'；模型留空时使用该默认模型':''}</p>}
  </fieldset></details>
  </div>
  <div className="create-inspector">
   <section className="create-preview" aria-label="画面比例预览"><div className="create-preview-fog" aria-hidden="true"/><div className="create-preview-frame" data-aspect={aspect}><div className="preview-orbit" aria-hidden="true"/><div className="preview-orbit orbit-two" aria-hidden="true"/><div className="preview-frame-title"><small>{mode==='voice'?'口播驱动':'纯画面'}</small><strong>{title.trim()||'你的新作品'}</strong></div><span className="preview-corner" aria-hidden="true"/></div><div className="create-preview-caption"><span>画幅预览</span><strong>{aspect}</strong></div></section>
   <section className="create-summary"><div className="create-summary-head"><h3>创作准备</h3><span>{readiness.filter(item=>item.done).length} / {readiness.length}</span></div><div className="create-check-progress" aria-hidden="true">{readiness.map(item=><i key={item.id} data-done={item.done}/>)}</div><div className="create-checklist">{readiness.map(item=><button type="button" key={item.id} className="create-check" onClick={()=>{const target=document.getElementById(item.id);if(target instanceof HTMLDetailsElement)target.open=true;target?.scrollIntoView({block:'start',behavior:window.matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'})}}><span className={item.done?'check-done':'check-pending'}>{item.done?'✓':'·'}</span><span>{item.label}</span><span aria-hidden="true">›</span></button>)}</div>
   {uploadProgress&&uploadProgress.total>0&&<div className="upload-progress"><div className="progress-bar"><div className="progress-bar-fill" style={{width:`${Math.round(uploadProgress.done/uploadProgress.total*100)}%`}}/></div><span className="muted">已导入 {uploadProgress.done} / {uploadProgress.total} 个文件</span></div>}
   {progress&&<p role="status" className="status-line">{progress}</p>}
   <button className="primary-create studio-start" disabled={busy||!ready}>{busy?<><span className="studio-spinner"/>正在导入…</>:<>{remakeMode?'开始复刻创作':'开始创作分析'}<span aria-hidden="true">→</span></>}</button>
   <p className="create-summary-note">{busy?'导入完成后将进入项目工作台。':nextStep?`请先完成${nextStep.label}。`:'准备就绪，生成方案后等待你审核。'}</p></section>
  </div>
 </form></div>;
}
