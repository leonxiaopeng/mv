import React,{useEffect,useRef,useState} from 'react';
import {api,uploadFolder,folderFiles} from '../api/client';
import {assetKind} from '../../../../packages/shared/src/assets';
const kindNames={audio:'音频',video:'视频',image:'图片',subtitle:'字幕',text:'文稿 / 代码',other:'其他文件'};
export function CreateProject({capabilities,onCreate,onError}:{capabilities:any[],onCreate:(id:string)=>void,onError:(e:any)=>void}){
 const [busy,setBusy]=useState(false),[files,setFiles]=useState<File[]>([]),[progress,setProgress]=useState('');
 const picker=useRef<HTMLInputElement>(null);
 // 必须真正开启目录模式：只写 JSX 属性在部分浏览器/React 版本下会退化成“选择单个文件”。
 useEffect(()=>{const input=picker.current;if(!input)return;input.webkitdirectory=true;input.multiple=true;input.setAttribute('directory','')},[]);
 const agents=capabilities.filter(c=>c.kind==='agent'),skills=capabilities.filter(c=>c.kind==='skill');
 const selected=folderFiles(files),folder=selected[0]?.webkitRelativePath.split('/')[0]||'';
 const counts=selected.reduce((result,file)=>{const kind=assetKind(file.name);result[kind]=(result[kind]||0)+1;return result},{} as Record<string,number>);
 const choose=(event:React.ChangeEvent<HTMLInputElement>)=>{const picked=Array.from(event.target.files||[]);event.target.value='';if(!picked.length)return;
  if(!picked.some(file=>file.webkitRelativePath)){setFiles([]);onError(Error('浏览器按单个文件返回了素材，没有读取整个文件夹。请使用 Chrome、Edge 或 Safari 重新选择素材文件夹。'));return}
  if(!folderFiles(picked).length){setFiles(picked);onError(Error('该文件夹里没有可用素材（隐藏文件和依赖目录会被忽略）'));return}
  setFiles(picked)};
 return <><h2>创建视频项目</h2><p className="muted">选择整个素材文件夹。音频、字幕、录屏、图片和文稿可以混放在任意子目录里，由所选 Skill 自己结合音频内容和 Skill 规则分析素材关系，再生成分镜供你审核。</p><form className="panel" onSubmit={async event=>{event.preventDefault();if(!selected.length){onError(Error('请选择包含素材的文件夹'));return}setBusy(true);try{const data=new FormData(event.currentTarget),assets=await uploadFolder(files,(done,total,name)=>setProgress(`正在导入 ${done} / ${total}${name?' · '+name:''}`));const config=Object.fromEntries(['storyboard','production'].map(stage=>[stage,{agent:data.get(stage+'Agent'),skill:data.get(stage+'Skill'),artifact:data.get(stage+'Artifact'),model:data.get(stage+'Model')||undefined}]));const project=await api('/api/projects',{title:data.get('title'),brief:data.get('brief'),assets,sourceFolder:folder,config});await api(`/api/projects/${project.id}/analyze`,{});onCreate(project.id)}catch(e){onError(e)}finally{setBusy(false);setProgress('')}}}>
 <label>项目名称<input name="title" required disabled={busy}/></label><label>制作要求<textarea name="brief" required disabled={busy} placeholder="主题、时长、风格；素材关系由 Skill 分析"/></label>
 <div className="panel folder-picker"><h3>素材文件夹</h3><p className="muted">直接选择整个文件夹，不需要逐个挑文件或指定用途。子目录会原样保留，系统只做目录与媒体元信息清单，音频、字幕与文稿的语义由 Skill 分析。</p>
 <input ref={picker} type="file" hidden {...({webkitdirectory:'',directory:''} as any)} disabled={busy} onChange={choose}/>
 <button type="button" className="secondary" disabled={busy} onClick={()=>picker.current?.click()}>📁 选择素材文件夹…</button>
 {folder?<><p><strong>{folder}/</strong> · 已识别 {selected.length} 个文件，保留原目录层级。</p><p className="muted">{Object.entries(counts).map(([kind,count])=>`${kindNames[kind]||kind} ${count}`).join(' · ')}</p>{files.length>selected.length&&<small>已忽略隐藏文件和依赖目录。</small>}<details><summary>查看文件夹中的文件</summary><pre>{selected.map(file=>file.webkitRelativePath).join('\n')}</pre></details></>:<p className="muted">尚未选择文件夹。只选单个文件不会被当成素材。</p>}</div>
 {['storyboard','production'].map(stage=><fieldset key={stage} disabled={busy}><legend>{stage==='storyboard'?'分镜规划':'动画制作'}</legend><label>Agent<select name={stage+'Agent'}>{agents.map(a=><option disabled={!a.ok} key={a.id}>{a.id}</option>)}</select></label><label>Skill<select name={stage+'Skill'}>{skills.map(a=><option disabled={!a.ok} key={a.id}>{a.id}</option>)}</select></label><label>产物适配器<select name={stage+'Artifact'}>{capabilities.filter(c=>c.kind==='artifact').map(a=><option disabled={!a.ok} key={a.id}>{a.id}</option>)}</select></label><label>模型<input name={stage+'Model'} placeholder="执行器默认模型（如 claude: sonnet / codex: 具体模型名）"/></label></fieldset>)}
 {progress&&<p role="status">{progress}</p>}<button disabled={busy||!selected.length||!agents.some(a=>a.ok)||!skills.some(a=>a.ok)}>{busy?'正在导入文件夹…':'导入文件夹并开始分析'}</button></form></>;
}
