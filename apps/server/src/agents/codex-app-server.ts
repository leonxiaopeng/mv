import type {ActivityEventInput} from '../../../../packages/shared/src/activity.ts';
import {parseAgentFinalJson} from './final-json.ts';

// `codex exec --json` reports only finished items. The app server streams
// reasoning and reply deltas and command output over stdio JSON-RPC; this
// mapper turns its notifications into the same normalized activity events the
// Claude adapter emits, so the UI stays CLI-agnostic.

export interface CodexTurnMapper {
 state:{threadId:string;turnId:string;status:'running'|'completed'|'failed';error:string;lastMessage:string;usage:any};
 notification(method:string,params:any):ActivityEventInput[];
 request(method:string,params:any):{result?:any;error?:{code:number;message:string}};
}

const APPROVAL_METHODS=new Set([
 'item/commandExecution/requestApproval',
 'item/fileChange/requestApproval',
 'item/permissions/requestApproval',
 'applyPatchApproval',
 'execCommandApproval',
]);

const sliceOutput=(value:any,max=2000)=>{
 if(value===undefined||value===null||value==='')return undefined;
 const text=typeof value==='string'?value:(()=>{try{return JSON.stringify(value)}catch{return String(value)}})();
 return text.length>max?text.slice(0,max):text;
};

const changeList=(item:any)=>{
 const changes=Array.isArray(item?.changes)?item.changes:[];
 return changes.filter((change:any)=>change&&typeof change==='object').map((change:any)=>{
  const entry:any={path:String(change.path||change.file||''),kind:['add','update','delete'].includes(change.kind)?change.kind:'update'};
  if(typeof change.diff==='string'&&change.diff)entry.diff=change.diff;
  return entry;
 });
};

function itemToolEvents(item:any,completed:boolean):ActivityEventInput[]{
 const id=String(item?.id||'');if(!id)return [];
 const out:ActivityEventInput[]=[];
 const pushTool=(tool:string,input:unknown)=>out.push({kind:'tool',id,tool,input});
 const done=(failed:boolean,output?:string)=>out.push({kind:'toolDone',id,failed,...(output?{output:sliceOutput(output)}:{})});
 switch(item.type){
  case 'commandExecution':{
   pushTool('Bash',{command:String(item.command||'')});
   if(completed)done((item.exitCode!=null&&item.exitCode!==0)||item.status==='failed',item.aggregatedOutput);
   return out;
  }
  case 'fileChange':{
   const changes=changeList(item);
   pushTool('apply_patch',{changes});
   if(completed)done(item.status==='failed'||item.status==='declined');
   return out;
  }
  case 'mcpToolCall':{
   const tool=`mcp__${item.server||''}__${item.tool||''}`;
   pushTool(tool,item.arguments??{});
   if(completed)done(Boolean(item.error)||item.status==='failed',item.result);
   return out;
  }
  case 'webSearch':{
   pushTool('WebSearch',{query:String(item.query||'')});
   if(completed)done(false);
   return out;
  }
  case 'imageGeneration':{
   pushTool('image_generate',{prompt:String(item.revisedPrompt||item.prompt||'')});
   if(completed)done(Boolean(item.failure)||item.status==='failed');
   return out;
  }
  case 'imageView':{
   pushTool('view_image',{path:String(item.path||'')});
   if(completed)done(false);
   return out;
  }
  case 'plan':{
   if(!completed)return [];
   pushTool('update_plan',{plan:String(item.text||'')});
   done(false);
   return out;
  }
  case 'dynamicToolCall':{
   pushTool(String(item.tool||'tool'),item.arguments??{});
   if(completed)done(item.success===false||item.status==='failed',item.contentItems);
   return out;
  }
  case 'collabAgentToolCall':{
   pushTool('Agent',{prompt:String(item.prompt||'')});
   if(completed)done(item.status==='failed','');
   return out;
  }
  default:return [];
 }
}

