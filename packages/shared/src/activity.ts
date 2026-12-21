// Normalized execution-trace events shared by the server adapters and the web
// activity view. CLI-specific shapes are translated by the adapters; nothing
// downstream needs to know which CLI produced them.

export type ActivityEventInput =
 | {kind:'status';text:string}
 | {kind:'error';text:string}
 | {kind:'thinkingStart'}
 | {kind:'thinking';text:string;full?:boolean}
 | {kind:'text';text:string;full?:boolean}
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
    } else if(steps.some(step=>step.kind===kind&&(step.text||'').includes(text.trim())&&text.trim())){
     return;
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
