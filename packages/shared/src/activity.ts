// Normalized execution-trace events shared by the server adapters and the web
// activity view. CLI-specific shapes are translated by the adapters; nothing
// downstream needs to know which CLI produced them.

export type ActivityEventInput =
 | {kind:'status';text:string}
 | {kind:'error';text:string}
 | {kind:'thinkingStart'}
 | {kind:'thinking';text:string;full?:boolean;truncated?:boolean}
 | {kind:'text';text:string;full?:boolean;truncated?:boolean}
 | {kind:'tool';id:string;tool:string;input?:unknown;detail?:string}
 | {kind:'toolOutput';id:string;text:string}
 | {kind:'toolDone';id:string;failed?:boolean;output?:string}
 | {kind:'agentDone'};

export type ActivityEvent = ActivityEventInput & {at:number};

export interface ActivityStep {
 id:string;kind:'thinking'|'text'|'tool'|'error';text?:string;
 toolId?:string;tool?:string;input?:unknown;detail?:string;
 startedAt?:number;finishedAt?:number|string;failed?:boolean;output?:string;truncated?:boolean;
}

const MAX_TEXT=2000;
const sliceText=(value:any,max=MAX_TEXT)=>{const text=String(value??'');return text.length>max?text.slice(0,max):text};

function toolResultText(content:any):string{
 if(typeof content==='string')return content;
 if(Array.isArray(content))return content.map((item:any)=>typeof item==='string'?item:(typeof item?.text==='string'?item.text:JSON.stringify(item))).join('\n');
 if(content==null)return '';
 return JSON.stringify(content);
}

/** Map one Claude Code `stream-json` event to normalized activity events. */
export function claudeActivityEvents(event:any):ActivityEventInput[]{
 if(!event||typeof event!=='object')return [];
 const out:ActivityEventInput[]=[];
 if(event.type==='system'){
  if(event.subtype==='init')return [{kind:'status',text:'已连接模型，开始思考…'}];
  if(event.subtype==='api_retry'){
   const attempt=typeof event.attempt==='number'&&Number.isFinite(event.attempt)?`（第 ${event.attempt} 次）`:'';
   return [{kind:'status',text:`模型连接失败，正在重试${attempt}…`}];
  }
  return [];
 }
 if(event.type==='stream_event'){
  const ev=event.event||{};
  if(ev.type==='content_block_start'){
   if(ev.content_block?.type==='thinking')return [{kind:'thinkingStart'}];
   return [];
  }
  if(ev.type==='content_block_delta'){
   const delta=ev.delta||{};
   if(delta.type==='thinking_delta'&&delta.thinking)return [{kind:'thinking',text:String(delta.thinking)}];
   if(delta.type==='text_delta'&&delta.text)return [{kind:'text',text:String(delta.text)}];
   return [];
  }
  return [];
 }
 if(event.type==='assistant'){
  const content=Array.isArray(event.message?.content)?event.message.content:[];
  for(const block of content){
   if(!block||typeof block!=='object')continue;
   if(block.type==='thinking'&&typeof block.thinking==='string'&&block.thinking.trim())out.push({kind:'thinking',text:block.thinking,full:true});
   else if(block.type==='text'&&typeof block.text==='string'&&block.text.trim())out.push({kind:'text',text:block.text,full:true});
   else if(block.type==='tool_use'&&block.id&&block.name)out.push({kind:'tool',id:String(block.id),tool:String(block.name),input:block.input??{}});
  }
  return out;
 }
 if(event.type==='user'){
  const content=Array.isArray(event.message?.content)?event.message.content:[];
  for(const block of content){
   if(!block||block.type!=='tool_result'||!block.tool_use_id)continue;
   const output=sliceText(toolResultText(block.content));
   out.push({kind:'toolDone',id:String(block.tool_use_id),failed:Boolean(block.is_error),...(output?{output}:{})});
  }
  return out;
 }
 if(event.type==='result'){
  if(event.is_error||event.subtype!=='success')
   return [{kind:'error',text:String(event.result||event.api_error_status||event.subtype||'执行失败')}];
  return [];
 }
 return [];
}

function appendTextStep(step:ActivityStep,text:string){
 if(!text)return;
 const next=(step.text||'')+text;
 step.text=sliceText(next,MAX_TEXT);
}

/** Reduce normalized events into display steps. Tool updates keep their
 *  original position and completion never creates a duplicate row. */
