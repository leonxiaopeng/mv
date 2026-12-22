import {useEffect,useRef,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {api} from './api/client';
import {CreateProject} from './pages/CreateProject';
import {ProjectReview} from './pages/ProjectReview';
import {LibraryPage} from './pages/Library';
import {BreakdownPage} from './pages/Breakdown';
import './style.css';
import './studio.css';
const statusGroups:[string,string[]][]=[['待你审核',['PLAN_REVIEW','DELIVERY_REVIEW','WAITING_INPUT']],['制作中',['ANALYZING','PLANNING','PRODUCTION']],['已完成',['COMPLETED']],['需要处理',['FAILED','CREATED','REVISION_REQUIRED']]];
function ProjectNav({projects,selected,onSelect}:{projects:any[],selected:string|null,onSelect:(id:string)=>void}){
 const [query,setQuery]=useState('');
 const searchRef=useRef<HTMLInputElement>(null);
 useEffect(()=>{
  const focusSearch=(event:KeyboardEvent)=>{
   if((event.metaKey||event.ctrlKey)&&event.key.toLowerCase()==='k'&&!document.querySelector('[aria-modal="true"]')){event.preventDefault();searchRef.current?.focus()}
  };
  window.addEventListener('keydown',focusSearch);
  return()=>window.removeEventListener('keydown',focusSearch);
 },[]);
 const filtered=projects.filter(project=>String(project.title||'').toLowerCase().includes(query.trim().toLowerCase()));
 const groups=statusGroups.map(([name,statuses])=>({name,items:filtered.filter(project=>statuses.includes(project.status))}));
 const labels:Record<string,string>={CREATED:'等待开始',ANALYZING:'素材分析中',PLANNING:'方案生成中',PLAN_REVIEW:'方案待审核',PRODUCTION:'制作中',DELIVERY_REVIEW:'成片待审核',WAITING_INPUT:'等待回答',COMPLETED:'已完成',FAILED:'任务失败',REVISION_REQUIRED:'返修中'};
 return <nav className="project-nav" aria-label="项目列表">
  <div className="studio-projects-heading"><span>我的项目</span><span>{projects.length}</span></div>
  <div className="studio-search"><span aria-hidden="true">⌕</span><input ref={searchRef} aria-label="搜索项目" value={query} onChange={e=>setQuery(e.target.value)} placeholder="搜索项目"/>{query?<button type="button" className="link" aria-label="清空搜索" onClick={()=>setQuery('')}>×</button>:<kbd>⌘ K</kbd>}</div>
  {groups.filter(group=>group.items.length).map(group=><section key={group.name}><h3>{group.name}<span>{group.items.length}</span></h3>{group.items.map(project=><button key={project.id} className={'project-nav-item '+(selected===project.id?'active':'')} aria-current={selected===project.id?'page':undefined} onClick={()=>onSelect(project.id)}><span className="studio-project-icon"><span className={`status-dot status-${String(project.status||'').toLowerCase()}`}/></span><span className="studio-project-label"><strong>{project.title}</strong><small>{labels[project.status]||project.status} · {(project.assets||[]).length} 个素材{project.referenceBreakdown?` · 参考《${project.referenceBreakdown.title}》`:''}</small></span></button>)}</section>)}
  {!filtered.length&&<p className="studio-empty-projects">{query?'没有匹配的项目':'创建第一个视频项目'}</p>}
 </nav>;
}
function App(){
 const [projects,setProjects]=useState<any[]>([]),[capabilities,setCapabilities]=useState<any>({adapters:[],presets:[],providers:[]}),[selected,setSelected]=useState<string|null>(null),[project,setProject]=useState<any>(null),[error,setError]=useState('');
 const [navigationOpen,setNavigationOpen]=useState(false);
 const [view,setView]=useState<'create'|'library'|'breakdown'>('create');
 const [capabilitiesLoading,setCapabilitiesLoading]=useState(true);
 // 从拆片详情页选择「用我的素材复刻」时，带着拆片 ID 跳到创建项目页的复刻预设。
 const [referenceId,setReferenceId]=useState<string|null>(null);
 const fail=(e:any)=>setError(typeof e==='string'?e:String(e?.message||''));
 const list=()=>api('/api/projects').then(setProjects).catch(fail);
 useEffect(()=>{list();api('/api/capabilities').then(setCapabilities).catch(fail).finally(()=>setCapabilitiesLoading(false))},[]);
 useEffect(()=>{if(!selected){setProject(null);return}let active=true;const refresh=()=>api('/api/projects/'+selected).then(value=>{if(active)setProject(value)}).catch(fail);refresh();const events=new EventSource(`/api/projects/${selected}/events`);events.onmessage=()=>{refresh();list()};return ()=>{active=false;events.close()};},[selected]);
 const action=async(name:string,data:any={})=>{try{setError('');await api(`/api/projects/${selected}/${name}`,data);setProject(await api('/api/projects/'+selected));list();return true}catch(e){fail(e);return false}};
 const removeProject=async(id:string)=>{if(!window.confirm('确定删除这个项目及其任务与产物目录吗？此操作不可恢复。'))return false;try{setError('');await api(`/api/projects/${id}/delete`,{});if(selected===id)setSelected(null);list();return true}catch(e){fail(e);return false}};
 // Native workbenches post their edited project back: Talkcraft on 5199, Shotcraft
 // on 5198. The token is issued by the platform when the workbench is opened and
 // checked again by the server; the message itself only carries the edit state.
 const WORKBENCH_ORIGINS=['http://127.0.0.1:5199','http://localhost:5199','http://127.0.0.1:5198','http://localhost:5198'];
 useEffect(()=>{const receive=(event:MessageEvent)=>{if(!WORKBENCH_ORIGINS.includes(event.origin)||event.data?.type!=='studio-save')return;const {projectId,token,project:edited}=event.data;api('/api/projects/'+projectId+'/editor/save',{token,project:edited}).then(()=>{(event.source as Window)?.postMessage({type:'studio-save-result',token,ok:true},event.origin);if(selected===projectId)api('/api/projects/'+projectId).then(setProject).catch(fail);list()}).catch((e:any)=>{(event.source as Window)?.postMessage({type:'studio-save-result',token,ok:false,error:e.message},event.origin);fail(e)})};window.addEventListener('message',receive);return()=>window.removeEventListener('message',receive)},[selected]);
 const adapters=capabilities.adapters||[];
 const providers=capabilities.providers||[];
 const activeProject=selected&&project?.id===selected?project:null;
 const currentTitle=selected?(activeProject?.title||projects.find(p=>p.id===selected)?.title||'项目'):{create:'新建创作',library:'素材库',breakdown:'拆片'}[view];
 const navigate=(next:typeof view)=>{setNavigationOpen(false);setSelected(null);setReferenceId(null);setView(next);window.scrollTo({top:0,behavior:'instant'})};
 const selectProject=(id:string)=>{setNavigationOpen(false);setReferenceId(null);setView('create');setSelected(id);window.scrollTo({top:0,behavior:'instant'})};
 return <>
  <header className="studio-toolbar">
   <button className="studio-nav-toggle secondary" type="button" aria-label="项目导航" aria-controls="studio-navigation" aria-expanded={navigationOpen} onClick={()=>setNavigationOpen(open=>!open)}>项目</button>
   <h1><span className="brand-mark" aria-hidden="true"><i/></span><span>Studio<small>AI VIDEO</small></span></h1>
   <div className="studio-breadcrumb"><span>工作台</span><span aria-hidden="true">›</span><strong>{currentTitle}</strong></div>
   <div className="studio-toolbar-right"><span className="studio-local"><i/>本地工作区</span><span className="studio-toolbar-divider"/><span className="studio-agent-count">{capabilitiesLoading?'检测执行环境…':`${adapters.filter((a:any)=>a.kind==='agent'&&a.ok).length} 个 Agent 可用`}</span></div>
  </header>
  {error&&<div className="error studio-error" role="alert"><span>{error}</span><button className="link" onClick={()=>setError('')}>关闭</button></div>}
  <main className="studio-shell" data-nav-open={navigationOpen}><aside id="studio-navigation" className="studio-sidebar" aria-label="工作台导航">
   <button className="studio-new" aria-current={!selected&&view==='create'?'page':undefined} onClick={()=>navigate('create')}><span aria-hidden="true">＋</span>新建创作<small>↗</small></button>
   <div className="studio-nav-links"><button className={!selected&&view==='library'?'active':''} aria-current={!selected&&view==='library'?'page':undefined} onClick={()=>navigate('library')}><span className="studio-nav-icon studio-library-icon" aria-hidden="true"/>素材库</button><button className={!selected&&view==='breakdown'?'active':''} aria-current={!selected&&view==='breakdown'?'page':undefined} onClick={()=>navigate('breakdown')}><span className="studio-nav-icon studio-breakdown-icon" aria-hidden="true"/>拆片</button></div>
   <ProjectNav projects={projects} selected={selected} onSelect={selectProject}/>
   <details className="studio-diagnostics"><summary><span className="studio-local"><i/>执行环境</span><span className="muted">{capabilitiesLoading?'检测中':`${adapters.filter((item:any)=>item.ok).length}/${adapters.length} 可用`}</span></summary><div><h3>执行能力</h3>{adapters.length?adapters.map((item:any)=><p key={item.kind+item.id}>{item.ok?'●':'○'} {item.id}<br/><small>{item.ok?'可用':String(item.detail)}</small></p>):<p className="muted">{capabilitiesLoading?'检测中…':'暂无可用信息'}</p>}<h3>素材来源</h3>{providers.length?providers.map((item:any)=><p key={item.id}>{item.ok?'●':'○'} {item.title||item.id}<br/><small>{item.detail}</small></p>):<p className="muted">{capabilitiesLoading?'检测中…':'暂无来源'}</p>}</div></details>
  </aside>
  <article className={activeProject?"studio-content project-content":"studio-content"} key={selected||view}>
   {activeProject?<ProjectReview key={activeProject.id} project={activeProject} action={action} onDelete={removeProject} capabilities={capabilities}/>:selected?<div className="studio-loading" role="status"><span className="studio-spinner"/>正在打开项目…</div>:view==='library'?<LibraryPage onError={fail}/>:view==='breakdown'?<BreakdownPage onError={fail} onRemake={record=>{setReferenceId(record.id);setView('create');window.scrollTo({top:0,behavior:'instant'})}}/>:<CreateProject capabilities={capabilities} capabilitiesLoading={capabilitiesLoading} onCreate={selectProject} onError={fail} projects={projects} referenceId={referenceId} onReferenceConsumed={()=>setReferenceId(null)}/>}
  </article></main>
 </>;
}
createRoot(document.getElementById('root')!).render(<App/>);
