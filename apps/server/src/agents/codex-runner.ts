import {access,readFile,writeFile,realpath,copyFile,mkdir,rm} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import {run} from './process.ts';
import {acquireCodexLease,codexWorkspaceHome,localCodexSession,recoverCodexResume} from './codex-session.ts';
import {assert} from '../../../../packages/shared/src/contracts.ts';
import {sandboxProfile,toolEnvironment,toolCacheEnvironment} from './sandbox.ts';
import {runtimePath,ensureRuntimeDir} from '../workflow/context.ts';
import {interactionProtocol} from '../skills/shared-tools.ts';
import {CodexAppServerClient} from './codex-app-server.ts';
export function codexSandboxProfile({cwd,codexHome,controllerPort=Number(process.env.PORT||5173)}:{cwd:string;codexHome:string;controllerPort?:number}){
 return sandboxProfile({cwd,writable:[codexHome],controllerPort});
}
// Preserve user-selected model and tool capabilities in an isolated CLI home.
// The outer OS sandbox remains responsible for the project write boundary.
// Personal skills, plugin caches and git marketplaces are never copied or
// linked into the task home; project Skills come from the registry via prompt
// paths and readDirs.
export function minimalCodexConfig(source:string){
 const keepTop=new Set(['model','model_provider','model_reasoning_effort','model_reasoning_summary','model_verbosity','profile','service_tier','disable_response_storage','web_search','model_context_window','model_auto_compact_token_limit']);
 const keepSection=/^\[\[?(model_providers|profiles|mcp_servers|shell_environment_policy|features|tools)(\.|\])/;
 const out:string[]=[];
 let section='';
 for(const line of source.replace(/\r\n?/g,'\n').split('\n')){
  const header=line.match(/^\s*(\[\[?[^\]]+\]\]?)\s*$/);
  if(header){
   section=header[1];
   if(keepSection.test(section))out.push(line);
   continue;
  }
  if(section===''){
   const key=line.match(/^\s*([A-Za-z0-9_.-]+)\s*=/);
   if(key&&keepTop.has(key[1]))out.push(line);
   else if(!line.trim()&&out.length&&out.at(-1)!=='')out.push('');
   continue;
  }
  if(keepSection.test(section))out.push(line);
 }
 return out.join('\n').trim()+'\n';
}
// MCPs inherit the task environment unless their user config embeds an
// explicit CODEX_HOME, which would send their writes back to the desktop home.
function supportsExternalNodeReplSandbox(command:string){
 if(path.basename(command)!=='node_repl')return false;
 try{return execFileSync(command,['--help'],{encoding:'utf8',timeout:2000}).includes('--disable-sandbox')}
 catch{return false}
}