export function mergeActivity(events:ActivityEvent[],{finished=false}:{finished?:boolean}={}):ActivityStep[]{
 const steps:ActivityStep[]=[];
 let closed=false;
 const lastAt=()=>events.length?events[events.length-1].at:undefined;
 const closeOpen=(at:any)=>{
  for(const step of steps)if(step.finishedAt===undefined)step.finishedAt=at;
 };
 const openKind=(kind:string)=>{
  const last=steps.at(-1);
  return last&&last.kind===kind&&last.finishedAt===undefined?last:null;
 };
 (events||[]).forEach((event,index)=>{
  if(!event||typeof event!=='object')return;
  const at=(event as any).at;
  if(event.kind==='status')return;
  if(event.kind==='thinkingStart'){
   const last=steps.at(-1);
   if(last&&last.kind!=='tool'&&last.finishedAt===undefined)last.finishedAt=at;
   steps.push({id:`thinking-${index}`,kind:'thinking',text:'',startedAt:at});
   return;
  }
  if(event.kind==='thinking'||event.kind==='text'){
   const kind=event.kind;
   const text=String((event as any).text||'');
   if(!text)return;
   const last=steps.at(-1);
   if(kind==='text'&&last?.kind==='thinking'&&last.finishedAt===undefined)last.finishedAt=at;
   if((event as any).full){
    const open=openKind(kind);
    if(open){
     const current=open.text||'';
     if(current.trim()===text.trim()){open.text=sliceText(text,MAX_TEXT);return}
     if(current.trim().startsWith(text.trim())){return}
     if(text.trim().startsWith(current.trim())){open.text=sliceText(text,MAX_TEXT);return}
     open.finishedAt=at;
    } else {
     // A streamed block may have been closed by the next block (e.g. text)
     // before the CLI's full assistant message repeats it. Match only the most
     // recent same-kind step when nothing but thinking/text came after it, so a
     // genuinely repeated line after a tool call is kept.
     let lastSame=-1;
     for(let i=steps.length-1;i>=0;i--){if(steps[i].kind===kind){lastSame=i;break}}
     if(lastSame>=0&&steps.slice(lastSame+1).every(step=>step.kind==='thinking'||step.kind==='text')){
      const previous=steps[lastSame];const current=previous.text||'';
      if(current.trim()===text.trim()){previous.text=sliceText(text,MAX_TEXT);return}
      if(text.trim().startsWith(current.trim())){previous.text=sliceText(text,MAX_TEXT);return}
      if(current.trim().startsWith(text.trim()))return;
     }
    }
    steps.push({id:`${kind}-${index}`,kind,text:sliceText(text,MAX_TEXT),startedAt:at,finishedAt:at});
    return;
   }
   const open=openKind(kind);
   if(open)appendTextStep(open,text);
   else{
    if(kind==='thinking'){
     const prev=steps.at(-1);
     if(prev&&prev.kind!=='tool'&&prev.finishedAt===undefined)prev.finishedAt=at;
    }
    steps.push({id:`${kind}-${index}`,kind,text:sliceText(text,MAX_TEXT),startedAt:at});
   }
   return;
  }
  if(event.kind==='tool'){
   const last=steps.at(-1);
   if(last&&last.kind!=='tool'&&last.finishedAt===undefined)last.finishedAt=at;
   const id=String((event as any).id||'');
   const existing=steps.find(step=>step.kind==='tool'&&step.toolId===id);
   if(existing){
    if((event as any).tool)existing.tool=(event as any).tool;
    if((event as any).input!==undefined)existing.input=(event as any).input;
    if((event as any).detail!==undefined)existing.detail=(event as any).detail;
   } else steps.push({id:`tool-${id}`,kind:'tool',toolId:id,tool:String((event as any).tool||''),input:(event as any).input,detail:(event as any).detail,startedAt:at});
   return;
  }
  if(event.kind==='toolOutput'){
   const id=String((event as any).id||'');
   const step=steps.find(entry=>entry.kind==='tool'&&entry.toolId===id);
   if(!step)return;
   step.output=sliceText((step.output||'')+String((event as any).text||''),MAX_TEXT);
   return;
  }
  if(event.kind==='toolDone'){
   const id=String((event as any).id||'');
   const step=steps.find(entry=>entry.kind==='tool'&&entry.toolId===id);
   const output=(event as any).output;
   if(step){
    step.finishedAt=at;
    step.failed=Boolean((event as any).failed);
    if(typeof output==='string'&&output)step.output=sliceText(output,MAX_TEXT);
    else if(output!==undefined&&output!==null&&output!=='')step.output=sliceText(JSON.stringify(output),MAX_TEXT);
   } else if((event as any).failed){
    steps.push({id:`tool-${id}`,kind:'tool',toolId:id,tool:'',finishedAt:at,failed:true,startedAt:at});
   }
   return;
  }
  if(event.kind==='error'){
   const last=steps.at(-1);
   if(last&&last.kind==='thinking'&&last.finishedAt===undefined)last.finishedAt=at;
   steps.push({id:`error-${index}`,kind:'error',text:String((event as any).text||''),startedAt:at,finishedAt:at});
   return;
  }
  if(event.kind==='agentDone'){
   closeOpen(at);
   closed=true;
   return;
  }
 });
 if((finished||closed)&&!events?.length)closeOpen('done');
 else if(finished||closed){
  const at=lastAt();
  closeOpen(at===undefined?'done':at);
 }
 return steps;
}

