import React from 'react';

const timeRange=(start:any,end:any)=>{
 const left=start!==undefined&&start!==null?`${Number(start).toFixed(1)}s`:'?';
 const right=end!==undefined&&end!==null?`${Number(end).toFixed(1)}s`:'?';
 return `${left} – ${right}`;
};

/** Minimal creative script view: narration, timing and chosen material. */
export function CreativeScript({script,title='创作脚本',hint}:{script:any;title?:string;hint?:string}){
 const paragraphs=Array.isArray(script?.paragraphs)?script.paragraphs:[];
 return <section className="panel creative-script">
  <div className="script-header"><div><span className="eyebrow">SCRIPT</span><h3>{title}</h3>{hint&&<p className="muted">{hint}</p>}</div></div>
  {!script?<p className="muted">还没有脚本内容。</p>:<div className="script-document">
   {script.text&&!paragraphs.length?<div className="script-text">{script.text}</div>:null}
   {paragraphs.length?<div className="script-paragraphs">{paragraphs.map((paragraph:any,index:number)=><article key={paragraph.id||index} className="script-paragraph">
    <header><strong>段落 {index+1}</strong><span className="script-time">{timeRange(paragraph.startSeconds,paragraph.endSeconds)}</span>{paragraph.sceneId&&<span className="badge">{paragraph.sceneId}</span>}</header>
    <p className="script-narration">{paragraph.narration||'（无口播）'}</p>
    {paragraph.materials?.length?<div className="script-materials"><ul>{paragraph.materials.map((material:any,i:number)=>{
     if(typeof material==='string')return <li key={i}><code>{material}</code></li>;
     const clip=material.startSeconds!==undefined||material.endSeconds!==undefined?` · 片段 ${timeRange(material.startSeconds,material.endSeconds)}`:'';
     return <li key={i}><code>{material.path}</code>{clip}{material.note?` · ${material.note}`:''}</li>;
    })}</ul></div>:null}
   </article>)}</div>:null}
  </div>}
 </section>;
}
