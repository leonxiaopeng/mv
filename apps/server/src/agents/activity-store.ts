import type {ActivityEvent, ActivityEventInput} from '../../../../packages/shared/src/activity.ts';

export const OMITTED_NOTICE='部分执行记录超过保存上限，已省略。';
const MAX_ACTIVITY_TEXT=8000;
const MAX_TOOL_OUTPUT=2000;
const MAX_TOOL_INPUT=4000;
const MAX_OLD_TEXT=200;
const MAX_SCALAR_TEXT=2000;

function truncateInput(input:unknown):unknown{
 if(input===undefined)return undefined;
 let serialized:string;
 try{serialized=JSON.stringify(input)}catch{serialized=String(input)}
 if(serialized===undefined||serialized.length<=MAX_TOOL_INPUT)return input;
 return {truncated:true,text:serialized.slice(0,MAX_TOOL_INPUT-100)};
}

function cloneEvent(event:ActivityEventInput,at:number):ActivityEvent{
 const copy:any={...event,at};
 if(copy.kind==='tool'){
  if(copy.input!==undefined)copy.input=truncateInput(copy.input);
  if(typeof copy.detail==='string')copy.detail=copy.detail.slice(0,MAX_SCALAR_TEXT);
 }
 if(copy.kind==='toolDone'&&typeof copy.output==='string')copy.output=copy.output.slice(0,MAX_TOOL_OUTPUT);
 if(copy.kind==='toolOutput'&&typeof copy.text==='string')copy.text=copy.text.slice(0,MAX_TOOL_OUTPUT);
 if((copy.kind==='thinking'||copy.kind==='text')&&typeof copy.text==='string')copy.text=copy.text.slice(0,MAX_ACTIVITY_TEXT);
 if(copy.kind==='status'||copy.kind==='error')copy.text=String(copy.text||'').slice(0,MAX_SCALAR_TEXT);
 return copy;
}

/** Keep recent tool details; compact older ones and enforce a hard event cap.
 *  Returns a new array and never mutates the input. */
export function compactActivity(events:ActivityEvent[],{recentTools=20,maxEvents=300}:{recentTools?:number;maxEvents?:number}={}):ActivityEvent[]{
 const source=events||[];
 let cutoff=0;
 let seen=0;
 for(let i=source.length-1;i>=0;i--){
  if(source[i]?.kind==='tool'){
   seen++;
   if(seen>recentTools){cutoff=i+1;break}
  }
 }
 const out:ActivityEvent[]=[];
 for(let i=0;i<source.length;i++){
  const event=source[i];if(!event)continue;
  if(i<cutoff){
   if(event.kind==='toolOutput')continue;
   if(event.kind==='tool'){
    const {input:_input,detail:_detail,...rest}=event as any;
    out.push(rest);
    continue;
   }
   if(event.kind==='toolDone'){
    const {output:_output,...rest}=event as any;
    out.push(rest);
    continue;
   }
   if((event.kind==='thinking'||event.kind==='text')&&typeof (event as any).text==='string'&&(event as any).text.length>MAX_OLD_TEXT){
    out.push({...event,text:(event as any).text.slice(0,MAX_OLD_TEXT),truncated:true} as unknown as ActivityEvent);
    continue;
   }
  }
  out.push(event);
 }
 if(out.length<=maxEvents)return out;
 let trimmed=out;
 const dropCount=out.length-(maxEvents-1);
 const first=out[dropCount-1];
 trimmed=out.slice(dropCount);
 if(trimmed[0]?.kind==='status'&&trimmed[0]?.text===OMITTED_NOTICE)return trimmed.slice(0,maxEvents);
 const notice:ActivityEvent={kind:'status',at:first?.at??0,text:OMITTED_NOTICE};
 return [notice,...trimmed].slice(0,maxEvents);
}

export interface ActivitySinkOptions {intervalMs?:number;recentTools?:number;maxEvents?:number}
export interface ActivitySink {onEvent:(event:ActivityEventInput)=>void;flush:()=>void;finish:()=>void}

/** Collects normalized events onto `job`. Streaming deltas are merged into
 *  the previous event so persistence never grows per token; writes to the
 *  store are throttled and flushed by finish(). */
export function createActivitySink(job:any,persist:()=>void,{intervalMs=500,recentTools,maxEvents}:ActivitySinkOptions={}):ActivitySink{
 job.activity=[];
 job.activityRev=0;
 let timer:ReturnType<typeof setTimeout>|undefined;
 let dirty=false;
 const schedule=()=>{
  if(timer)return;
  timer=setTimeout(()=>{timer=undefined;flush()},intervalMs);
  timer.unref?.();
 };
 const flush=()=>{
  if(timer){clearTimeout(timer);timer=undefined}
  if(!dirty)return;
  dirty=false;
  try{persist()}catch{}
 };
 const push=(event:ActivityEvent)=>{
  const list=job.activity;
  const last=list[list.length-1];
  if(event.kind==='thinking'||event.kind==='text'){
   if(!event.full&&last&&last.kind===event.kind&&!last.full&&typeof last.text==='string'){
    last.text=(last.text+event.text).slice(0,MAX_ACTIVITY_TEXT);
    return;
   }
  }
  if(event.kind==='toolOutput'&&last&&last.kind==='toolOutput'&&last.id===event.id){
   last.text=(String(last.text||'')+event.text).slice(0,MAX_TOOL_OUTPUT);
   return;
  }
  list.push(event);
 };
 const onEvent=(input:ActivityEventInput)=>{
  if(!input||typeof input!=='object')return;
  const at=typeof (input as any).at==='number'?(input as any).at:Date.now();
  const event=cloneEvent(input,at);
  push(event);
  job.activity=compactActivity(job.activity,{...(recentTools!==undefined?{recentTools}:{}),...(maxEvents!==undefined?{maxEvents}:{})});
  job.activityRev=(job.activityRev||0)+1;
  dirty=true;
  schedule();
 };
 const finish=()=>{
  const list=job.activity||[];
  if(list.at(-1)?.kind!=='agentDone'){
   push({kind:'agentDone',at:Date.now()});
   job.activity=compactActivity(job.activity,{...(recentTools!==undefined?{recentTools}:{}),...(maxEvents!==undefined?{maxEvents}:{})});
   job.activityRev=(job.activityRev||0)+1;
  }
  dirty=true;
  flush();
 };
 return {onEvent,flush,finish};
}
