import React,{useEffect,useRef,useState} from 'react';
import {api,uploadFolder,folderFiles} from '../api/client';
import {assetKind} from '../../../../packages/shared/src/assets';
const kindNames={audio:'音频',video:'视频',image:'图片',subtitle:'字幕',code:'代码',document:'文稿 / 文档',other:'其他文件'};
const DEFAULT_TITLE='Go GMP 调度模型',DEFAULT_BRIEF='用真实素材讲清 Go GMP 调度模型，先分析口播与录屏，形成创作方案供我审核。';
const defaults={mode:'voice',aspect:'16:9'};

// Creating a project now starts at a preset, not at a free-form Skill list.
// The preset decides which Skill is used; capability checks run before the
// creative-analysis stage may begin.
export function CreateProject({capabilities,onCreate,onError,projects=[]}:{capabilities:any,onCreate:(id:string)=>void,onError:(e:any)=>void,projects?:any[]}){
 const [busy,setBusy]=useState(false),[files,setFiles]=useState<File[]>([]),[progress,setProgress]=useState('');
 const [preset,setPreset]=useState('talkcraft-complete'),[title,setTitle]=useState(DEFAULT_TITLE),[brief,setBrief]=useState(DEFAULT_BRIEF);
 const [mode,setMode]=useState(defaults.mode),[aspect,setAspect]=useState(defaults.aspect);
 const [reuse,setReuse]=useState<'new'|'reuse'>('new');
 const picker=useRef<HTMLInputElement>(null);
 useEffect(()=>{const input=picker.current;if(!input)return;input.webkitdirectory=true;input.multiple=true;input.setAttribute('directory','')},[]);
 const agents=(capabilities.adapters||[]).filter((c:any)=>c.kind==='agent');
 const adapters=capabilities.adapters||[];
 const presets=capabilities.presets||[];
 const current=presets.find((item:any)=>item.id===preset)||presets[0];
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
  setBusy(true);
  try{
   const data=new FormData(event.currentTarget);
   const assets=await uploadFolder(files,(done,total,name)=>setProgress(`正在导入 ${done} / ${total}${name?' · '+name:''}`));
   const projectTitle=String(data.get('title')||'').trim();
   // A same-name project is never silently overwritten: the user either reuses
   // it or the name is versioned.
   let finalTitle=projectTitle;
   if(sameName.length&&reuse==='new')finalTitle=`${projectTitle} · v${sameName.length+1}`;
   const config={preset,plan:{agent:data.get('agent')||current?.skillId&&agents[0]?.id},storyboard:{agent:data.get('agent')||agents[0]?.id,artifact:data.get('artifact')||'talkcraft-artifacts'},production:{agent:data.get('agent')||agents[0]?.id,artifact:data.get('artifact')||'talkcraft-artifacts'},model:data.get('model')||undefined};
   const project=await api('/api/projects',{title:finalTitle,brief:String(data.get('brief')||brief),assets,sourceFolder:folder,config,preset,mode,aspect});
   await api(`/api/projects/${project.id}/analyze`,{});
   onCreate(project.id);
  }catch(e){onError(e)}finally{setBusy(false);setProgress('')}
 };
 return <><h2>创建视频项目</h2><p className="muted">选择制作预设和素材文件夹。系统先做客观素材分析，再由对应 Skill 生成创作方案（含素材需求清单）交你审核；确认方案前不会开始正式制作。</p>
 <form className="panel" onSubmit={submit}>
  <fieldset disabled={busy}><legend>制作预设</legend>
   {presets.map((item:any)=><label key={item.id} className={'preset-option '+(preset===item.id?'active':'')}>
    <input type="radio" name="preset" value={item.id} checked={preset===item.id} onChange={()=>setPreset(item.id)}/>
    <span><strong>{item.title}</strong>{item.experimental&&<span className="badge experimental">实验</span>}<small>{item.description}</small>
    <small className="muted">Skill：{item.skillId}{item.motionSkillId?' + 动效 '+item.motionSkillId:''} · {item.nativeEditor==='preferred'?'优先原生编辑器':'通用预览'}</small>
    <small className={item.capabilities?.available?'ok':'fail'}>{item.capabilities?.available?'● 能力检查通过':'○ 能力检查未通过'}</small>
    {!item.capabilities?.available&&<details><summary>查看检查项</summary><ul>{(item.capabilities?.checks||[]).map((check:any)=><li key={check.id}>{check.ok?'✔':'✖'} {check.id} · {check.detail}</li>)}</ul></details>}
    </span></label>)}
   {!presets.length&&<p className="muted">能力注册表未返回制作预设。</p>}
  </fieldset>
  <label>项目名称<input name="title" required disabled={busy} value={title} onChange={e=>setTitle(e.target.value)}/></label>
  {sameName.length>0&&<div className="panel duplicate-warning"><strong>已有同名项目</strong><p className="muted">{sameName.map((project:any)=>`${project.title} · ${project.status}`).join('；')}</p>
   <label><input type="radio" checked={reuse==='new'} onChange={()=>setReuse('new')}/> 创建新版本（名称自动加 v{sameName.length+1}，不覆盖原工程）</label>
   <label><input type="radio" checked={reuse==='reuse'} onChange={()=>setReuse('reuse')}/> 复用原项目（回到原工程继续）</label>
   {reuse==='reuse'&&<p className="muted">复用会打开已有项目，不重新导入素材；请在项目页继续或返修。<button type="button" className="secondary" onClick={()=>sameName[0]&&onCreate(sameName[0].id)}>打开 {sameName[0]?.title}</button></p>}
  </div>}
  <label>创作要求<textarea name="brief" required disabled={busy} defaultValue={DEFAULT_BRIEF}/></label>
  <div className="inline-fields"><label>模式<select name="mode" value={mode} onChange={e=>setMode(e.target.value)}><option value="voice">voice（口播驱动）</option><option value="silent">silent（纯画面）</option></select></label>
   <label>比例<select name="aspect" value={aspect} onChange={e=>setAspect(e.target.value)}><option value="16:9">16:9</option><option value="9:16">9:16</option><option value="1:1">1:1</option></select></label></div>
  <div className="panel folder-picker"><h3>素材文件夹</h3><p className="muted">直接选择整个文件夹，不需要逐个挑文件或指定用途。子目录会原样保留；系统用 FFprobe/FFmpeg/文本解析生成 asset-manifest.json，AI 的语义判断会在创作方案里单独标注。</p>
   <input ref={picker} type="file" hidden {...({webkitdirectory:'',directory:''} as any)} disabled={busy} onChange={choose}/>
   <button type="button" className="secondary" disabled={busy} onClick={()=>picker.current?.click()}>📁 选择素材文件夹…</button>
   {folder?<><p><strong>{folder}/</strong> · 已识别 {selected.length} 个文件，保留原目录层级。</p><p className="muted">{Object.entries(counts).map(([kind,count])=>`${kindNames[kind]||kind} ${count}`).join(' · ')}</p>{files.length>selected.length&&<small>已忽略隐藏文件和依赖目录。</small>}<details><summary>查看文件夹中的文件</summary><pre>{selected.map(file=>file.webkitRelativePath).join('\n')}</pre></details></>:<p className="muted">尚未选择文件夹。只选单个文件不会被当成素材。</p>}</div>
  <fieldset disabled={busy}><legend>执行器（可选覆盖）</legend>
   <label>Agent<select name="agent">{agents.map((agent:any)=><option disabled={!agent.ok} key={agent.id}>{agent.id}</option>)}</select></label>
   <label>产物适配器<select name="artifact">{adapters.filter((adapter:any)=>adapter.kind==='artifact').map((adapter:any)=><option disabled={!adapter.ok} key={adapter.id}>{adapter.id}</option>)}</select></label>
   <label>模型<input name="model" placeholder="执行器默认模型（如 claude: sonnet / codex: 具体模型名）"/></label>
  </fieldset>
  {progress&&<p role="status">{progress}</p>}<button disabled={busy||!selected.length||!current?.capabilities?.available}>{busy?'正在导入文件夹…':'导入并开始创作分析'}</button>
 </form></>;
}
