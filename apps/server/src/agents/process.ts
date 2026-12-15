import {spawn} from 'node:child_process';
export function run(command,args,{cwd,signal,onLog=()=>{},timeout=1800000,input,env}: {cwd?:string;signal?:AbortSignal;onLog?:(text:string)=>void;timeout?:number;input?:string;env?:Record<string,string|undefined>}={}){return new Promise<string>((resolve,reject)=>{
 const p=spawn(command,args,{cwd,signal,stdio:['pipe','pipe','pipe'],env:env?{...process.env,...env}:undefined});let tail='';
 const timer=setTimeout(()=>p.kill('SIGTERM'),timeout);let expired=false;
 const killer=setTimeout(()=>{expired=true;p.kill('SIGKILL')},timeout+5000);
 for(const stream of [p.stdout,p.stderr])stream.on('data',b=>{tail=(tail+b).slice(-12000);onLog(b.toString())});
 p.on('error',e=>{clearTimeout(timer);clearTimeout(killer);reject(e)});
 p.on('close',code=>{clearTimeout(timer);clearTimeout(killer);code===0&&!expired?resolve(tail):reject(new Error(`${command} 退出 ${code}: ${tail.slice(-1800)}`))});p.stdin.end(input);
})}