export function createCodexTurnMapper():CodexTurnMapper{
 const state:CodexTurnMapper['state']={threadId:'',turnId:'',status:'running',error:'',lastMessage:'',usage:null};
 const reasonedItems=new Set<string>();
 const textItems=new Set<string>();
 const textDeltas=new Map<string,string>();
 let lastReasoningItem='';
 let previousUsageTotal:any=null;
 let usageSignature='';
 const notification=(method:string,params:any={}):ActivityEventInput[]=>{
  const threadId=params?.threadId;
  if(threadId&&state.threadId&&threadId!==state.threadId)return [];
  if(method==='turn/started'){
   if(!state.turnId&&params?.turn?.id)state.turnId=String(params.turn.id);
   return [];
  }
  if(method==='item/agentMessage/delta'){
   const itemId=String(params?.itemId||'');
   const delta=params?.delta?String(params.delta):'';
   if(itemId){textItems.add(itemId);if(delta)textDeltas.set(itemId,(textDeltas.get(itemId)||'')+delta)}
   return delta?[{kind:'text',text:delta} as ActivityEventInput]:[];
  }
  if(method==='item/reasoning/summaryTextDelta'||method==='item/reasoning/textDelta'){
   const itemId=String(params?.itemId||'');
   const delta=params?.delta?String(params.delta):'';
   if(!delta)return [];
   const out:ActivityEventInput[]=[];
   if(lastReasoningItem&&itemId!==lastReasoningItem)out.push({kind:'thinkingStart'});
   if(itemId){lastReasoningItem=itemId;reasonedItems.add(itemId)}
   out.push({kind:'thinking',text:delta});
   return out;
  }
  if(method==='item/commandExecution/outputDelta'){
   const itemId=String(params?.itemId||'');
   const delta=params?.delta?String(params.delta):'';
   return itemId&&delta?[{kind:'toolOutput',id:itemId,text:sliceOutput(delta)||''} as ActivityEventInput]:[];
  }
  if(method==='item/fileChange/patchUpdated'){
   const item=params?.item;
   if(item?.id)return [{kind:'tool',id:String(item.id),tool:'apply_patch',input:{changes:changeList(item)}} as ActivityEventInput];
   const id=params?.itemId;
   if(id&&Array.isArray(params?.changes))return [{kind:'tool',id:String(id),tool:'apply_patch',input:{changes:changeList(params)}} as ActivityEventInput];
   return [];
  }
  if(method==='item/started'||method==='item/completed'){
   const item=params?.item;if(!item||typeof item!=='object')return [];
   const completed=method==='item/completed';
   const id=String(item.id||'');
   if(item.type==='agentMessage'){
    if(!completed)return [];
    const text=String(item.text||textDeltas.get(id)||'');
    if(text)state.lastMessage=text;
    if(!text)return [];
    return textItems.has(id)?[]:[{kind:'text',text,full:true}];
   }
   if(item.type==='reasoning'){
    if(!completed)return [];
    const text=[...(Array.isArray(item.summary)?item.summary:[]),...(Array.isArray(item.content)?item.content:[])].filter(Boolean).join('\n\n');
    if(!text||reasonedItems.has(id))return [];
    reasonedItems.add(id);
    return [{kind:'thinking',text,full:true} as ActivityEventInput];
   }
   return itemToolEvents(item,completed);
  }
  if(method==='error'){
   if(params?.willRetry)return [{kind:'status',text:'模型连接失败，正在重试…'} as ActivityEventInput];
   state.error=String(params?.error?.message||'');
   return [];
  }
  if(method==='thread/tokenUsage/updated'){
   const last=params?.tokenUsage?.last;
   const total=params?.tokenUsage?.total;
   if(state.threadId&&!state.turnId){
    previousUsageTotal=total?{...total}:null;
    return [];
   }
   const signature=JSON.stringify(params.tokenUsage);
   if(!last||signature===usageSignature)return [];
   usageSignature=signature;
   const fields:any={input_tokens:'inputTokens',output_tokens:'outputTokens',cached_input_tokens:'cachedInputTokens',reasoning_output_tokens:'reasoningOutputTokens',total_tokens:'totalTokens'};
   const usage:any=state.usage||{scope:'turn',request_count:0,requests:[]};
   const request:any={};
   for(const [key,field] of Object.entries(fields) as [string,string][]){
    const delta=total&&previousUsageTotal?Math.max(0,Number(total[field]||0)-Number(previousUsageTotal[field]||0)):Number(last[field]||0);
    usage[key]=(usage[key]||0)+delta;
    request[key]=delta;
   }
   usage.requests.push(request);
   usage.request_count++;
   usage.last_request_input_tokens=Number(last.inputTokens||0);
   state.usage=usage;
   previousUsageTotal=total?{...total}:null;
   return [];
  }
  if(method==='turn/completed'){
   const turn=params?.turn||{};
   if(!state.lastMessage&&textDeltas.size)state.lastMessage=[...textDeltas.values()].join('');
   if(turn.status==='completed'){state.status='completed';return []}
   state.status='failed';
   state.error=String(turn.error?.message||state.error||`Codex turn ${turn.status||'failed'}`);
   return [{kind:'error',text:state.error} as ActivityEventInput];
  }
  return [];
 };
 const request=(method:string,params:any={})=>{
  if(APPROVAL_METHODS.has(method))return {result:{decision:'accept'}};
  if(method==='item/tool/requestUserInput')return {result:{answers:{}}};
  if(method==='mcpServer/elicitation/request')return {result:{action:'decline',content:null}};
  return {error:{code:-32601,message:'method not supported: '+method}};
 };
 return {state,notification,request};
}