// —— Display helpers ———————————————————————————————————————————————

export type TraceBlock =
 | {type:'text';id:string;text:string}
 | {type:'activity';id:string;steps:ActivityStep[];active?:boolean};

const basename=(value:string)=>String(value||'').split(/[\\/]/).filter(Boolean).at(-1)||String(value||'');
const firstLine=(value:string,max=120)=>{const line=String(value??'').split('\n')[0].trim();return line.length>max?line.slice(0,max-1)+'…':line};

export function activityFace(step:ActivityStep):{kind:string;busy:string;done:string}{
 const face=(kind:string,busy:string,done:string)=>({kind,busy,done});
 if(step.kind==='thinking')return face('thinking','正在思考','已思考');
 if(step.kind==='error')return face('error','执行出错','执行出错');
 const tool=String(step.tool||'');
 if(/^mcp__/.test(tool))return face('tool','正在调用工具','已调用工具');
 const name=tool.toLowerCase();
 if(/bash|shell|command|terminal|^exec/.test(name))return face('command','正在运行','已运行');
 if(/view_image/.test(name))return face('read','正在查看图片','已查看图片');
 if(/image_generation|imagegen|image_gen/.test(name))return face('image','正在生成图片','已生成图片');
 if(/write|edit|patch|apply_patch|file_change|notebookedit/.test(name))return face('edit','正在编辑','已编辑');
 if(/web|fetch/.test(name))return face('web','正在浏览','已浏览');
 if(/todo|update_plan|plan/.test(name))return face('plan','正在更新计划','已更新计划');
 if(/search|grep|glob|find/.test(name))return face('search','正在搜索','已搜索');
 if(/list|tree/.test(name))return face('search','正在查看','已查看');
 if(/read|view|attachment/.test(name))return face('read','正在读取','已读取');
 return face('tool','正在调用工具','已调用工具');
}

export function traceBlocks(steps:ActivityStep[],{live=false}:{live?:boolean}={}):TraceBlock[]{
 const blocks:TraceBlock[]=[];
 for(const step of steps||[]){
  if(step.kind==='text'){
   if(!(step.text||'').trim())continue;
   blocks.push({type:'text',id:step.id,text:step.text||''});
   continue;
  }
  const last=blocks.at(-1);
  if(last&&last.type==='activity')last.steps.push(step);
  else blocks.push({type:'activity',id:step.id||`activity-${blocks.length}`,steps:[step]});
 }
 if(live&&blocks.at(-1)?.type==='activity')(blocks.at(-1) as any).active=true;
 return blocks;
}

export function activityGroupKind(steps:ActivityStep[]):string{
 const counts:Record<string,number>={};const order:string[]=[];
 for(const step of steps||[]){
  if(step.kind==='thinking'||step.kind==='error')continue;
  const kind=activityFace(step).kind;
  if(!counts[kind])order.push(kind);
  counts[kind]=(counts[kind]||0)+1;
 }
 let best='thinking',bestCount=0;
 for(const kind of order)if(counts[kind]>bestCount){best=kind;bestCount=counts[kind]}
 return best;
}

