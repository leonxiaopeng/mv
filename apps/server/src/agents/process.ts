import {spawn} from 'node:child_process';
type RunOptions={cwd?:string;signal?:AbortSignal;onLog?:(text:string)=>void;onLine?:(line:string)=>boolean|void;timeout?:number;input?:string;env?:Record<string,string|undefined>};
export function run(command,args,{cwd,signal,onLog=()=>{},onLine,timeout=1800000,input,env}:RunOptions={}){return new Promise<string>((resolve,reject)=>{
 const p=spawn(command,args,{cwd,signal,stdio:['pipe','pipe','pipe'],env:env?{...process.env,...env}:undefined});let tail='';let stopped=false;const buffers=new Map<any,string>();
 const feed=(stream:any,b:Buffer)=>{const previous=(buffers.get(stream)||'')+b.toString();const lines=previous.split('\n');buffers.set(stream,lines.pop()||'');for(const line of lines){if(onLine?.(line)===true&&!stopped){stopped=true;p.kill('SIGTERM')}}};
 const timer=setTimeout(()=>p.kill('SIGTERM'),timeout);let expired=false;const killer=setTimeout(()=>{expired=true;p.kill('SIGKILL')},timeout+5000);
 for(const stream of [p.stdout,p.stderr])stream.on('data',b=>{tail=(tail+b).slice(-12000);onLog(b.toString());feed(stream,b)});
 p.on('error',e=>{clearTimeout(timer);clearTimeout(killer);reject(e)});
 p.on('close',code=>{clearTimeout(timer);clearTimeout(killer);for(const value of buffers.values())if(value)onLine?.(value);if(stopped)resolve(tail);else if(code===0&&!expired)resolve(tail);else reject(new Error(`${command} 退出 ${code}: ${tail.slice(-1800)}`))});p.stdin.end(input);
})}
