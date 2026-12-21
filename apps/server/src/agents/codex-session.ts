import {randomUUID} from 'node:crypto';
import {mkdirSync,readdirSync,readFileSync,writeFileSync,unlinkSync} from 'node:fs';
import {readdir} from 'node:fs/promises';
import path from 'node:path';
import {runtimePath} from '../workflow/context.ts';

export const codexWorkspaceHome=(cwd:string)=>runtimePath(cwd,'codex-state');

export async function localCodexSession(home:string,sessionId:unknown){
 if(typeof sessionId!=='string'||!/^[-\w]{8,100}$/.test(sessionId))return undefined;
 for(const directory of ['sessions','archived_sessions']){
  const files=await readdir(path.join(home,directory),{recursive:true}).catch(()=>[] as string[]);
  if(files.some(file=>path.basename(file).endsWith(`-${sessionId}.jsonl`)||path.basename(file)===`${sessionId}.jsonl`))return sessionId;
 }
 return undefined;
}

function processAlive(pid:unknown){
 if(typeof pid!=='number'||!Number.isInteger(pid)||pid<=0)return false;
 try{process.kill(pid,0);return true}catch(error:any){return error.code!=='ESRCH'}
}

// Create a uniquely owned, visible lease before checking for competitors. If
// a controller dies, the recorded CLI PID still prevents a second writer.
// Unique records also avoid deleting another process's newly acquired lock.
export function acquireCodexLease(cwd:string){
 const directory=runtimePath(cwd,'codex-leases');
 mkdirSync(directory,{recursive:true});
 const name=`${process.pid}-${randomUUID()}.json`;
 const file=path.join(directory,name);
 let childPid:number|undefined;
 const save=()=>writeFileSync(file,JSON.stringify({ownerPid:process.pid,childPid}));
 writeFileSync(file,JSON.stringify({ownerPid:process.pid}),{flag:'wx'});
 const release=()=>{try{unlinkSync(file)}catch(error:any){if(error.code!=='ENOENT')throw error}};
 try{
  for(const entry of readdirSync(directory)){
   const match=entry.match(/^(\d+)-[a-f0-9-]{36}\.json$/i);
   if(entry===name||!match)continue;
   const otherFile=path.join(directory,entry);
   let record:any;
   try{record=JSON.parse(readFileSync(otherFile,'utf8'))}catch(error:any){
    if(error.code==='ENOENT')continue;
    // A competing process may still be writing its initial lease.
    if(processAlive(Number(match[1])))throw new Error('当前工作目录已有 Codex 执行器启动，请等待上一轮退出后再试。');
   }
   if(processAlive(Number(match[1]))||processAlive(record?.childPid)){
    throw new Error('当前工作目录仍有 Codex 会话运行，请等待上一轮关闭后再继续，防止会话和源码写入冲突。');
   }
   try{unlinkSync(otherFile)}catch(error:any){if(error.code!=='ENOENT')throw error}
  }
 }catch(error){release();throw error}
 return {attach(pid:number){childPid=pid;save()},release};
}

export function isCodexWriterConflict(error:unknown){
 const message=error instanceof Error?error.message:String(error);
 return /thread-store conflict|thread\/resume/i.test(message)&&/already has an active writer/i.test(message);
}

// Only a failed resume before the first turn can be repeated. A failed
// attempt that already started executing, a cancellation, or any other error
// returns to the normal task recovery path.
export async function recoverCodexResume<T>(sessionId:string|undefined,attempt:(resumeId:string|undefined,markStarted:()=>void)=>Promise<T>,onLog:(line:string)=>void,signal?:AbortSignal){
 let started=false;
 try{return await attempt(sessionId,()=>{started=true})}
 catch(error){
  if(!sessionId||started||signal?.aborted||!isCodexWriterConflict(error))throw error;
  onLog('\n[Codex] 原会话恢复时遇到写入冲突。保留现有工程与用户回答，创建独立新会话继续当前阶段（仅自动尝试一次）。\n');
  return attempt(undefined,()=>{});
 }
}
