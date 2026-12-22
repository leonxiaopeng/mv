import React,{useEffect,useRef,useState} from 'react';
import {api,uploadFolder,folderFiles,uploadReferenceVideo} from '../api/client';
import {assetKind,aspectFromSize} from '../../../../packages/shared/src/assets';
const kindNames={audio:'音频',video:'视频',image:'图片',subtitle:'字幕',code:'代码',document:'文稿 / 文档',other:'其他文件'};
const aspectLabel=(value:string)=>value==='9:16'?'竖屏':value==='1:1'?'方形':value==='16:9'?'横屏':'';
// Reference breakdown records created before videoInfo was captured only have
// the dimensions written into 总结.md; read them as a fallback.
function referenceAspectOf(record:any):'16:9'|'9:16'|'1:1'|null{
 const info=record?.videoInfo||{};
 const label=aspectFromSize(info.width,info.height);
 if(label)return label;
 if(typeof info.aspect==='string'&&['16:9','9:16','1:1'].includes(info.aspect))return info.aspect as '16:9'|'9:16'|'1:1';
 const summary=String(record?.outputs?.markdown?.['总结.md']||'');
 const match=/(\d{2,5})\s*[×xX*]\s*(\d{2,5})/.exec(summary);
 return match?aspectFromSize(Number(match[1]),Number(match[2])):null;
}
const DEFAULT_TITLE='',DEFAULT_BRIEF='';
const defaults={aspect:'16:9'};