export function isolatedMcpHome(source:string,target:string,supportsExternalSandbox=supportsExternalNodeReplSandbox){
 return source.split(/(?=^\[[^\r\n]+\]\s*$)/m).map(section=>{
  if(/^\[mcp_servers\..+\.env\]/.test(section)){
   return section.replace(/^CODEX_HOME\s*=.*$/m,'CODEX_HOME = '+JSON.stringify(target));
  }
  if(!/^\[mcp_servers\.[^\]]+\]/.test(section))return section;
  const command=section.match(/^command\s*=\s*"([^"]+)"/m)?.[1];
  if(!command||!supportsExternalSandbox(command)||section.includes('"--disable-sandbox"'))return section;
  // Node REPL supports externally sandboxed execution explicitly. Without
  // this flag it tries to apply a second macOS Seatbelt profile and exits.
  if(/^args\s*=\s*\[/m.test(section))return section.replace(/^(args\s*=\s*\[)/m,'$1"--disable-sandbox", ');
  return section.trimEnd()+'\nargs = ["--disable-sandbox"]\n\n';
 }).join('');
}
export function codexTopLevelString(source:string,key:string){
 let section='';
 for(const line of source.replace(/\r\n?/g,'\n').split('\n')){
  const header=line.match(/^\s*(\[\[?[^\]]+\]\]?)\s*$/);
  if(header){section=header[1];continue}
  if(section!=='')continue;
  const match=line.match(new RegExp('^\\s*'+key+'\\s*=\\s*"([^"]*)"'));
  if(match)return match[1].trim();
 }
 return null;
}
export async function readCodexDefaultModel(realHome=path.join(os.homedir(),'.codex')){
 try{
  const source=await readFile(path.join(realHome,'config.toml'),'utf8');
  const model=codexTopLevelString(source,'model');
  if(model)return {model,source:'~/.codex/config.toml'};
 }catch{}
 try{
  const cache=JSON.parse(await readFile(path.join(realHome,'models_cache.json'),'utf8'));
  const slug=typeof cache?.default_model==='string'?cache.default_model:typeof cache?.model==='string'?cache.model:null;
  if(slug)return {model:slug,source:'Codex CLI 默认模型'};
 }catch{}
 return {model:null,source:'cli-default'};
}
export async function prepareCodexHome(realHome:string,target:string,onLog?:(line:string)=>void){
 await mkdir(target,{recursive:true});
 await mkdir(path.join(target,'tmp'),{recursive:true});
 try{await copyFile(path.join(realHome,'auth.json'),path.join(target,'auth.json'))}catch{}
 try{
  const source=await readFile(path.join(realHome,'config.toml'),'utf8');
  await writeFile(path.join(target,'config.toml'),isolatedMcpHome(minimalCodexConfig(source),target));
 }catch{}
 // Never leave host skill/plugin mirrors behind in the isolated home.
 for(const name of ['skills','plugins'])await rm(path.join(target,name),{recursive:true,force:true}).catch(()=>{});
 return target;
}
export class CodexAdapter {
 id='codex';
 async check(){
  if(process.env.CODEX_SANDBOX_NETWORK_DISABLED==='1')throw new Error('当前服务继承了 Codex 的禁网沙箱（CODEX_SANDBOX_NETWORK_DISABLED=1），无法连接模型。请在普通终端中启动 npm run dev，再重试任务。');
  await run('codex',['--version'],{timeout:10000});await access('/usr/bin/sandbox-exec');const model=await readCodexDefaultModel();return {id:this.id,available:true,defaultModel:model.model,defaultModelSource:model.source};
 }
 async execute(task,ctx){
 await this.check();
 const controllerPort=Number(process.env.PORT||5173);
 assert(Number.isInteger(controllerPort)&&controllerPort>0&&controllerPort<=65535,'无效工作台端口');
 const workDir=await realpath(ctx.cwd);
 // Every stage now shares the project's work directory. Hold the lease
 // through the CLI's actual close event so two writers never share state.
 const lease=acquireCodexLease(workDir);
 try{
 const codexHome=await prepareCodexHome(path.join(os.homedir(),'.codex'),codexWorkspaceHome(workDir),ctx.onLog);
 // The OS-level task sandbox is authoritative. A nested Codex sandbox on
 // macOS cannot start sandboxed shell/Node tools inside it.
 const taskTmp=path.join(workDir,'.studio-tmp'),taskHome=path.join(workDir,'.studio-home');
 const cacheEnv=toolCacheEnvironment(workDir);
 await mkdir(taskTmp,{recursive:true});await mkdir(taskHome,{recursive:true});await mkdir(cacheEnv.XDG_CACHE_HOME,{recursive:true});
 const profile=codexSandboxProfile({cwd:workDir,codexHome,controllerPort});
 await ensureRuntimeDir(ctx.cwd);
 const isolationFile=runtimePath(ctx.cwd,'isolation.sb');
 await writeFile(isolationFile,profile);
 const resumeId=await localCodexSession(codexHome,task.sessionId);
 if(task.sessionId&&!resumeId)ctx.onLog('\n[Codex] 原会话不在当前项目的独立运行目录，将从已有工程和对话记录继续。\n');
 const attempt=async(resume:string|undefined,markStarted:()=>void)=>{
  let sessionId=resume,lastSaved:string|undefined;
  const client=new CodexAppServerClient({
   onEvent:event=>ctx.onEvent?.(event),
   onSession:id=>{sessionId=id;if(sessionId!==lastSaved){lastSaved=sessionId;ctx.onSession?.(sessionId)}},
   onActivity:()=>markStarted(),
  });
  const recoveryNote=!resume&&task.sessionId?'\n此前运行过当前项目：已有工程文件与用户已回答的问题可在工作目录及上下文中查看。':'';
  const prompt=!resume&&task.sessionId&&ctx.fallbackPrompt?await ctx.fallbackPrompt():ctx.prompt;
  const onAbort=()=>client.interrupt();
  ctx.signal?.addEventListener('abort',onAbort,{once:true});
  try{
   await run('/usr/bin/sandbox-exec',['-f',isolationFile,'codex','app-server','--stdio'],{
    ...ctx,onSpawn:pid=>lease.attach(pid),processGroup:true,
    onStdin:(write)=>{
     client.bind(write);
     client.start({prompt:prompt+(prompt.includes(interactionProtocol)?'': '\n'+interactionProtocol)+recoveryNote,cwd:ctx.cwd,model:task.model,effort:task.effort||undefined,resumeId:resume,images:Array.isArray(task.images)?task.images:[]});
    },
    onLine:line=>client.line(line)?true:false,
    env:{...process.env,CODEX_HOME:codexHome,TMPDIR:taskTmp,TMP:taskTmp,TEMP:taskTmp,CFFIXED_USER_HOME:taskHome,XDG_CACHE_HOME:cacheEnv.XDG_CACHE_HOME,EARSHOT_HOME:cacheEnv.EARSHOT_HOME,XDG_CONFIG_HOME:path.join(taskHome,'.config'),...toolEnvironment()},
   });
  }catch(error:any){
   // Any failure (timeout, API 502, sandbox exit, module error) keeps the
   // session so retry resumes the same conversation instead of starting over.
   if(sessionId||client.result().sessionId)Object.assign(error,{sessionId:sessionId||client.result().sessionId,usage:client.result().usage});
   throw error;
  }finally{ctx.signal?.removeEventListener('abort',onAbort)}
  client.finish();
  const failure=client.error();
  if(failure){
   if(failure.name==='CodexResumeConflict')failure.name='Error';
   if(sessionId||client.result().sessionId)Object.assign(failure,{sessionId:sessionId||client.result().sessionId,usage:client.result().usage});
   throw failure;
  }
  const result=client.result();
  return {workDir:ctx.cwd,summary:result.summary,interaction:result.interaction,sessionId:result.sessionId||sessionId,usage:result.usage};
 };
 return await recoverCodexResume(resumeId,attempt,ctx.onLog,ctx.signal);
 }finally{lease.release()}
 }
}