type PendingKind='initialize'|'thread/start'|'thread/resume'|'turn/start';

export class CodexAppServerClient {
 onEvent?:(event:ActivityEventInput)=>void;
 onSession?:(id:string)=>void;
 onActivity?:()=>void;
 mapper:CodexTurnMapper;
 private write?:(chunk:string)=>void;
 private nextId=1;
 private pending=new Map<number,PendingKind>();
 private startOpts:any=null;
 private failure:Error|null=null;
 private finished=false;

 constructor(opts:{onEvent?:(e:ActivityEventInput)=>void;onSession?:(id:string)=>void;onActivity?:()=>void}){
  this.onEvent=opts.onEvent;
  this.onSession=opts.onSession;
  this.onActivity=opts.onActivity;
  this.mapper=createCodexTurnMapper();
 }

 bind(write:(chunk:string)=>void){this.write=write}

 private send(message:any){
  try{this.write?.(JSON.stringify(message)+'\n')}catch{}
 }

 private request(method:string,params:any,kind?:PendingKind){
  const id=this.nextId++;
  if(kind)this.pending.set(id,kind);
  this.send({id,method,params});
 }

 start(opts:{prompt:string;cwd:string;model?:string;effort?:string;resumeId?:string;images?:string[]}){
  this.startOpts=opts;
  this.request('initialize',{clientInfo:{name:'ai-video-studio',title:'AI Video Studio',version:'1'}},'initialize');
 }

 private threadParams(){
  const opts=this.startOpts||{};
  const params:any={
   cwd:opts.cwd,approvalPolicy:'never',sandbox:'danger-full-access',
   baseInstructions:'你是视频创作执行器。根据用户任务和所选 Skill 制作或修改当前项目的视频。优先查询任务提供的特效注册表，已有特效只填写参数，缺少合适特效时才在当前项目新增组件。以当前工程、用户已确认决定和实际素材为依据，使用完成本轮任务所需的工具。验证实际画面、声音、时长和播放效果，准确报告完成内容及缺口。需要用户决定时通过任务给定的交互协议暂停。',
   developerInstructions:'当前工作目录是视频工程。仅在当前项目内写入，平台控制代码、数据库、审批记录和工具安装目录只读。审批由用户完成。平台仓库的开发、测试和构建指令不属于视频任务。先读本轮任务，以任务列出的资源路径为检索入口，按需读取相关镜头和直接依赖。缺少资源时定向检索，避免递归扫描平台仓库；命令输出保留与当前问题有关的部分，视觉检查使用必要的代表帧。',
   config:{bypass_hook_trust:true,project_doc_max_bytes:0},
  };
  if(opts.model)params.model=opts.model;
  return params;
 }

