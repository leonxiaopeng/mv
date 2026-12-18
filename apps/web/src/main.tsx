import React,{useEffect,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {api} from './api/client';
import {CreateProject} from './pages/CreateProject';
import {ProjectReview} from './pages/ProjectReview';
import {LibraryPage} from './pages/Library';
import {BreakdownPage} from './pages/Breakdown';
import './style.css';
const statusGroups:[string,string[]][]=[['待你审核',['PLAN_REVIEW','DELIVERY_REVIEW','WAITING_INPUT']],['制作中',['ANALYZING','PLANNING','PRODUCTION']],['已完成',['COMPLETED']],['需要处理',['FAILED','CREATED','REVISION_REQUIRED']]];
function ProjectNav({projects,selected,onSelect}:{projects:any[],selected:string|null,onSelect:(id:string)=>void}){
 const groups=statusGroups.map(([name,statuses])=>({name,items:projects.filter(project=>statuses.includes(project.status))}));
 const labels:Record<string,string>={CREATED:'等待开始',ANALYZING:'素材分析中',PLANNING:'方案生成中',PLAN_REVIEW:'方案待审核',PRODUCTION:'制作中',DELIVERY_REVIEW:'成片待审核',WAITING_INPUT:'等待回答',COMPLETED:'已完成',FAILED:'任务失败',REVISION_REQUIRED:'返修中'};
 return <nav className="project-nav">{groups.filter(group=>group.items.length).map(group=><section key={group.name}><h3>{group.name}<span>{group.items.length}</span></h3>{group.items.map(project=><button key={project.id} className={'project-nav-item '+(selected===project.id?'active':'')} onClick={()=>onSelect(project.id)}><strong><span className={`status-dot status-${String(project.status||'').toLowerCase()}`}/>{project.title}</strong><small>{labels[project.status]||project.status} · {(project.assets||[]).length} 个素材{project.referenceBreakdown?` · 复刻《${project.referenceBreakdown.title}》`:''}</small></button>)}</section>)}</nav>;
}
function App(){
 const [projects,setProjects]=useState<any[]>([]),[capabilities,setCapabilities]=useState<any>({adapters:[],presets:[],providers:[]}),[selected,setSelected]=useState<string|null>(null),[project,setProject]=useState<any>(null),[error,setError]=useState('');
 const [view,setView]=useState<'create'|'library'|'breakdown'>('create');
 // 从拆片详情页选择「用我的素材复刻」时，带着拆片 ID 跳到创建项目页的复刻预设。
 const [referenceId,setReferenceId]=useState<string|null>(null);
 const fail=(e:any)=>setError(typeof e==='string'?e:String(e?.message||''));
 const list=()=>api('/api/projects').then(setProjects).catch(fail);
 useEffect(()=>{list();api('/api/capabilities').then(setCapabilities).catch(fail)},[]);
 useEffect(()=>{if(!selected){setProject(null);return}let active=true;const refresh=()=>api('/api/projects/'+selected).then(value=>{if(active)setProject(value)}).catch(fail);refresh();const events=new EventSource(`/api/projects/${selected}/events`);events.onmessage=()=>{refresh();list()};return ()=>{active=false;events.close()};},[selected]);
 const action=async(name:string,data:any={})=>{try{setError('');await api(`/api/projects/${selected}/${name}`,data);setProject(await api('/api/projects/'+selected));list();return true}catch(e){fail(e);return false}};
 const removeProject=async(id:string)=>{if(!window.confirm('确定删除这个项目及其任务与产物目录吗？此操作不可恢复。'))return false;try{setError('');await api(`/api/projects/${id}/delete`,{});if(selected===id)setSelected(null);list();return true}catch(e){fail(e);return false}};
 // Native workbenches post their edited project back: Talkcraft on 5199, Shotcraft
 // on 5198. The token is issued by the platform when the workbench is opened and
 // checked again by the server; the message itself only carries the edit state.
 const WORKBENCH_ORIGINS=['http://127.0.0.1:5199','http://localhost:5199','http://127.0.0.1:5198','http://localhost:5198'];
 useEffect(()=>{const receive=(event:MessageEvent)=>{if(!WORKBENCH_ORIGINS.includes(event.origin)||event.data?.type!=='studio-save')return;const {projectId,token,project:edited}=event.data;api('/api/projects/'+projectId+'/editor/save',{token,project:edited}).then(()=>{(event.source as Window)?.postMessage({type:'studio-save-result',token,ok:true},event.origin);if(selected===projectId)api('/api/projects/'+projectId).then(setProject).catch(fail);list()}).catch((e:any)=>{(event.source as Window)?.postMessage({type:'studio-save-result',token,ok:false,error:e.message},event.origin);fail(e)})};window.addEventListener('message',receive);return()=>window.removeEventListener('message',receive)},[selected]);
 const adapters=capabilities.adapters||[];
 return <><header><h1><span className="brand-mark">◈</span> AI Video Studio <small>本地视频工作台</small></h1><span className="header-flow">素材分析 <i>→</i> 创作方案 <i>→</i> 制作与审片 <i>→</i> 成片审核</span></header>{error&&<div className="error" role="alert"><span>{error}</span><button className="link" onClick={()=>setError('')}>关闭</button></div>}
 <main><aside><button onClick={()=>{setSelected(null);setReferenceId(null);setView('create')}}>＋ 创建项目</button><button className="secondary library-nav-button" onClick={()=>{setSelected(null);setView('library')}}>▦ 素材库</button><button className="secondary library-nav-button" onClick={()=>{setSelected(null);setReferenceId(null);setView('breakdown')}}>✂ 拆片</button><ProjectNav projects={projects} selected={selected} onSelect={id=>{setView('create');setSelected(id)}}/><div className="panel"><h3>执行能力</h3>{adapters.length?adapters.map((item:any)=><p key={item.kind+item.id}>{item.ok?'●':'○'} {item.id}<br/><small>{item.ok?'可用':String(item.detail)}</small></p>):<p className="muted">检测中…</p>}</div><div className="panel"><h3>素材来源</h3>{(capabilities.providers||[]).length?(capabilities.providers||[]).map((item:any)=><p key={item.id}>{item.ok?'●':'○'} {item.title||item.id}<br/><small>{item.detail}</small></p>):<p className="muted">检测中…</p>}</div></aside>
 <article>{project?<ProjectReview key={project.id} project={project} action={action} onDelete={removeProject} capabilities={capabilities}/>:selected?<p>加载项目中…</p>:view==='library'?<LibraryPage onError={fail}/>:view==='breakdown'?<BreakdownPage onError={fail} onRemake={record=>{setReferenceId(record.id);setView('create')}}/>:<CreateProject capabilities={capabilities} onCreate={setSelected} onError={fail} projects={projects} referenceId={referenceId} onReferenceConsumed={()=>setReferenceId(null)}/>}</article></main></>;
}
createRoot(document.getElementById('root')!).render(<App/>);