export function activityTarget(step:ActivityStep):string{
 if(step.kind==='thinking')return thoughtLine(step.text||'',!step.finishedAt);
 if(step.kind!=='tool')return '';
 const input:any=(step.input&&typeof step.input==='object')?step.input:{};
 const tool=String(step.tool||'');
 if(/^mcp__/.test(tool)){
  const specific=firstLine(input.file_path||input.filePath||input.path||input.command||input.query||'');
  if(!specific)return tool.replace(/^mcp__/,'').split('__').join('/');
 }
 if(tool==='apply_patch'||tool==='file_change'){
  const changes=Array.isArray(input.changes)?input.changes:[];
  if(changes.length===0)return '';
  if(changes.length===1)return basename(changes[0]?.path||'');
  return `${changes.length} 个文件`;
 }
 const raw=input.file_path||input.filePath||input.path||input.command||input.cmd||input.query||input.pattern||input.url||(Array.isArray(input.todos)?`${input.todos.length} 项计划`:input.prompt||'');
 if(!raw)return '';
 let detail=String(raw);
 const kind=activityFace(step).kind;
 const line=kind==='command'?firstLine(detail):detail.split('\n')[0].trim();
 if(['read','edit'].includes(kind)&&!line.includes('\n'))return basename(line);
 return line.length>120?line.slice(0,119)+'…':line;
}

export function toolFileChanges(step:ActivityStep):{path:string;kind:'add'|'update'|'delete';add?:number;del?:number}[]{
 if(step.kind!=='tool')return [];
 const input:any=(step.input&&typeof step.input==='object')?step.input:{};
 const tool=String(step.tool||'').toLowerCase();
 const lineCount=(text:any)=>text?String(text).replace(/\n$/,'').split('\n').length:0;
 if(tool==='edit'||tool==='multiedit'){
  const file=input.file_path||input.filePath||input.path;
  if(!file)return [];
  return [{path:basename(file),kind:'update',add:lineCount(input.new_string),del:lineCount(input.old_string)}];
 }
 if(tool==='write'){
  const file=input.file_path||input.filePath||input.path;
  if(!file)return [];
  return [{path:basename(file),kind:'add',add:lineCount(input.content),del:0}];
 }
 if(tool==='apply_patch'||tool==='file_change'){
  const changes=Array.isArray(input.changes)?input.changes:[];
  return changes.filter((change:any)=>change&&(change.path||change.file)).map((change:any)=>{
   const path=basename(change.path||change.file);
   const kind:any=['add','update','delete'].includes(change.kind)?change.kind:'update';
   const entry:any={path,kind};
   if(typeof change.diff==='string'&&change.diff){
    let add=0,del=0;
    for(const line of change.diff.split('\n')){
     if(line.startsWith('+++')||line.startsWith('---'))continue;
     if(line.startsWith('+'))add++;
     else if(line.startsWith('-'))del++;
    }
    entry.add=add;entry.del=del;
   }
   return entry;
  });
 }
 return [];
}

const groupNouns:Record<string,string>={
 运行:'运行命令',读取:'读取文件',编辑:'编辑文件',搜索:'搜索代码',浏览:'浏览网页',
 查看:'查看文件',生成图片:'生成图片',更新计划:'更新计划',调用工具:'调用工具',查看图片:'查看图片',
};

export function activityGroupSummary(steps:ActivityStep[],{active=false}:{active?:boolean}={}):string{
 const parts:string[]=[];
 for(const step of steps||[]){
  if(step.kind==='thinking'||step.kind==='error')continue;
  const {done}=activityFace(step);
  const verb=done.replace(/^已/,'');
  const noun=groupNouns[verb]||verb;
  if(!parts.includes(noun))parts.push(noun);
 }
 if(!parts.length)return active?'正在思考':'已思考';
 const text=parts.slice(0,3).join('、')+(parts.length>3?'等':'');
 return (active?'正在':'已')+text;
}

export function thoughtLine(text:string,streaming=false):string{
 const source=String(text||'');
 const headings=[...source.matchAll(/\*\*([^*\n]{2,80})\*\*/g)];
 if(headings.length)return headings[headings.length-1][1].trim();
 const lines=source.split('\n').map(line=>line.replace(/[*#`>]+/g,'').trim()).filter(Boolean);
 return (streaming?lines.at(-1):lines[0])||'';
}

export function formatElapsed(ms:number):string{
 const value=Math.max(0,Number(ms)||0);
 if(value<1000)return `${Math.round(value)}ms`;
 const seconds=Math.floor(value/1000);
 if(seconds<60)return `${seconds}s`;
 const minutes=Math.floor(seconds/60);
 const rest=seconds%60;
 return rest?`${minutes}m ${rest}s`:`${minutes}m`;
}