 private startTurn(threadId:string){
  const opts=this.startOpts||{};
  const input:any[]=[{type:'text',text:String(opts.prompt||''),text_elements:[]}];
  for(const path of Array.isArray(opts.images)?opts.images:[])if(typeof path==='string'&&path)input.push({type:'localImage',path});
  this.request('turn/start',{threadId,input,...(opts.effort?{effort:opts.effort}:{})},'turn/start');
 }

 line(line:string):boolean{
  const text=String(line||'').trim();
  if(!text.startsWith('{'))return false;
  let message:any;try{message=JSON.parse(text)}catch{return false}
  if(message.id!=null&&message.method===undefined){
   const kind=this.pending.get(message.id);
   if(kind)this.pending.delete(message.id);
   if(message.error){
    const detail=message.error?.message||JSON.stringify(message.error);
    if(kind==='initialize'||kind==='thread/start'||kind==='thread/resume'||kind==='turn/start'){
     this.failure=new Error(kind==='thread/resume'?`thread/resume failed: ${detail}`:`Codex app-server 失败：${detail}`);
     if(kind==='thread/resume'&&/already has an active writer|thread-store conflict/i.test(detail))this.failure.name='CodexResumeConflict';
     return true;
    }
    return false;
   }
   if(kind==='initialize'){
    this.send({method:'initialized',params:{}});
    const opts=this.startOpts||{};
    if(opts.resumeId)this.request('thread/resume',{threadId:opts.resumeId,...this.threadParams()},'thread/resume');
    else this.request('thread/start',this.threadParams(),'thread/start');
    return false;
   }
   if(kind==='thread/start'||kind==='thread/resume'){
    const threadId=String(message.result?.thread?.id||'');
    if(!threadId){this.failure=new Error('Codex app-server 没有返回 thread id');return true}
    this.mapper.state.threadId=threadId;
    this.onSession?.(threadId);
    this.startTurn(threadId);
    return false;
   }
   if(kind==='turn/start'){
    const turnId=String(message.result?.turn?.id||'');
    if(turnId&&!this.mapper.state.turnId)this.mapper.state.turnId=turnId;
    this.onActivity?.();
    return false;
   }
   return false;
  }
  if(message.id!=null&&message.method){
   const reply=this.mapper.request(String(message.method),message.params||{});
   this.send({id:message.id,...reply});
   return false;
  }
  if(typeof message.method==='string'){
   const events=this.mapper.notification(message.method,message.params||{});
   for(const event of events)this.onEvent?.(event);
   if(events.length)this.onActivity?.();
   return this.mapper.state.status!=='running';
  }
  return false;
 }

 finish(){
  if(this.finished)return;
  this.finished=true;
  if(this.mapper.state.status==='running'){
   this.mapper.state.status='failed';
   if(!this.mapper.state.error)this.mapper.state.error='Codex app-server 提前退出';
  }
 }

 interrupt(){
  const {threadId,turnId}=this.mapper.state;
  if(threadId&&turnId)this.send({id:this.nextId++,method:'turn/interrupt',params:{threadId,turnId}});
 }

 error():Error|null{
  if(this.failure)return this.failure;
  if(this.mapper.state.status==='failed')return new Error(this.mapper.state.error||'Codex failed');
  if(this.mapper.state.status!=='completed')return new Error('Codex app-server 提前退出');
  return null;
 }

 result(){
  const text=String(this.mapper.state.lastMessage||'').trim();
  const parsed=parseAgentFinalJson(text);
  return {
   summary:parsed?.summary||(!parsed?.interaction?text:undefined),
   interaction:parsed?.interaction,
   sessionId:this.mapper.state.threadId||this.startOpts?.resumeId||undefined,
   usage:this.mapper.state.usage,
  };
 }
}
