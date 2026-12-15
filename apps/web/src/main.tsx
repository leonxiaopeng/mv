import React,{useEffect,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {api} from './api/client';
import {CreateProject} from './pages/CreateProject';
import {ProjectReview} from './pages/ProjectReview';
import {LibraryPage} from './pages/Library';
import './style.css';
const statusGroups:[string,string[]][]=[['待你审核',['PLAN_REVIEW','DELIVERY_REVIEW','WAITING_INPUT']],['制作中',['ANALYZING','PLANNING','PRODUCTION']],['已完成',['COMPLETED']],['需要处理',['FAILED','CREATED','REVISION_REQUIRED']]];
function ProjectNav({projects,selected,onSelect}:{projects:any[],selected:string|null,onSelect:(id:string)=>void}){
 const groups=statusGroups.map(([name,statuses])=>({name,items:projects.filter(project=>statuses.includes(project.status))}));
 return <nav className="project-nav">{groups.filter(group=>group.items.length).map(group=><section key={group.name}><h3>{group.name}<span>{group.items.length}</span></h3>{group.items.map(project=><button key={project.id} className={'project-nav-item '+(selected===project.id?'active':'')} onClick={()=>onSelect(project.id)}><strong><span className={`status-dot status-${String(project.status||'').toLowerCase()}`}/>{project.title}</strong><small>{project.status} · {(project.assets||[]).length} 个素材</small></button>)}</section>)}</nav>;
}
function App(){
 const [projects,setProjects]=useState<any[]>([]),[capabilities,setCapabilities]=useState<any>({adapters:[],presets:[],providers:[]}),[selected,setSelected]=useState<string|null>(null),[project,setProject]=useState<any>(null),[error,setError]=useState('');
 const [view,setView]=useState<'create'|'library'>('create');
 const fail=(e:any)=>setError(e.message);
 const list=()=>api('/api/projects').then(setProjects).catch(fail);
 useEffect(()=>{list();api('/api/capabilities').then(setCapabilities).catch(fail)},[]);
 useEffect(()=>{if(!selected){setProject(null);return}let active=true;const refresh=()=>api('/api/projects/'+selected).then(value=>{if(active)setProject(value)}).catch(fail);refresh();const events=new EventSource(`/api/projects/${selected}/events`);events.onmessage=()=>{refresh();list()};return ()=>{active=false;events.close()};},[selected]);
 const action=async(name:string,data:any={})=>{try{setError('');await api(`/api/projects/${selected}/${name}`,data);setProject(await api('/api/projects/'+selected));list();return true}catch(e){fail(e);return false}};
 const removeProject=async(id:string)=>{if(!window.confirm('确定删除这个项目及其任务与产物目录吗？此操作不可恢复。'))return false;try{setError('');await api(`/api/projects/${id}/delete`,{});if(selected===id)setSelected(null);list();return true}catch(e){fail(e);return false}};
 const openEditor=async(id:string)=>{const tab=window.open('about:blank','_blank');try{setError('');if(!tab)throw Error('浏览器阻止了新标签页，请允许此站点打开弹窗');const opened=await api('/api/projects/'+id+'/editor/open',{});tab.location.href=opened.url;return true}catch(e:any){tab?.close();fail(e);return false}};
 useEffect(()=>{const receive=(event:MessageEvent)=>{if(event.origin!=='http://127.0.0.1:5199'||event.data?.type!=='studio-save')return;const {projectId,token,project:edited}=event.data;api('/api/projects/'+projectId+'/editor/save',{token,project:edited}).then(()=>{(event.source as Window)?.postMessage({type:'studio-save-result',token,ok:true},event.origin);if(selected===projectId)api('/api/projects/'+projectId).then(setProject).catch(fail);list()}).catch((e:any)=>{(event.source as Window)?.postMessage({type:'studio-save-result',token,ok:false,error:e.message},event.origin);fail(e)})};window.addEventListener('message',receive);return()=>window.removeEventListener('message',receive)},[selected]);
 const adapters=capabilities.adapters||[];
 return <><header><h1><span className="brand-mark">◈</span> AI Video Studio <small>本地视频工作台</small></h1><span className="header-flow">素材分析 <i>→</i> Skill 能力 <i>→</i> 创作方案审核 <i>→</i> 分镜与制作 <i>→</i> 成片审核</span></header>{error&&<div className="error" role="alert"><span>{error}</span><button className="link" onClick={()=>setError('')}>关闭</button></div>}
 <main><aside><button onClick={()=>{setSelected(null);setView('create')}}>＋ 创建项目</button><button className="secondary library-nav-button" onClick={()=>{setSelected(null);setView('library')}}>▦ 素材库</button><ProjectNav projects={projects} selected={selected} onSelect={id=>{setView('create');setSelected(id)}}/><div className="panel"><h3>执行能力</h3>{adapters.map((item:any)=><p key={item.kind+item.id}>{item.ok?'●':'○'} {item.id}<br/><small>{item.ok?'可用':String(item.detail)}</small></p>)}</div><div className="panel"><h3>素材来源</h3>{(capabilities.providers||[]).map((item:any)=><p key={item.id}>{item.ok?'●':'○'} {item.title||item.id}<br/><small>{item.detail}</small></p>)}</div></aside>
 <article>{project?<ProjectReview key={project.id} project={project} action={action} openEditor={openEditor} onDelete={removeProject} capabilities={capabilities}/>:selected?<p>加载项目中…</p>:view==='library'?<LibraryPage onError={fail}/>:<CreateProject capabilities={capabilities} onCreate={setSelected} onError={fail} projects={projects}/>}</article></main></>;
}
createRoot(document.getElementById('root')!).render(<App/>);
