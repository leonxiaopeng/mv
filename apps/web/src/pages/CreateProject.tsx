import React,{useEffect,useRef,useState} from 'react';
import {api,uploadFolder,uploadReferenceImages,folderFiles} from '../api/client';
import {assetKind} from '../../../../packages/shared/src/assets';
const kindNames={audio:'音频',video:'视频',image:'图片',subtitle:'字幕',code:'代码',document:'文稿 / 文档',other:'其他文件'};
const DEFAULT_TITLE='',DEFAULT_BRIEF='';
const defaults={mode:'voice',aspect:'16:9'};

// Creating a project now starts at a preset, not at a free-form Skill list.
// The preset decides which Skill is used; capability checks run before the
// creative-analysis stage may begin.
export function CreateProject({capabilities,onCreate,onError,projects=[]}:{capabilities:any,onCreate:(id:string)=>void,onError:(e:any)=>void,projects?:any[]}){
 const [busy,setBusy]=useState(false),[files,setFiles]=useState<File[]>([]),[progress,setProgress]=useState('');
 const [uploadProgress,setUploadProgress]=useState<{done:number;total:number}|null>(null);
 const [preset,setPreset]=useState(''),[title,setTitle]=useState(DEFAULT_TITLE),[brief,setBrief]=useState(DEFAULT_BRIEF);
 const [mode,setMode]=useState(defaults.mode),[aspect,setAspect]=useState(defaults.aspect);
 const [agent,setAgent]=useState('');
 const [reuse,setReuse]=useState<'new'|'reuse'>('new');
 const [templateLibrary,setTemplateLibrary]=useState<{cards:any[],themes:any[],labels:any}>({cards:[],themes:[],labels:{}});
 const [templateError,setTemplateError]=useState('');
 const [selectedCard,setSelectedCard]=useState<any>(null);
 const [selectedTheme,setSelectedTheme]=useState<any>(null);
 const [templateQuery,setTemplateQuery]=useState('');
 const [templateLimit,setTemplateLimit]=useState(12);
 const [referenceFiles,setReferenceFiles]=useState<File[]>([]);
 const [referencePreviews,setReferencePreviews]=useState<string[]>([]);
 const picker=useRef<HTMLInputElement>(null);
 const refPicker=useRef<HTMLInputElement>(null);
 useEffect(()=>{const input=picker.current;if(!input)return;input.webkitdirectory=true;input.multiple=true;input.setAttribute('directory','')},[]);
 const agents=(capabilities.adapters||[]).filter((c:any)=>c.kind==='agent');
 const availableAgents=agents.filter((item:any)=>item.ok);
 const chosenAgent=availableAgents.find((item:any)=>item.id===agent)||availableAgents[0];
 const agentDetail=chosenAgent?.detail&&typeof chosenAgent.detail==='object'?chosenAgent.detail:null;
 const defaultModel=typeof agentDetail?.defaultModel==='string'?agentDetail.defaultModel:'';
 const defaultModelAlias=typeof agentDetail?.defaultModelAlias==='string'?agentDetail.defaultModelAlias:'';
 const defaultModelLabel=defaultModel?(defaultModelAlias&&defaultModelAlias!==defaultModel?`${defaultModel}（${defaultModelAlias}）`:defaultModel):'';
 const adapters=capabilities.adapters||[];
 const presets=capabilities.presets||[];
 const current=presets.find((item:any)=>item.id===preset)||presets[0];
 const activePreset=current?.id||'';
 const skillId=current?.skillId||'';
 useEffect(()=>{
  let live=true;
  setSelectedCard(null);setSelectedTheme(null);setTemplateQuery('');setTemplateLimit(12);setTemplateLibrary({cards:[],themes:[],labels:{}});setTemplateError('');
  if(!skillId)return;
  api('/api/templates/'+encodeURIComponent(skillId)).then(value=>{if(live)setTemplateLibrary({cards:value.cards||[],themes:value.themes||[],labels:value.labels||{}})}).catch(e=>{if(live)setTemplateError(e.message)});
  return()=>{live=false};
 },[skillId]);
 useEffect(()=>{const urls=referenceFiles.map(file=>URL.createObjectURL(file));setReferencePreviews(urls);return()=>{for(const url of urls)URL.revokeObjectURL(url)}},[referenceFiles]);
 const cards=templateLibrary.cards||[],themes=templateLibrary.themes||[],labels=templateLibrary.labels||{};
 const filteredCards=cards.filter((card:any)=>(card.name+' '+card.id+' '+card.category+' '+(card.description||'')).toLowerCase().includes(templateQuery.toLowerCase()));
 const visibleCards=filteredCards.slice(0,templateLimit);
 const motionBase=skillId?`/api/motions/${encodeURIComponent(skillId)}/`:'';
 const chooseReferences=(event:React.ChangeEvent<HTMLInputElement>)=>{const picked=Array.from(event.target.files||[]).filter(file=>/\.(png|jpe?g|webp|gif|svg)$/i.test(file.name));event.target.value='';if(!picked.length){onError(Error('请选择图片文件作为风格参考（PNG/JPG/WebP/GIF/SVG）'));return}setReferenceFiles(files=>[...files,...picked].slice(0,12))};
 const selected=folderFiles(files),folder=selected[0]?.webkitRelativePath.split('/')[0]||'';
 const counts=selected.reduce((result,file)=>{const kind=assetKind(file.name);result[kind]=(result[kind]||0)+1;return result},{} as Record<string,number>);
 const sameName=(projects||[]).filter((project:any)=>project.title===title.trim());
 const choose=(event:React.ChangeEvent<HTMLInputElement>)=>{const picked=Array.from(event.target.files||[]);event.target.value='';if(!picked.length)return;
  if(!picked.some(file=>file.webkitRelativePath)){setFiles([]);onError(Error('浏览器按单个文件返回了素材，没有读取整个文件夹。请使用 Chrome、Edge 或 Safari 重新选择素材文件夹。'));return}
  if(!folderFiles(picked).length){setFiles(picked);onError(Error('该文件夹里没有可用素材（隐藏文件和依赖目录会被忽略）'));return}
  setFiles(picked)};
 const submit=async event=>{
  event.preventDefault();
  if(!selected.length){onError(Error('请选择包含素材的文件夹'));return}
  if(!current?.capabilities?.available){onError(Error('当前制作预设缺少必要能力，请查看下方检查结果或更换预设'));return}
  if(sameName.length&&reuse==='reuse'){onCreate(sameName[0].id);return}
  setBusy(true);
  try{
   const data=new FormData(event.currentTarget);
   const assets=await uploadFolder(files,(done,total,name)=>{setUploadProgress({done,total});setProgress(`正在导入 ${done} / ${total}${name?' · '+name:''}`)});
   setProgress('正在上传参考图片…');
   const references=await uploadReferenceImages(referenceFiles);
   const projectTitle=String(data.get('title')||'').trim();
   // A same-name project is never silently overwritten: the user either reuses
   // it or the name is versioned.
   let finalTitle=projectTitle;
   if(sameName.length&&reuse==='new')finalTitle=`${projectTitle} · v${sameName.length+1}`;
   const agentId=chosenAgent?.id||String(data.get('agent')||'');
   const model=String(data.get('model')||'').trim()||undefined;
   const artifactAdapter=String(data.get('artifact')||'talkcraft-artifacts');
   const config={preset:activePreset,plan:{agent:agentId,model},storyboard:{agent:agentId,artifact:artifactAdapter,model},production:{agent:agentId,artifact:artifactAdapter,model},model};
   const template=selectedCard||selectedTheme?{
    skill:skillId,
    card:selectedCard?{id:selectedCard.id,name:selectedCard.name,category:selectedCard.category,description:selectedCard.description,source:selectedCard.source}:null,
    theme:selectedTheme?{id:selectedTheme.id,name:selectedTheme.name,colors:selectedTheme.colors||{}}:null,
   }:null;
   const project=await api('/api/projects',{title:finalTitle,brief:String(data.get('brief')||brief),assets,sourceFolder:folder,config,preset:activePreset,mode,aspect,references,template});
   await api(`/api/projects/${project.id}/analyze`,{});
   onCreate(project.id);
  }catch(e){onError(e)}finally{setBusy(false);setProgress('');setUploadProgress(null)}
 };
 return <><h2>创建视频项目</h2><p className="muted">选择制作模板（Skill 预设）、Skill 提供的风格示例/参考图片和素材文件夹。提交后先生成创作方案，经你审核方案、分镜与首镜后再正式制作，成片审核通过后才高清导出。</p>
 <form className="panel" onSubmit={submit}>
  <fieldset disabled={busy}><legend>选择制作模板 / Skill 预设</legend>
   {presets.map((item:any)=><label key={item.id} className={'preset-option '+(activePreset===item.id?'active':'')}>
    <input type="radio" name="preset" value={item.id} checked={activePreset===item.id} onChange={()=>setPreset(item.id)}/>
    <span><strong>{item.title}</strong>{item.experimental&&<span className="badge experimental">实验</span>}<small>{item.description}</small>
    <small className="muted">Skill：{item.skillId}{item.motionSkillId?' + 动效 '+item.motionSkillId:''} · {item.nativeEditor==='preferred'?'优先原生编辑器':'通用预览'}</small>
    <small className={item.capabilities?.available?'ok':'fail'}>{item.capabilities?.available?'● 能力检查通过':'○ 能力检查未通过'}</small>
    {!item.capabilities?.available&&<details><summary>查看检查项</summary><ul>{(item.capabilities?.checks||[]).map((check:any)=><li key={check.id}>{check.ok?'✔':'✖'} {check.id} · {check.detail}</li>)}</ul></details>}
    </span></label>)}
   {!presets.length&&<p className="muted">能力注册表未返回制作预设。</p>}
  </fieldset>
  <div className="panel template-picker">
   <div className="asset-manager-head"><div><span className="eyebrow">SKILL GALLERY / STYLE</span><h3>{skillId||'Skill'} 官方风格资源</h3></div><small>可选 · 仅作为风格参考</small></div>
   <p className="muted">预览和风格数据直接读取自已安装 Skill 的 gallery / template 资源；平台只负责展示与记录你的选择，具体如何创作仍由 Skill 规则决定。</p>
   {templateError&&<p className="muted">{templateError}</p>}
   {themes.length>0&&<><h4>{labels.themeTitle||'风格主题'}</h4>{labels.themeHint&&<p className="muted">{labels.themeHint}</p>}<div className="theme-grid">{themes.map((theme:any)=><button type="button" key={theme.id} className={'theme-card '+(selectedTheme?.id===theme.id?'active':'')} onClick={()=>setSelectedTheme(selectedTheme?.id===theme.id?null:theme)}><span className="theme-swatches">{['page','surface','field','text','accent','border'].map(key=><span key={key} style={{background:theme.colors?.[key]||'#222'}}/>)}</span><strong>{theme.name}</strong><small>{theme.id}</small></button>)}</div></>}
   {cards.length>0&&<><h4>{labels.cardTitle||'官方示例'} <span className="muted">（{filteredCards.length}/{cards.length}）</span></h4>{labels.cardHint&&<p className="muted">{labels.cardHint}</p>}
    <input className="template-search" aria-label="搜索示例" value={templateQuery} onChange={e=>setTemplateQuery(e.target.value)} placeholder="搜索示例名称、分类或用途"/>
    <div className="template-grid">{visibleCards.map((card:any)=><button type="button" key={card.id} className={'template-card '+(selectedCard?.id===card.id?'active':'')} onClick={()=>setSelectedCard(selectedCard?.id===card.id?null:card)}>
     {card.thumb?<img className="template-thumb" loading="lazy" src={motionBase+encodeURIComponent(card.id)+'/thumb'} alt={card.name}/>:<div className="template-thumb-empty">暂无缩略图</div>}
     <span className="template-card-body"><strong title={card.name}>{card.name}</strong><small>{card.category} · {card.id}</small></span>
    </button>)}</div>
    {filteredCards.length>templateLimit&&<button type="button" className="secondary" onClick={()=>setTemplateLimit(limit=>limit+24)}>显示更多（还有 {filteredCards.length-templateLimit} 项）</button>}
    {selectedCard&&<div className="template-detail"><div className="motion-demo">{selectedCard.preview?(selectedCard.previewKind==='html'?<iframe sandbox="allow-scripts" title={selectedCard.name+' 示例预览'} src={motionBase+encodeURIComponent(selectedCard.id)+'/preview'}/>:<img src={motionBase+encodeURIComponent(selectedCard.id)+'/preview'} alt={selectedCard.name+' 示例预览'}/>):<p className="muted">这张卡暂无预览媒体。</p>}</div><div><h4>{selectedCard.name}</h4><p>{selectedCard.description||selectedCard.category}</p><p className="muted">分类：{selectedCard.category||'未分类'} · 来源：{selectedCard.source||'Skill 官方资源'}</p><button type="button" className="secondary" onClick={()=>setSelectedCard(null)}>取消选择此风格</button></div></div>}
   </>}
   {!templateError&&!cards.length&&!themes.length&&<p className="muted">当前 Skill 没有可用的官方模板预览。</p>}
  </div>
  <div className="panel reference-upload">
   <h3>参考图片（可选）</h3><p className="muted">上传希望参考配色、构图、字体或质感的图片，最多 12 张；只作为风格参考，不会直接当作成片素材插入。</p>
   <input ref={refPicker} type="file" accept="image/*" multiple hidden disabled={busy} onChange={chooseReferences}/>
   <button type="button" className="secondary" disabled={busy} onClick={()=>refPicker.current?.click()}>＋ 添加参考图片</button>
   {referenceFiles.length>0&&<div className="reference-grid">{referenceFiles.map((file,index)=><figure key={file.name+'-'+index} className="reference-item"><img src={referencePreviews[index]} alt={file.name}/><figcaption title={file.name}>{file.name}</figcaption><button type="button" className="link" disabled={busy} onClick={()=>setReferenceFiles(files=>files.filter((_,i)=>i!==index))}>移除</button></figure>)}</div>}
  </div>
  <label>项目名称<input name="title" required disabled={busy} value={title} onChange={e=>setTitle(e.target.value)}/></label>
  {sameName.length>0&&<div className="panel duplicate-warning"><strong>已有同名项目</strong><p className="muted">{sameName.map((project:any)=>`${project.title} · ${project.status}`).join('；')}</p>
   <label><input type="radio" checked={reuse==='new'} onChange={()=>setReuse('new')}/> 创建新版本（名称自动加 v{sameName.length+1}，不覆盖原工程）</label>
   <label><input type="radio" checked={reuse==='reuse'} onChange={()=>setReuse('reuse')}/> 复用原项目（回到原工程继续）</label>
   {reuse==='reuse'&&<p className="muted">复用会打开已有项目，不重新导入素材；请在项目页继续或返修。<button type="button" className="secondary" onClick={()=>sameName[0]&&onCreate(sameName[0].id)}>打开 {sameName[0]?.title}</button></p>}
  </div>}
  <label>创作要求<textarea name="brief" required disabled={busy} placeholder="描述这支视频要讲什么、面向谁，以及希望的风格"/></label>
  <div className="inline-fields"><label>模式<select name="mode" value={mode} onChange={e=>setMode(e.target.value)}><option value="voice">voice（口播驱动）</option><option value="silent">silent（纯画面）</option></select></label>
   <label>比例<select name="aspect" value={aspect} onChange={e=>setAspect(e.target.value)}><option value="16:9">16:9</option><option value="9:16">9:16</option><option value="1:1">1:1</option></select></label></div>
  <div className="panel folder-picker"><h3>素材文件夹</h3><p className="muted">直接选择整个文件夹，不需要逐个挑文件或指定用途。子目录会原样保留；系统用 FFprobe/FFmpeg/文本解析生成 asset-manifest.json，AI 的语义判断会在创作方案里单独标注。</p>
   <input ref={picker} type="file" hidden {...({webkitdirectory:'',directory:''} as any)} disabled={busy} onChange={choose}/>
   <button type="button" className="secondary" disabled={busy} onClick={()=>picker.current?.click()}>📁 选择素材文件夹…</button>
   {folder?<><p><strong>{folder}/</strong> · 已识别 {selected.length} 个文件，保留原目录层级。</p><p className="muted">{Object.entries(counts).map(([kind,count])=>`${kindNames[kind]||kind} ${count}`).join(' · ')}</p>{files.length>selected.length&&<small>已忽略隐藏文件和依赖目录。</small>}<details><summary>查看文件夹中的文件</summary><pre>{selected.map(file=>file.webkitRelativePath).join('\n')}</pre></details></>:<p className="muted">尚未选择文件夹。只选单个文件不会被当成素材。</p>}</div>
  <fieldset disabled={busy}><legend>执行器（可选覆盖）</legend>
   <label>Agent<select name="agent" value={chosenAgent?.id||''} onChange={e=>setAgent(e.target.value)}>{agents.map((item:any)=><option disabled={!item.ok} key={item.id} value={item.id}>{item.id}</option>)}</select></label>
   <label>产物适配器<select name="artifact">{adapters.filter((adapter:any)=>adapter.kind==='artifact').map((adapter:any)=><option disabled={!adapter.ok} key={adapter.id}>{adapter.id}</option>)}</select></label>
   <label>模型（可选）<input name="model" placeholder="留空使用 CLI 默认模型"/></label>
   {chosenAgent&&<p className="muted">当前 CLI 默认模型：{defaultModelLabel||'未读取到具体模型名（由 CLI 决定）'}{defaultModelLabel?'；模型留空时使用该默认模型':''}</p>}
  </fieldset>
  {uploadProgress&&uploadProgress.total>0&&<div className="upload-progress"><div className="progress-bar"><div className="progress-bar-fill" style={{width:`${Math.round(uploadProgress.done/uploadProgress.total*100)}%`}}/></div><span className="muted">已导入 {uploadProgress.done} / {uploadProgress.total} 个文件</span></div>}
  {progress&&<p role="status" className="status-line">{progress}</p>}<button className="primary-create" disabled={busy||!selected.length||!current?.capabilities?.available}>{busy?'正在导入文件夹…':'导入并开始创作分析'}</button>
 </form></>;
}
