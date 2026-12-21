import {spawn} from 'node:child_process';
export function agentTimeoutMs(value=process.env.STUDIO_AGENT_TIMEOUT_MINUTES){
 const minutes=value===undefined||value.trim()===''?120:Number(value);
 if(!Number.isFinite(minutes)||minutes<=0||minutes>360)throw new Error('STUDIO_AGENT_TIMEOUT_MINUTES 必须大于 0 且不超过 360');
 return Math.round(minutes*60000);
}
export function renderStallMs(value=process.env.STUDIO_RENDER_STALL_MINUTES){
 const minutes=value===undefined||value.trim()===''?15:Number(value);
 if(!Number.isFinite(minutes)||minutes<=0||minutes>240)throw new Error('STUDIO_RENDER_STALL_MINUTES 必须大于 0 且不超过 240');
 return Math.round(minutes*60000);
}
export function agentStallMs(value=process.env.STUDIO_AGENT_STALL_MINUTES){
 const minutes=value===undefined||value.trim()===''?15:Number(value);
 if(!Number.isFinite(minutes)||minutes<=0||minutes>240)throw new Error('STUDIO_AGENT_STALL_MINUTES 必须大于 0 且不超过 240');
 return Math.round(minutes*60000);
}
export class ProcessTimeoutError extends Error {
 constructor(command:string,timeout:number,extra:string=''){super(`${command} 执行超时（${timeout/60000} 分钟）${extra}；已有工作文件已保留，可重试继续当前阶段。`);this.name='ProcessTimeoutError'}
}
export class ProcessStalledError extends Error {
 constructor(command:string,stall:number,extra:string=''){super(`${command} 无新进展超过 ${stall/60000} 分钟已中止${extra}；已产出的文件与渲染帧已保留，可重试继续。`);this.name='ProcessStalledError'}
}
type RunOptions={
 cwd?:string;signal?:AbortSignal;onLog?:(text:string)=>void;
 onLine?:(line:string)=>boolean|void;onSpawn?:(pid:number)=>void;
 onStdin?:(write:(chunk:string)=>void,end:(chunk?:string)=>void)=>void;
 timeout?:number;input?:string;env?:Record<string,string|undefined>;processGroup?:boolean;
 // A child that goes quiet for `stall` ms is considered hung. `progress` can
 // return a serializable snapshot (e.g. "630/1800 帧") included in the error
 // so the user sees exactly what was produced before the stop.
 stall?:number;progress?:(tail:string)=>string|undefined;
};
function cancellationError(){const error=new Error('用户取消任务');error.name='AbortError';return error}
function isBinaryPayload(value:string){
 if(value.length<12000)return false;
 const compact=value.replace(/\s/g,'');
 return /data:image\/[\w.+-]+;base64,/i.test(value)||/["'](?:data|base64)["']\s*:\s*["'][A-Za-z0-9+/=]{4000,}/i.test(value)||(compact.length>12000&&/^[A-Za-z0-9+/=]+$/.test(compact));
}
export function run(command,args,{cwd,signal,onLog=()=>{},onLine,onSpawn,onStdin,timeout=1800000,input,env,processGroup=false,stall,progress}:RunOptions={}){
 return new Promise<string>((resolve,reject)=>{
  if(signal?.aborted){reject(cancellationError());return}
  // Do not use spawn's AbortSignal directly: Node emits AbortError as
  // soon as SIGTERM is sent, before the old writer has actually closed.
  const group=processGroup&&process.platform!=='win32';
  const p=spawn(command,args,{cwd,detached:group,stdio:['pipe','pipe','pipe'],env:env?{...process.env,...env}:undefined});
  let tail='',stopped=false,expired=false,cancelled=false,stalled=false;
  let processError:Error|undefined,killer:ReturnType<typeof setTimeout>|undefined,stallTimer:ReturnType<typeof setTimeout>|undefined;
  const buffers=new Map<any,string>();
  const snapshot=()=>{try{const value=progress?.(tail);return value?`（${value}）`:''}catch{return ''}};
  const sendSignal=(name:NodeJS.Signals)=>{
   if(group&&p.pid){try{process.kill(-p.pid,name);return}catch{}}
   p.kill(name);
  };
  const terminate=()=>{
   if(killer)return;
   sendSignal('SIGTERM');
   killer=setTimeout(()=>sendSignal('SIGKILL'),5000);
  };
  const abort=()=>{cancelled=true;terminate()};
  const touch=()=>{
   if(!stall)return;
   if(stallTimer)clearTimeout(stallTimer);
   stallTimer=setTimeout(()=>{
    stalled=true;
    onLog(`\n[执行器] ${stall/60000} 分钟没有新输出或新进展，判定挂起，正在结束进程${snapshot()}。\n`);
    terminate();
   },stall);
  };
  const feed=(stream:any,b:Buffer)=>{
   const previous=(buffers.get(stream)||'')+b.toString();
   const lines=previous.split('\n');
   buffers.set(stream,lines.pop()||'');
   for(const line of lines)if(onLine?.(line)===true&&!stopped&&!stalled){stopped=true;terminate()}
  };
  const timer=setTimeout(()=>{
   expired=true;
   onLog(`\n[执行器] 已达到 ${timeout/60000} 分钟运行时限，正在结束进程${snapshot()}。\n`);
   terminate();
  },timeout);
  touch();
  for(const stream of [p.stdout,p.stderr])stream.on('data',b=>{const text=b.toString();if(!isBinaryPayload(text))touch();tail=(tail+b).slice(-12000);onLog(text);feed(stream,b)});
  p.on('error',error=>{processError=error});
  p.stdin.on('error',(error:NodeJS.ErrnoException)=>{if(error.code!=='EPIPE'){processError=error;terminate()}});
  p.on('close',(code,exitSignal)=>{
   if(group&&(cancelled||expired||stalled||stopped||processError))sendSignal('SIGKILL');
   clearTimeout(timer);clearTimeout(stallTimer);clearTimeout(killer);signal?.removeEventListener('abort',abort);
   for(const value of buffers.values())if(value)onLine?.(value);
   if(cancelled)reject(cancellationError());
   else if(expired)reject(new ProcessTimeoutError(command,timeout,snapshot()));
   else if(stalled)reject(new ProcessStalledError(command,stall||0,snapshot()));
   else if(processError)reject(processError);
   else if(stopped||code===0)resolve(tail);
   else reject(new Error(`${command} 退出 ${code??exitSignal}${snapshot()}: ${tail.slice(-1800)}`));
  });
  signal?.addEventListener('abort',abort,{once:true});
  try{if(p.pid)onSpawn?.(p.pid)}
  catch(error){processError=error instanceof Error?error:new Error(String(error));terminate()}
  if(signal?.aborted)abort();
  if(onStdin)onStdin(chunk=>{if(!p.stdin.destroyed)p.stdin.write(chunk)},chunk=>{if(!p.stdin.destroyed)p.stdin.end(chunk)});
  else p.stdin.end(input);
 });
}
