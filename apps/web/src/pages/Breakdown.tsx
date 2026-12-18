import React,{useEffect,useState} from 'react';
import {api} from '../api/client';

async function uploadBreakdownFile(id:string,kind:'video'|'subtitle',file:File){
 const response=await fetch(`/api/breakdowns/${id}/${kind}`,{method:'POST',headers:{'X-Filename':encodeURIComponent(file.name)},body:file});
 const result=await response.json();
 if(!response.ok)throw Error(result.error);
 return result;
}
const mediaUrl=(id:string,file:string)=>`/breakdown-media/${id}/${file.split('/').map(encodeURIComponent).join('/')}`;
const groupLabel:Record<string,string>={frames:'每镜截帧',checks:'切点/连续帧核对',overview:'总览图',other:'其他图片'};

function BreakdownDetail({record,onRun,onDelete,onRemake}:{record:any;onRun:(id:string)=>Promise<void>;onDelete:(id:string)=>Promise<void>;onRemake?:(record:any)=>void}){
 const outputs=record.outputs;
 const running=record.stage==='running';
 const groups:Record<string,any[]>={};
 for(const image of outputs?.images||[])(groups[image.group]??=[]).push(image);
 const markdown=outputs?.markdown||{};
 const hasMarkdown=Object.keys(markdown).length>0;
 const scenes=Array.isArray(outputs?.scenes)?outputs.scenes:[];
 return <div className="breakdown-detail">
  <div className="breakdown-head"><div><span className="eyebrow">拆片分析</span><h2>{record.title}</h2><p className="muted">{record.originalName||''}{record.videoFile?` · ${record.videoFile}`:''}{record.subtitleFile?' · 已提供 SRT':''}</p></div><span className={`badge status-badge ${running?'status-production':record.stage==='failed'?'status-failed':'status-completed'}`}>{record.status}</span></div>
  {record.videoFile&&<div className="panel"><video src={mediaUrl(record.id,record.videoFile)} controls style={{width:'100%',maxHeight:420,borderRadius:8,background:'#080b10'}}/></div>}
  {record.error&&<div className="error">{record.error}</div>}
  {record.warnings?.length>0&&<div className="panel review-warnings"><strong>提示（{record.warnings.length}）</strong><ul>{record.warnings.map((warning:string,index:number)=><li key={index}>{warning}</li>)}</ul></div>}
  <div className="actions"><button onClick={()=>onRun(record.id)} disabled={running||!record.videoFile}>{running?'拆片中…':'开始拆片'}</button>{record.stage==='ready'&&Array.isArray(scenes)&&scenes.length>0&&onRemake&&<button className="primary-create" onClick={()=>onRemake(record)}>✂ 用我的素材复刻这个拆片</button>}<button className="secondary" disabled={running} onClick={()=>onDelete(record.id)}>删除拆片</button></div>
  {running&&<div className="indeterminate-bar" aria-hidden="true"><span/></div>}
  {record.log&&<details className="panel" open={running}><summary>拆片日志</summary><pre className="breakdown-log">{record.log}</pre></details>}
  {outputs?.cuts?.['切点.txt']&&<div className="panel"><h3>切点候选</h3><p>确认切点：{(outputs.cuts['切点.txt']||[]).join('、')||'无'} 秒</p>{(outputs.cuts['切点-疑似.txt']||[]).length>0&&<p>低门槛疑似（需看核对图确认）：{(outputs.cuts['切点-疑似.txt']||[]).join('、')} 秒</p>}<p className="muted">切点只是候选；是否成镜请以截帧与核对图为准。</p></div>}
  {scenes.length>0&&<div className="panel"><h3>镜头表（{scenes.length} 镜）</h3><div className="breakdown-table-wrap"><table className="breakdown-table"><thead><tr><th>镜号</th><th>起止</th><th>口播</th><th>类型/角色</th><th>要观众明白的判断</th></tr></thead><tbody>{scenes.map((row:any)=><tr key={row.id}><td>{row.id}</td><td>{Number(row.start).toFixed(2)}–{Number(row.end).toFixed(2)}s</td><td>{row.line||'—'}</td><td>{row.kind||'待看'} / {row.role||'待看'}</td><td>{row.point||'待看'}</td></tr>)}</tbody></table></div></div>}
  {Object.entries(groups).map(([group,images])=><div className="panel" key={group}><h3>{groupLabel[group]||group}（{images.length}）</h3><div className="breakdown-gallery">{images.map((image:any)=><figure key={image.path}><a href={mediaUrl(record.id,image.path)} target="_blank" rel="noreferrer"><img loading="lazy" src={mediaUrl(record.id,image.path)} alt={image.path}/></a><figcaption>{image.path}</figcaption></figure>)}</div></div>)}
  {hasMarkdown&&<div className="panel"><h3>分析文档</h3>{Object.entries(markdown).map(([name,text])=><details key={name} open={name==='镜头表.md'||name==='总结.md'}><summary>{name}</summary><pre className="breakdown-markdown">{String(text)}</pre></details>)}</div>}
  {!outputs&&!running&&<p className="muted">尚无拆片结果。上传原片（可选 SRT）后点击「开始拆片」。</p>}
 </div>;
}

