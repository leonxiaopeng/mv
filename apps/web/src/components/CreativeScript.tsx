import {useState} from 'react';
import {api} from '../api/client';

const timeRange=(start:any,end:any)=>{
 const left=start!==undefined&&start!==null?`${Number(start).toFixed(1)}s`:'?';
 const right=end!==undefined&&end!==null?`${Number(end).toFixed(1)}s`:'?';
 return `${left} – ${right}`;
};
const basename=(value:string)=>String(value||'').split('/').filter(Boolean).at(-1)||String(value||'');

/** Creative script view: narration, timing, chosen material and per-paragraph
 *  AI revision (only the targeted paragraph is accepted by the platform). */
export function CreativeScript({projectId,script,title='创作脚本',hint,emptyHint}:{projectId?:string;script:any;title?:string;hint?:string;emptyHint?:string}){
 const [editing,setEditing]=useState<number|null>(null),[instruction,setInstruction]=useState(''),[busy,setBusy]=useState(false),[notice,setNotice]=useState(''),[error,setError]=useState('');
 const paragraphs=Array.isArray(script?.paragraphs)?script.paragraphs:[];
 const sentences=Array.isArray(script?.sentences)?script.sentences:[];
 const send=async(index:number,paragraph:any)=>{
  if(!projectId||busy)return;
  const text=instruction.trim();
  if(!text){setError('请输入这一段要如何修改');return}
  setBusy(true);setError('');
  try{
   await api(`/api/projects/${projectId}/script/paragraph`,{index,paragraphId:paragraph.id||undefined,sceneId:paragraph.sceneId||undefined,instruction});
   setInstruction('');setEditing(null);setNotice(`段落 ${index+1} 的修改已提交，Agent 处理后会更新脚本。`);
  }catch(e:any){setError(e.message)}finally{setBusy(false)}
 };
 return <section className="panel creative-script">
  <div className="script-header">
   <div className="script-heading">
    <span className="eyebrow">SCRIPT / NOTES</span>
    <h3>{title}</h3>
   </div>
   <div className="script-meta">
    {script?.estimatedDurationSeconds?<span className="script-chip">约 {script.estimatedDurationSeconds} 秒 · 以真实口播为准</span>:null}
    {paragraphs.length?<span className="script-chip">{paragraphs.length} 段</span>:null}
   </div>
  </div>
  {hint&&!script?<p className="muted">{hint}</p>:null}
  {!script
   ?<p className="muted">{emptyHint||'当前方案没有脚本/逐段文档；可按 Skill 原生流程在创作对话里调整。'}</p>
   :<div className="script-document">
    {script.title&&<p className="script-doc-title">{script.title}</p>}
    {script.notes&&<p className="muted script-notes">{script.notes}</p>}
    {script.text&&!paragraphs.length?<div className="script-text">{script.text}</div>:null}
    {script.source&&(sentences.length||script.text)&&<details className="script-transcript">
     <summary>
      <span className="script-transcript-title">口播记录</span>
      <span className="script-transcript-source">{script.source}{sentences.length?` · ${sentences.length} 句`:''}</span>
      <span className="script-transcript-chevron" aria-hidden="true"/>
     </summary>
     {sentences.length
      ?<ol className="script-sentences">{sentences.map((sentence:any,index:number)=><li key={index}>
        <time>{typeof sentence.startSeconds==='number'?`${sentence.startSeconds.toFixed(1)}s`:''}</time>
        <p>{sentence.text}</p>
       </li>)}</ol>
      :<p className="script-transcript-text">{script.text}</p>}
    </details>}
    {paragraphs.length?<div className="script-paragraphs director-script">{paragraphs.map((paragraph:any,index:number)=>{
     const visual=paragraph.visualAction||paragraph.visualIntent||paragraph.visual||paragraph.onScreen?.description;
     const keywords=Array.isArray(paragraph.onScreen?.keywords)?paragraph.onScreen.keywords:[];
     const materials=Array.isArray(paragraph.materials)?paragraph.materials:[];
     return <article key={paragraph.id||index} className="script-paragraph">
      <header className="script-paragraph-head">
       <span className="script-index">{String(index+1).padStart(2,'0')}</span>
       <strong>{paragraph.title||paragraph.label||('段落 '+(index+1))}</strong>
       {(paragraph.startSeconds!=null||paragraph.endSeconds!=null)&&<span className="script-time">{timeRange(paragraph.startSeconds,paragraph.endSeconds)}</span>}
       {paragraph.sceneId&&<span className="badge">{paragraph.sceneId}</span>}
       {projectId&&<button type="button" className="link script-paragraph-edit" disabled={busy} onClick={()=>{setEditing(editing===index?null:index);setInstruction('');setError('');setNotice('')}}>{editing===index?'收起':'修改这一段'}</button>}
      </header>
      <div className="script-paragraph-body">
       <p className="script-narration">{paragraph.narration||'（无口播）'}</p>
       {(visual||paragraph.rhythm||keywords.length>0||materials.length>0)&&<div className="script-paragraph-aside">
        {(visual||paragraph.rhythm)&&<div className="script-fields">
         {visual&&<div className="script-field"><span>画面与动作</span><p>{visual}</p></div>}
         {paragraph.rhythm&&<div className="script-field script-rhythm"><span>节奏</span><p>{paragraph.rhythm}</p></div>}
        </div>}
        {keywords.length>0&&<div className="script-keywords">{keywords.map((keyword:string,i:number)=><span key={i}>{keyword}</span>)}</div>}
        {materials.length>0&&<details className="script-materials">
         <summary><span>画面素材 · {materials.length}</span><span className="script-materials-chevron" aria-hidden="true"/></summary>
         <ul>{materials.map((material:any,i:number)=>{
          if(typeof material==='string')return <li key={i}><code title={material}>{basename(material)}</code></li>;
          const clip=material.startSeconds!==undefined||material.endSeconds!==undefined?timeRange(material.startSeconds,material.endSeconds):'';
          return <li key={i}>
           <code title={material.path}>{basename(material.path)}</code>
           {clip&&<span className="script-material-time">{clip}</span>}
           {material.note&&<span className="script-material-note">{material.note}</span>}
          </li>;
         })}</ul>
        </details>}
       </div>}
      </div>
      {editing===index&&<div className="script-paragraph-editor">
       <textarea rows={2} value={instruction} disabled={busy} onChange={e=>setInstruction(e.target.value)} placeholder="只修改这一段：例如画面关键词更具体、换用某个素材、调整表达建议"/>
       <div className="actions"><button type="button" disabled={busy||!instruction.trim()} onClick={()=>void send(index,paragraph)}>{busy?'正在提交…':'让 Agent 修改这一段'}</button><button type="button" className="secondary" disabled={busy} onClick={()=>{setEditing(null);setInstruction('');setError('')}}>取消</button></div>
       <small className="muted">只采纳这一段的修改；其他段落与已有录音的真实口播原文和时间保持不变。</small>
      </div>}
     </article>;
    })}</div>:null}
    {notice&&<p className="muted" role="status">{notice}</p>}
    {error&&<p className="error" role="alert">{error}</p>}
   </div>}
 </section>;
}
