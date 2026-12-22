import {useState} from 'react';
import {api} from '../api/client';

const timeRange=(start:any,end:any)=>{
 const left=start!==undefined&&start!==null?`${Number(start).toFixed(1)}s`:'?';
 const right=end!==undefined&&end!==null?`${Number(end).toFixed(1)}s`:'?';
 return `${left} – ${right}`;
};

/** Creative script view: narration, timing, chosen material and per-paragraph
 *  AI revision (only the targeted paragraph is accepted by the platform). */
export function CreativeScript({projectId,script,title='创作脚本',hint,emptyHint}:{projectId?:string;script:any;title?:string;hint?:string;emptyHint?:string}){
 const [editing,setEditing]=useState<number|null>(null),[instruction,setInstruction]=useState(''),[busy,setBusy]=useState(false),[notice,setNotice]=useState(''),[error,setError]=useState('');
 const paragraphs=Array.isArray(script?.paragraphs)?script.paragraphs:[];
 const send=async(index:number,paragraph:any)=>{
  if(!projectId||busy)return;
  const text=instruction.trim();
  if(!text){setError('请输入这一段要如何修改');return}
  setBusy(true);setError('');
  try{
   await api(`/api/projects/${projectId}/script/paragraph`,{index,paragraphId:paragraph.id||undefined,sceneId:paragraph.sceneId||undefined,instruction:text});
   setInstruction('');setEditing(null);setNotice(`段落 ${index+1} 的修改已提交，Agent 处理后会更新脚本。`);
  }catch(e:any){setError(e.message)}finally{setBusy(false)}
 };
 return <section className="panel creative-script">
  <div className="script-header"><div><span className="eyebrow">SCRIPT / NOTES</span><h3>{title}</h3>{hint&&<p className="muted">{hint}</p>}</div></div>
  {!script?<p className="muted">{emptyHint||'当前方案没有脚本/逐段文档；可按 Skill 原生流程在创作对话里调整。'}</p>:<div className="script-document"><p className="muted">{script.title||'导演脚本'}{script.estimatedDurationSeconds?' · 预计 '+script.estimatedDurationSeconds+' 秒（以真实口播为准）':''}</p>
   {script.text&&!paragraphs.length?<div className="script-text">{script.text}</div>:null}
   {script.source&&(script.sentences?.length||script.text)&&<details className="script-transcript"><summary>口播记录 · {script.source}</summary><p style={{whiteSpace:'pre-wrap'}}>{script.sentences?.length?script.sentences.map((sentence:any)=>sentence.text).join('\n'):script.text}</p></details>}
   {paragraphs.length?<><div className="director-columns" aria-hidden="true"><span>段落</span><span>口播</span><span>画面与动作</span><span>节奏</span></div><div className="script-paragraphs director-script">{paragraphs.map((paragraph:any,index:number)=><article key={paragraph.id||index} className="script-paragraph">
    <header><strong>{paragraph.title||paragraph.label||('段落 '+(index+1))}</strong>{(paragraph.startSeconds!=null||paragraph.endSeconds!=null)&&<span className="script-time">{timeRange(paragraph.startSeconds,paragraph.endSeconds)}</span>}{paragraph.sceneId&&<span className="badge">{paragraph.sceneId}</span>}
     {projectId&&<button type="button" className="link script-paragraph-edit" disabled={busy} onClick={()=>{setEditing(editing===index?null:index);setInstruction('');setError('');setNotice('')}}>{editing===index?'收起':'修改这一段'}</button>}
    </header>
    <p className="script-narration">{paragraph.narration||'（无口播）'}</p>
    {(paragraph.visualAction||paragraph.visualIntent||paragraph.visual||paragraph.onScreen?.description)&&<div className="script-direction script-visual"><strong>画面与动作</strong><p>{paragraph.visualAction||paragraph.visualIntent||paragraph.visual||paragraph.onScreen?.description}</p></div>}
    {paragraph.rhythm&&<div className="script-direction script-rhythm"><strong>节奏</strong><p>{paragraph.rhythm}</p></div>}
    {paragraph.materials?.length?<div className="script-materials"><ul>{paragraph.materials.map((material:any,i:number)=>{
     if(typeof material==='string')return <li key={i}><code>{material}</code></li>;
     const clip=material.startSeconds!==undefined||material.endSeconds!==undefined?` · 片段 ${timeRange(material.startSeconds,material.endSeconds)}`:'';
     return <li key={i}><code>{material.path}</code>{clip}{material.note?` · ${material.note}`:''}</li>;
    })}</ul></div>:null}
    {editing===index&&<div className="script-paragraph-editor">
     <textarea rows={2} value={instruction} disabled={busy} onChange={e=>setInstruction(e.target.value)} placeholder="只修改这一段：例如画面关键词更具体、换用某个素材、调整表达建议"/>
     <div className="actions"><button type="button" disabled={busy||!instruction.trim()} onClick={()=>void send(index,paragraph)}>{busy?'正在提交…':'让 Agent 修改这一段'}</button><button type="button" className="secondary" disabled={busy} onClick={()=>{setEditing(null);setInstruction('');setError('')}}>取消</button></div>
     <small className="muted">只采纳这一段的修改；其他段落与已有录音的真实口播原文和时间保持不变。</small>
    </div>}
   </article>)}</div></>:null}
   {notice&&<p className="muted" role="status">{notice}</p>}
   {error&&<p className="error" role="alert">{error}</p>}
  </div>}
 </section>;
}