export function BreakdownPage({onError,onRemake}:{onError:(error:any)=>void;onRemake?:(record:any)=>void}){
 const [records,setRecords]=useState<any[]>([]),[selectedId,setSelectedId]=useState<string|null>(null),[record,setRecord]=useState<any>(null);
 const [title,setTitle]=useState(''),[video,setVideo]=useState<File|null>(null),[srt,setSrt]=useState<File|null>(null),[busy,setBusy]=useState(false),[status,setStatus]=useState('');
 const list=()=>api('/api/breakdowns').then(setRecords).catch(onError);
 useEffect(()=>{list()},[]);
 useEffect(()=>{
  if(!selectedId){setRecord(null);return}
  let active=true;
  const load=()=>api('/api/breakdowns/'+selectedId).then(value=>{if(active)setRecord(value)}).catch(onError);
  load();
  const timer=setInterval(load,1500);
  return ()=>{active=false;clearInterval(timer)};
 },[selectedId]);
 useEffect(()=>{if(record)list()},[record?.updatedAt]);
 const createAndRun=async()=>{
  onError('');
  if(!title.trim()){onError(new Error('请填写拆片标题'));return}
  if(!video){onError(new Error('请选择参考视频文件'));return}
  setBusy(true);setStatus('正在上传原片…');
  try{
   const created=await api('/api/breakdowns',{title});
   await uploadBreakdownFile(created.id,'video',video);
   if(srt){setStatus('正在上传字幕…');await uploadBreakdownFile(created.id,'subtitle',srt)}
   setStatus('正在启动拆片…');
   await api(`/api/breakdowns/${created.id}/run`,{});
   setSelectedId(created.id);setTitle('');setVideo(null);setSrt(null);await list();
  }catch(e:any){onError(e)}finally{setBusy(false);setStatus('')}
 };
 const run=async(id:string)=>{try{await api(`/api/breakdowns/${id}/run`,{});setRecord(await api('/api/breakdowns/'+id))}catch(e){onError(e)}};
 const remove=async(id:string)=>{if(!window.confirm('确定删除该拆片及其截帧吗？'))return;try{const response=await fetch(`/api/breakdowns/${id}`,{method:'DELETE'});const result=await response.json();if(!response.ok)throw Error(result.error);if(selectedId===id)setSelectedId(null);await list()}catch(e){onError(e)}};
 return <div className="breakdown-page">
  <div className="panel breakdown-create"><span className="eyebrow">CHAI PIAN · 拆片</span><h2>拆解参考视频的画面做法</h2><p className="muted">上传本地参考视频（可选 SRT）。平台先用 FFmpeg 找切点、截帧、拼总览，再让本机已登录的 Agent 看截帧填写镜头表、统计与总结。原片与截帧只保存在本机。</p>
   <div className="breakdown-form"><label className="field-label">标题<input value={title} onChange={e=>setTitle(e.target.value)} placeholder="例如：某期视频的画面分析"/></label><label className="field-label">参考视频<input type="file" accept="video/*,.mp4,.mov,.webm,.mkv,.m4v" onChange={e=>setVideo(e.target.files?.[0]||null)}/></label><label className="field-label">外挂字幕 SRT（可选，不传则尝试本地 Whisper）<input type="file" accept=".srt" onChange={e=>setSrt(e.target.files?.[0]||null)}/></label><button disabled={busy||!title.trim()||!video} onClick={createAndRun}>{busy?(status||'处理中…'):'上传并开始拆片'}</button></div>
  </div>
  <div className="breakdown-layout"><div className="panel breakdown-list"><h3>拆片记录 <span>{records.length}</span></h3>{records.length?records.map((item:any)=><button key={item.id} className={`breakdown-item ${selectedId===item.id?'active':''}`} onClick={()=>setSelectedId(item.id)}><strong>{item.title}</strong><small>{item.status} · {new Date(item.createdAt).toLocaleString()}</small></button>):<p className="muted">暂无拆片记录</p>}</div>
   <section>{record?<BreakdownDetail record={record} onRun={run} onDelete={remove} onRemake={onRemake}/>:<div className="panel"><p className="muted">选择左侧记录查看拆片结果，或新建一条拆片。</p></div>}</section>
  </div>
 </div>;
}