// Presets are optional shortcuts. Skills, references, style and renderer are independent inputs.
const mediaUrl=(id:string,file:string)=>`/breakdown-media/${id}/${file.split('/').map(encodeURIComponent).join('/')}`;
export function CreateProject({capabilities,capabilitiesLoading=false,onCreate,onError,projects=[],referenceId,onReferenceConsumed}:{capabilities:any;capabilitiesLoading?:boolean;onCreate:(id:string)=>void;onError:(e:any)=>void;projects?:any[];referenceId?:string|null;onReferenceConsumed?:()=>void}){
 const [busy,setBusy]=useState(false),[files,setFiles]=useState<File[]>([]),[progress,setProgress]=useState('');
 const [submitError,setSubmitError]=useState('');
 const [uploadProgress,setUploadProgress]=useState<{done:number;total:number}|null>(null);
 const [preset,setPreset]=useState('custom'),[title,setTitle]=useState(DEFAULT_TITLE),[brief,setBrief]=useState(DEFAULT_BRIEF);
 const [aspect,setAspect]=useState(defaults.aspect);
 const [agent,setAgent]=useState('');
 const [effort,setEffort]=useState('');
 const [creationMode,setCreationMode]=useState('');
 const [renderTarget,setRenderTarget]=useState(''),[skillIds,setSkillIds]=useState<string[]>([]);
 const [cases,setCases]=useState<any[]>([]),[caseIds,setCaseIds]=useState<string[]>([]),[preferences,setPreferences]=useState<string[]>([]),[extraPreference,setExtraPreference]=useState('');
 const [reuse,setReuse]=useState<'new'|'reuse'>('new');
 // 整片风格库（如 Lemo-Opuscar）：独立于制作 Skill，从 /api/style-libraries 读取本机已安装的库。
 const [styleLibrary,setStyleLibrary]=useState<{libraries:any[],styles:any[]}>({libraries:[],styles:[]});
 const [styleError,setStyleError]=useState('');
 const [selectedStyle,setSelectedStyle]=useState<any>(null);
 const [styleQuery,setStyleQuery]=useState('');
 const [styleCategory,setStyleCategory]=useState('');
 const [styleLimit,setStyleLimit]=useState(18);
 const [breakdowns,setBreakdowns]=useState<any[]>([]);
 const [referencesLoading,setReferencesLoading]=useState(true),[referenceError,setReferenceError]=useState('');
 const [referenceChoice,setReferenceChoice]=useState(referenceId||'');
 // 素材创作：参考视频可直接上传（不需要先拆片）；可与已有拆片二选一。
 const [referenceVideoFile,setReferenceVideoFile]=useState<File|null>(null);
 const [referenceSubtitleFile,setReferenceSubtitleFile]=useState<File|null>(null);
 const [referenceVideoRecord,setReferenceVideoRecord]=useState<any>(null);
 const picker=useRef<HTMLInputElement>(null);
 const loadReferences=async()=>{
  setReferencesLoading(true);setReferenceError('');
  try{
   const list=await api('/api/breakdowns');
   const ready=(list||[]).filter((item:any)=>item.stage==='ready'&&Array.isArray(item.outputs?.scenes)&&item.outputs.scenes.length);
   setBreakdowns(ready);
   setReferenceChoice(current=>ready.some((item:any)=>item.id===current)?current:'');
   if(referenceId)onReferenceConsumed?.();
  }catch(error:any){setReferenceError(error.message||'无法读取拆片记录')}
  finally{setReferencesLoading(false)}
 };
 useEffect(()=>{void loadReferences();api('/api/library/cases').then(data=>setCases(Array.isArray(data.cases)?data.cases:[])).catch(()=>{})},[]);

 useEffect(()=>{const input=picker.current;if(!input)return;input.webkitdirectory=true;input.multiple=true;input.setAttribute('directory','')},[]);
 const agents=(capabilities.adapters||[]).filter((c:any)=>c.kind==='agent');
 const availableAgents=agents.filter((item:any)=>item.ok);
 const chosenAgent=availableAgents.find((item:any)=>item.id===agent)||availableAgents[0];
 const agentDetail=chosenAgent?.detail&&typeof chosenAgent.detail==='object'?chosenAgent.detail:null;
 const defaultModel=typeof agentDetail?.defaultModel==='string'?agentDetail.defaultModel:'';
 const defaultModelAlias=typeof agentDetail?.defaultModelAlias==='string'?agentDetail.defaultModelAlias:'';
 const defaultModelLabel=defaultModel?(defaultModelAlias&&defaultModelAlias!==defaultModel?`${defaultModel}（${defaultModelAlias}）`:defaultModel):'';
 const presets=capabilities.presets||[];
 const current=presets.find((item:any)=>item.id===preset)||null;
 const activePreset=current?.id||'custom';
 const allSkills=(capabilities.adapters||[]).filter((item:any)=>item.kind==='skill');
 const primarySkillId=skillIds[0]||'';
 const primaryPreset=current?.skillId===primarySkillId?current:presets.find((item:any)=>item.skillId===primarySkillId&&!item.experimental);
 const choosePreset=(id:string)=>{setPreset(id);const item=presets.find((entry:any)=>entry.id===id);setSkillIds([...new Set([item?.skillId,item?.motionSkillId].filter(Boolean))] as string[]);setRenderTarget(item?.renderTarget||'');setCreationMode('')};
 const toggleSkill=(id:string,on:boolean)=>{setPreset('custom');setSkillIds(ids=>on?[...new Set([...ids,id])]:ids.filter(value=>value!==id));};
 const selectPrimary=(id:string)=>{setPreset('custom');setSkillIds(ids=>[id,...ids.filter(value=>value!==id)]);};
 const remakeMode=Boolean(current?.referenceMode);
 const referenceModeChoice=referenceVideoFile?'upload':referenceChoice?'breakdown':'none';
 // Creative modes declared by the selected Skill (e.g. Shotcraft: template /
 // free / guided). Unsupported modes stay visible but disabled with the reason.
 const creationModes:any[]=Array.isArray(primaryPreset?.creationModes)?primaryPreset.creationModes:[];
 useEffect(()=>{if(creationModes.every((mode:any)=>mode.id!==creationMode))setCreationMode('')},[activePreset,creationModes.map((mode:any)=>mode.id).join(',')]);
 // Style-library entries are optional independent references, not a preset gate.
 const allowsStyleLibrary=true;
 const selectedReference=breakdowns.find((item:any)=>item.id===referenceChoice)||null;
 const referenceAspect=referenceAspectOf(selectedReference);
 const referenceImages=(selectedReference?.outputs?.images||[]).filter((image:any)=>image.group==='frames'||image.group==='overview');
 // 拆片复刻：参考原片是竖屏时，默认画幅跟着它走，避免横屏复刻竖屏的错配。
 useEffect(()=>{if(referenceAspect)setAspect(referenceAspect)},[referenceId,referenceAspect]);
 useEffect(()=>{let live=true;api('/api/style-libraries').then(value=>{if(live)setStyleLibrary({libraries:value.libraries||[],styles:value.styles||[]})}).catch(e=>{if(live)setStyleError(e.message)});return()=>{live=false}},[]);
 const styleCategories=[...new Set((styleLibrary.styles||[]).map((item:any)=>item.category))];
 const styleMatched=(styleLibrary.styles||[]).filter((item:any)=>(!styleCategory||item.category===styleCategory)&&[item.name,item.nameCn,item.id,item.category,item.categoryEn,item.line,item.lineCn,(item.uses||[]).join(' ')].join(' ').toLowerCase().includes(styleQuery.trim().toLowerCase()));
 const visibleStyles=styleMatched.slice(0,styleLimit);
 const selectedStyleLibraryInfo=styleLibrary.libraries.find((library:any)=>library.id===selectedStyle?.library)||null;
 const selected=folderFiles(files),folder=selected[0]?.webkitRelativePath.split('/')[0]||'';
 const counts=selected.reduce((result,file)=>{const kind=assetKind(file.name);result[kind]=(result[kind]||0)+1;return result},{} as Record<string,number>);
 const defaultRemakeTitle=selectedReference&&!referenceVideoFile?`${selectedReference.title} · 素材创作`:'';
 const projectTitle=title.trim()||defaultRemakeTitle;
 const effectiveBrief=brief.trim()||((remakeMode||referenceVideoFile||selectedReference)?`以我的素材和口播为创作依据${referenceVideoFile?'，参考视频只借鉴做法与节奏':selectedReference?`，参考拆片「${selectedReference.title}」只借鉴结构与节奏`:''}，生成可审核的创作方案与可预览作品。` :'');
 const sameName=(projects||[]).filter((project:any)=>project.title===projectTitle);
 const readiness=[
  {label:'创作要求',done:Boolean(projectTitle&&effectiveBrief),id:'create-brief',reason:!projectTitle?'请输入项目名称。':'请输入创作要求。'},
  {label:'创作能力（可选）',done:skillIds.every(id=>allSkills.some((item:any)=>item.id===id&&item.ok)),id:'create-preset',reason:'所选 Skill 不可用，请移除或检查安装。'},
  {label:'素材（可选）',done:true,id:'create-assets',reason:''},
  {label:'执行器',done:Boolean(chosenAgent),id:'create-agent',reason:capabilitiesLoading?'正在检查执行器…':'当前暂无可用执行器，请查看执行环境。'},
 ];
 const ready=readiness.every(item=>item.done);
 const nextStep=readiness.find(item=>!item.done);
 const showError=(error:any)=>{const message=typeof error==='string'?error:String(error?.message||error);setSubmitError(message);onError(error)};
 const choose=(event:React.ChangeEvent<HTMLInputElement>)=>{const picked=Array.from(event.target.files||[]);event.target.value='';if(!picked.length)return;setSubmitError('');onError('');
  if(!picked.some(file=>file.webkitRelativePath)){setFiles([]);showError(Error('浏览器按单个文件返回了素材，没有读取整个文件夹。请使用 Chrome、Edge 或 Safari 重新选择素材文件夹。'));return}
  if(!folderFiles(picked).length){setFiles(picked);showError(Error('该文件夹里没有可用素材（隐藏文件和依赖目录会被忽略）'));return}
  setFiles(picked)};
 const submit=async event=>{
  event.preventDefault();
  if(busy)return;
  onError('');setSubmitError('');
  if(nextStep){showError(Error(nextStep.reason));return}
  if(sameName.length&&reuse==='reuse'){onCreate(sameName[0].id);return}
  setBusy(true);
  try{
   const data=new FormData(event.currentTarget);
   const assets=await uploadFolder(files,(done,total,name)=>{setUploadProgress({done,total});setProgress(`正在导入 ${done} / ${total}${name?' · '+name:''}`)});
   // A same-name project is never silently overwritten: the user either reuses
   // it or the name is versioned.
   let finalTitle=projectTitle;
   if(sameName.length&&reuse==='new')finalTitle=`${projectTitle} · v${sameName.length+1}`;
   const agentId=chosenAgent?.id||String(data.get('agent')||'');
   const model=String(data.get('model')||'').trim()||undefined;
   const effortValue=String(data.get('effort')||'').trim()||undefined;
   const artifactAdapter='talkcraft-artifacts';
   const config={preset:activePreset,creation:{agent:agentId,model:model||null,effort:effortValue||null,artifact:artifactAdapter,skillIds,renderTarget:renderTarget||null}};
   const styleTemplate=allowsStyleLibrary?selectedStyle:null;
   let template:any=styleTemplate?{styleLibrary:styleTemplate.library,style:{id:styleTemplate.id,name:styleTemplate.name,nameCn:styleTemplate.nameCn,category:styleTemplate.category,film:styleTemplate.film,filmCn:styleTemplate.filmCn,line:styleTemplate.line,lineCn:styleTemplate.lineCn,uses:styleTemplate.uses}}:null;
   let referenceVideoRecord=null;
   if(referenceVideoFile){setBusy(true);setProgress('正在上传参考视频…');referenceVideoRecord=await uploadReferenceVideo(referenceVideoFile,referenceSubtitleFile,null);setReferenceVideoRecord(referenceVideoRecord)}
   if(renderTarget)template={...template,renderTarget};
   const uploadedRef=referenceVideoRecord;
   const project=await api('/api/projects',{title:finalTitle,brief:effectiveBrief,assets,sourceFolder:assets[0]?.relativePath.split('/')[0]||folder||undefined,config,preset:activePreset,aspect,creationMode:creationMode||undefined,template,...(uploadedRef?{referenceVideoId:uploadedRef.id}:{}),referenceBreakdownId:!referenceVideoFile?selectedReference?.id:undefined,creativeReferences:{caseIds,preferences:[...new Set([...preferences,...extraPreference.split(/\n/).map(value=>value.trim()).filter(Boolean)])]}});
   await api(`/api/projects/${project.id}/start`,{});
   onCreate(project.id);
  }catch(e){showError(e)}finally{setBusy(false);setProgress('');setUploadProgress(null)}
 };
 return <div className="create-workspace">
  <div className="create-heading"><div><h2>创建视频项目</h2><p>从一个想法开始。定义内容、挑选制作方式，再交给 AI 一起创作。</p></div><span className="create-draft"><i/>创作准备</span></div>
 <form className="create-layout" onSubmit={submit}>
  <div className="create-settings">
  <section className="create-section" id="create-brief"><div className="create-section-head"><h3>创作内容</h3><span>基本信息</span></div>
   <label className="create-field">项目名称<input name="title" required={!defaultRemakeTitle} disabled={busy} value={title} placeholder={defaultRemakeTitle||'给你的作品起一个名字'} onChange={e=>setTitle(e.target.value)}/></label>
   {sameName.length>0&&<div className="panel duplicate-warning"><strong>已有同名项目</strong><p className="muted">{sameName.map((project:any)=>`${project.title} · ${project.status}`).join('；')}</p>
    <label><input type="radio" checked={reuse==='new'} onChange={()=>setReuse('new')}/> 创建新版本（名称自动加 v{sameName.length+1}，不覆盖原工程）</label>
    <label><input type="radio" checked={reuse==='reuse'} onChange={()=>setReuse('reuse')}/> 复用原项目（回到原工程继续）</label>
    {reuse==='reuse'&&<p className="muted">复用会打开已有项目，不重新导入素材。<button type="button" className="secondary" onClick={()=>sameName[0]&&onCreate(sameName[0].id)}>打开 {sameName[0]?.title}</button></p>}
   </div>}
   <label className="create-field">创作要求<textarea name="brief" value={brief} onChange={e=>setBrief(e.target.value)} required={!effectiveBrief} disabled={busy} placeholder={remakeMode?'说说你想做什么、讲给谁、重点素材与节奏偏好（可选）':'这支视频要讲什么？想传达怎样的感觉？'}/></label>
   <div className="create-format-row">
    <fieldset className="create-segment-field" disabled={busy}><legend>画面比例</legend><div className="studio-segmented aspect-segments">{['16:9','9:16','1:1'].map(value=><label key={value} className={aspect===value?'active':''}><input type="radio" name="aspect" value={value} checked={aspect===value} onChange={()=>setAspect(value)}/><i className={'aspect-icon aspect-'+value.replace(':','-')} aria-hidden="true"/>{value}</label>)}</div></fieldset>
    {referenceAspect&&!referenceVideoFile&&<p className="muted">已按参考拆片自动选择 {referenceAspect}（{aspectLabel(referenceAspect)}），可手动改；成片画面比例以这里的选择为准。</p>}
   </div>
  </section>
  <section className="create-section" id="create-preset"><div className="create-section-head"><h3>创作能力</h3><span>可选快捷配置</span></div>
   <fieldset className="create-presets" disabled={busy} aria-label="选择快捷配置">
   <label className={'preset-option '+(activePreset==='custom'?'active':'')}><input type="radio" name="preset" checked={activePreset==='custom'} onChange={()=>choosePreset('custom')}/><span className="preset-content"><strong>自由创作</strong><small>由需求和素材决定创作方法，可不选择任何 Skill。</small></span></label>
   {presets.map((item:any)=><label key={item.id} className={'preset-option '+(activePreset===item.id?'active':'')}>
    <input type="radio" name="preset" value={item.id} checked={activePreset===item.id} onChange={()=>choosePreset(item.id)}/>
    <span className="preset-content"><span className="preset-visual" data-kind={item.requiresReference?'reference':item.nativeEditor==='preferred'?'editor':'video'} aria-hidden="true"><i/><i/><i/></span><strong>{item.title}</strong>{item.experimental&&<span className="badge experimental">实验</span>}<small>{item.description}</small>
    <small className="muted">{item.builtin?'无 Skill 创作快捷方式 · 直接使用所选 Agent':`Skill：${item.skillId}${item.motionSkillId?' + 动效 '+item.motionSkillId:''}`} · {item.nativeEditor==='preferred'?'优先原生编辑器':'通用预览'}</small>
    <small className={item.capabilities?.available?'ok':'fail'}>{item.capabilities?.available?'● 能力检查通过':'○ 能力检查有缺项（可调整）'}</small>
    {!item.capabilities?.available&&<details><summary>查看检查项</summary><ul>{(item.capabilities?.checks||[]).map((check:any)=><li key={check.id}>{check.ok?'✔':'✖'} {check.id} · {check.detail}</li>)}</ul></details>}
    </span></label>)}
   {!presets.length&&<p className="studio-loading" role="status">{capabilitiesLoading?<><span className="studio-spinner"/>正在检查制作模板…</>:'能力注册表未返回制作预设。'}</p>}
  </fieldset>
  <fieldset disabled={busy} className="create-segment-field"><legend>选择 Skill（第一项为主方法，其余为可选参考/工具）</legend>{allSkills.length?allSkills.map((item:any)=><div key={item.id} className="create-field"><label><input type="checkbox" checked={skillIds.includes(item.id)} disabled={!item.ok&&!skillIds.includes(item.id)} onChange={e=>toggleSkill(item.id,e.target.checked)}/> {item.title||item.id}{!item.ok?"（当前不可用）":""}</label>{skillIds.includes(item.id)&&<small>{primarySkillId===item.id?"主方法":<button type="button" className="link" onClick={()=>selectPrimary(item.id)}>设为主方法</button>}</small>}</div>):<p className="muted">没有已检测到的 Skill，仍可自由创作。</p>}</fieldset>
  {creationModes.length>0&&<fieldset className="create-segment-field" disabled={busy} aria-label="选择创作模式"><legend>创作模式（{primarySkillId} 声明）</legend><div className="studio-segmented creation-modes">{creationModes.map((mode:any)=><label key={mode.id} className={creationMode===mode.id?'active':''} title={mode.note||mode.label}><input type="radio" name="creationMode" value={mode.id} checked={creationMode===mode.id} onChange={()=>setCreationMode(mode.id)}/>{mode.label}{!mode.supported?'（由 Skill 自行处理节点）':''}</label>)}</div>{creationModes.some((mode:any)=>mode.id===creationMode&&mode.note)&&<p className="muted">{creationModes.find((mode:any)=>mode.id===creationMode)?.note}</p>}</fieldset>}
  </section>
  <label className="create-field">渲染方式（可选）<select value={renderTarget} disabled={busy} onChange={e=>{setRenderTarget(e.target.value);setPreset("custom")}}><option value="">自动选择 / 按所选 Skill 原生方式</option><option value="native">Remotion 原生工程</option><option value="nmt">确定性 HTML / NMT</option><option value="comp">单文件 HTML 合成（comp）</option><option value="timeline">时间线工程</option></select><small>预览和最终导出按实际作品引擎处理。</small></label>
  {<details className="panel reference-upload" id="create-reference">
   <summary className="asset-manager-head"><div><span className="eyebrow">MATERIAL CREATION · 素材创作</span><h3>参考（完全可选）</h3></div><small>不需要参考也能直接创作 · 展开可上传参考视频或选已有拆片</small></summary>
   <p className="muted">你的素材和口播放在下方「我的素材」里即可直接创作，不需要先拆片，也不需要任何参考视频。只有想借鉴某个视频的节奏、构图或做法时，才需要在这里选一个参考（参考内容不会进入成片）。</p>
   <div className="reference-choice-options">
    <label><input type="radio" name="referenceChoiceMode" checked={referenceModeChoice==='none'} onChange={()=>{setReferenceChoice('');setReferenceVideoFile(null)}}/> 不使用参考（直接用我的素材和口播创作）</label>
    <label><input type="radio" name="referenceChoiceMode" checked={referenceModeChoice==='upload'} onChange={()=>{setReferenceChoice('');document.getElementById('reference-video-input')?.click()}}/> 上传参考视频<input id="reference-video-input" type="file" hidden accept="video/*,.mp4,.mov,.webm,.mkv,.m4v" onChange={e=>{const file=e.target.files?.[0]||null;setReferenceVideoFile(file);setReferenceChoice('');setReferenceVideoRecord(null)}}/></label>
    <label><input type="radio" name="referenceChoiceMode" checked={referenceModeChoice==='breakdown'} onChange={()=>{setReferenceVideoFile(null);const first=breakdowns[0];setReferenceChoice(first?.id||'')}} disabled={!breakdowns.length}/> 选择已有拆片</label>
   </div>
   {referenceModeChoice==='upload'&&<div className="reference-upload-fields">
    <p className="muted">参考视频：<strong>{referenceVideoFile?.name||'未选择'}</strong>{referenceVideoRecord?`（已上传）`:''}</p>
    <label className="field-label">外挂字幕 SRT（可选，不选则尝试本地 Whisper；不可用时参考逐字稿为空）<input type="file" accept=".srt" onChange={e=>setReferenceSubtitleFile(e.target.files?.[0]||null)}/></label>
    {referenceVideoFile&&referenceVideoRecord?.videoInfo?.width&&<p className="muted">参考视频 {referenceVideoRecord.videoInfo.width}×{referenceVideoRecord.videoInfo.height}，成片画幅仍以上方选择为准。</p>}
   </div>}
   {referenceModeChoice==='breakdown'&&<>
   {referencesLoading?<p className="muted" role="status">正在读取拆片记录…</p>:referenceError?<p className="error" role="alert">{referenceError} <button type="button" className="secondary" onClick={loadReferences}>重新读取</button></p>:breakdowns.length?<div className="preset-options">{breakdowns.map((item:any)=>{const scenes=item.outputs?.scenes||[];return <label key={item.id} className={'preset-option '+(referenceChoice===item.id?'active':'')}>
    <input type="radio" name="referenceBreakdown" value={item.id} checked={referenceChoice===item.id} onChange={()=>setReferenceChoice(item.id)}/>
    <span><strong>{item.title}</strong><small>{item.videoInfo?.width?`${item.videoInfo.width}×${item.videoInfo.height} · `:''}{scenes.length} 镜 · {scenes.reduce((total:number,scene:any)=>total+Math.max(0,Number(scene.end||0)-Number(scene.start||0)),0).toFixed(1)} 秒 · {item.outputs?.markdown?.['总结.md']?'含总结与统计':'仅镜头表'}</small>
    <small className="muted">{(scenes.slice(0,4).map((scene:any)=>scene.role).filter(Boolean) as string[]).join(' / ')||'镜头表'}</small></span></label>})}</div>:<p className="muted">暂无已完成拆片，可以上传参考视频或直接用自己的素材创作。</p>}
   {selectedReference&&!referenceVideoFile&&<><h4>参考截帧（只读研究，不会进入成片）</h4><div className="reference-grid">{referenceImages.slice(0,8).map((image:any)=><figure key={image.path} className="reference-item"><img loading="lazy" src={mediaUrl(selectedReference.id,image.path)} alt={image.path}/><figcaption title={image.path}>{image.path}</figcaption></figure>)}</div></>}
   </>}
  </details>}
  {allowsStyleLibrary&&<div className="panel template-picker style-library-picker">
   <div className="asset-manager-head"><div><span className="eyebrow">STYLE LIBRARY · 整片风格库</span><h3>选择整片视觉风格（可选）</h3></div><small>可选 · 与制作方式独立 · 不选则按当前素材、需求与所选 Skill 创作</small></div>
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
  <details className="create-section"><summary>已认可的创作案例与偏好（可选）</summary><p className="muted">仅将当前明确选择的案例与偏好交给创作执行器，历史项目的全部记录不会自动注入。</p>{cases.map(item=><div key={item.id}><label><input type="checkbox" checked={caseIds.includes(item.id)} disabled={!item.available&&!caseIds.includes(item.id)} onChange={e=>{if(e.target.checked)setCaseIds(ids=>[...ids,item.id]);else {setCaseIds(ids=>ids.filter(id=>id!==item.id));setPreferences(values=>values.filter(value=>!(item.preferences||[]).includes(value)))}}}/> {item.title}{!item.available?"（"+(item.warning||"来源已不可用")+"）":""}</label>{caseIds.includes(item.id)&&(item.preferences||[]).map((value:string)=><label key={value}><input type="checkbox" checked={preferences.includes(value)} onChange={e=>setPreferences(values=>e.target.checked?[...new Set([...values,value])]:values.filter(item=>item!==value))}/>{value}</label>)}</div>)}{!cases.length&&<p className="muted">尚无已认可案例，可在素材库中保存。</p>}<label className="create-field">本项目的明确偏好<textarea rows={2} value={extraPreference} onChange={e=>setExtraPreference(e.target.value)} placeholder="可按行填写；不自动应用到其他项目"/></label></details>
  <section className="create-section folder-picker" id="create-assets"><div className="create-section-head"><h3>{remakeMode?'我的素材':'素材文件夹'}</h3><span>{selected.length?`${selected.length} 个文件`:'导入素材'}</span></div><p className="muted">{remakeMode?'选择你的素材文件夹，可包含文稿、口播音频、字幕、图片、视频或项目资料。需要补充的音轨及其他素材由 Skill 在方案阶段确认。请勿放入参考原片。':'选择一个包含视频、图片、音频和文稿的文件夹，自动分析素材并保留子目录。'}</p>
   <input ref={picker} type="file" hidden {...({webkitdirectory:'',directory:''} as any)} disabled={busy} onChange={choose}/>
   <button type="button" className="create-folder-control" disabled={busy} onClick={()=>picker.current?.click()}><span className="create-folder-icon" aria-hidden="true"/><span><strong>{folder?folder:'选择素材文件夹'}</strong><small>{folder?`${selected.length} 个文件 · ${Object.entries(counts).map(([kind,count])=>`${kindNames[kind]||kind} ${count}`).join(' · ')}`:'浏览本地文件夹，自动识别素材类型'}</small></span><span className="create-folder-link">{folder?'更换':'浏览'} ↗</span></button>
   {folder&&<><button type="button" className="secondary" disabled={busy} onClick={()=>setFiles([])}>移除素材文件夹</button>{files.length>selected.length&&<small>已忽略隐藏文件和依赖目录。</small>}<details className="create-files-list"><summary>查看文件（{selected.length}）</summary><pre>{selected.map(file=>file.webkitRelativePath).join('\n')}</pre></details></>}
  </section>
  <details className="create-section create-agent" id="create-agent"><summary><span>执行器与模型</span><small>{chosenAgent?.id||'尚无可用 Agent'} · {defaultModelLabel||'CLI 默认模型'}</small></summary><fieldset disabled={busy} aria-label="执行器（可选覆盖）">
   <label>Agent<select name="agent" value={chosenAgent?.id||''} onChange={e=>setAgent(e.target.value)}>{agents.map((item:any)=><option disabled={!item.ok} key={item.id} value={item.id}>{item.id}</option>)}</select></label>
   <label>模型（可选）<input name="model" placeholder="留空使用 CLI 默认模型"/></label>
   <label>思考程度（可选）<select name="effort" value={effort} onChange={e=>setEffort(e.target.value)}><option value="">跟随 CLI 默认</option>{['low','medium','high','xhigh','max'].map(value=><option key={value} value={value}>{value}</option>)}</select></label>
   <p className="muted">思考越多通常越慢；low 更快，high 适合复杂创作。留空保持 CLI 默认档位。</p>
   {chosenAgent&&<p className="muted">当前 CLI 默认模型：{defaultModelLabel||'未读取到具体模型名（由 CLI 决定）'}{defaultModelLabel?'；模型留空时使用该默认模型':''}</p>}
  </fieldset></details>
  </div>
  <div className="create-inspector">
   <section className="create-preview" aria-label="画面比例预览"><div className="create-preview-fog" aria-hidden="true"/><div className="create-preview-frame" data-aspect={aspect}><div className="preview-orbit" aria-hidden="true"/><div className="preview-orbit orbit-two" aria-hidden="true"/><div className="preview-frame-title"><small>{current?.title||'制作预览'}</small><strong>{projectTitle||'你的新作品'}</strong></div><span className="preview-corner" aria-hidden="true"/></div><div className="create-preview-caption"><span>画幅预览</span><strong>{aspect}</strong></div></section>
   <section className="create-summary"><div className="create-summary-head"><h3>创作准备</h3><span>{readiness.filter(item=>item.done).length} / {readiness.length}</span></div><div className="create-check-progress" aria-hidden="true">{readiness.map(item=><i key={item.id} data-done={item.done}/>)}</div><div className="create-checklist">{readiness.map(item=><button type="button" key={item.id} className="create-check" onClick={()=>{const target=document.getElementById(item.id);if(target instanceof HTMLDetailsElement)target.open=true;target?.scrollIntoView({block:'start',behavior:window.matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'})}}><span className={item.done?'check-done':'check-pending'}>{item.done?'✓':'·'}</span><span>{item.label}</span><span aria-hidden="true">›</span></button>)}</div>
   {uploadProgress&&uploadProgress.total>0&&<div className="upload-progress"><div className="progress-bar"><div className="progress-bar-fill" style={{width:`${Math.round(uploadProgress.done/uploadProgress.total*100)}%`}}/></div><span className="muted">已导入 {uploadProgress.done} / {uploadProgress.total} 个文件</span></div>}
   {progress&&<p role="status" className="status-line">{progress}</p>}
   {submitError&&<p className="error" role="alert">{submitError}</p>}
   <button className="primary-create studio-start" disabled={busy||!ready}>{busy?<><span className="studio-spinner"/>正在导入…</>:<>开始创作<span aria-hidden="true">→</span></>}</button>
   <p className="create-summary-note">{busy?'导入完成后将进入项目工作台。':nextStep?nextStep.reason:'准备就绪，生成方案后等待你审核。'}</p></section>
  </div>
 </form></div>;
}
