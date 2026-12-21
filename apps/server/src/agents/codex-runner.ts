import {access,readFile,writeFile,realpath,copyFile,mkdir,symlink,lstat,readdir,unlink} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import {agentStallMs,agentTimeoutMs,run} from './process.ts';
import {acquireCodexLease,codexWorkspaceHome,localCodexSession,recoverCodexResume} from './codex-session.ts';
import {parseAgentFinalJson} from './final-json.ts';
import {assert} from '../../../../packages/shared/src/contracts.ts';
import {sandboxProfile,toolEnvironment,toolCacheEnvironment} from './sandbox.ts';
import {runtimePath,ensureRuntimeDir} from '../workflow/context.ts';
import {interactionProtocol} from '../skills/shared-tools.ts';
export function codexSandboxProfile({cwd,codexHome,controllerPort=Number(process.env.PORT||5173)}:{cwd:string;codexHome:string;controllerPort?:number}){
 return sandboxProfile({cwd,writable:[codexHome],controllerPort});
}
// Preserve user-selected model and tool capabilities in an isolated CLI home.
// The outer OS sandbox remains responsible for the project write boundary.
export function minimalCodexConfig(source:string){
 const keepTop=new Set(['model','model_provider','model_reasoning_effort','model_reasoning_summary','model_verbosity','profile','service_tier','disable_response_storage','web_search','model_context_window','model_auto_compact_token_limit']);
 const keepSection=/^\[\[?(model_providers|profiles|plugins|marketplaces|mcp_servers|skills|shell_environment_policy|features|tools)(\.|\])/;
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
// A production task consumes installed plugin versions. Git marketplaces
// normally refresh on CLI startup; reuse the existing local checkout instead
// of making every isolated session contact each remote before it can create.
export function cachedMarketplaceConfig(source:string,realHome:string,onLog:(line:string)=>void=()=>{}){
 return source.split(/(?=^\[[^\r\n]+\]\s*$)/m).map(section=>{
  const match=section.match(/^\[marketplaces\.(?:"([\w-]+)"|([\w-]+))\]/);
  if(!match||!/^source_type\s*=\s*"git"\s*$/m.test(section))return section;
  const name=match[1]||match[2];
  const cached=path.join(realHome,'.tmp','marketplaces',name);
  if(!existsSync(cached)){
   onLog(`\n[Codex] marketplace ${name} 无本地副本，当前任务仍使用已安装 Skill 和插件缓存。\n`);
   return '';
  }
  return section
   .replace(/^source_type\s*=\s*"git"\s*$/m,'source_type = "local"')
   .replace(/^source\s*=.*$/m,'source = '+JSON.stringify(cached));
 }).join('');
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
/** Strip plugin enablement / marketplaces from the isolated Codex config.
 *  Built-in presets (素材创作) never use external Skills or plugins, so keeping
 *  them only adds context and startup cost. */
export function minimalCodexConfigFor(source:string,mode:'full'|'minimal'){
 if(mode!=='minimal')return source;
 return source.split(/(?=^\[[^\r\n]+\]\s*$)/m).filter(section=>!/^\[(plugins|marketplaces)[.\]]/.test(section)).join('');
}
export async function prepareCodexHome(realHome:string,target:string,onLog?:(line:string)=>void,options:{minimal?:boolean}={}){
 const minimal=options.minimal===true;
 await mkdir(target,{recursive:true});
 await mkdir(path.join(target,'tmp'),{recursive:true});
 try{await copyFile(path.join(realHome,'auth.json'),path.join(target,'auth.json'))}catch{}
 try{
  const source=await readFile(path.join(realHome,'config.toml'),'utf8');
  const config=minimal
   ? minimalCodexConfigFor(minimalCodexConfig(source),'minimal')
   : isolatedMcpHome(cachedMarketplaceConfig(minimalCodexConfig(source),realHome,onLog),target);
  await writeFile(path.join(target,'config.toml'),minimal?isolatedMcpHome(config,target):config);
 }catch{}
 const skills=path.join(target,'skills');
 // Older runtimes linked the entire directory. Codex replaces skills/.system
 // during startup, so that link makes it write into the protected real home.
 try{if((await lstat(skills)).isSymbolicLink())await unlink(skills)}catch(e:any){if(e.code!=='ENOENT')throw e}
 await mkdir(skills,{recursive:true});
 if(!minimal){
  try{
   for(const name of await readdir(path.join(realHome,'skills'))){
    if(name==='.system')continue;
    try{await symlink(path.join(realHome,'skills',name),path.join(skills,name))}
    catch(e:any){if(e.code!=='EEXIST')throw e}
   }
  }catch(e:any){if(e.code!=='ENOENT')throw e}
 }
 const cache=path.join(target,'plugins','cache');
 for(const directory of [path.join(target,'plugins'),cache]){
  try{if((await lstat(directory)).isSymbolicLink())await unlink(directory)}catch(error:any){if(error.code!=='ENOENT')throw error}
  await mkdir(directory,{recursive:true});
 }
 if(!minimal){
  try{
   for(const name of await readdir(path.join(realHome,'plugins','cache'))){
    try{await symlink(path.join(realHome,'plugins','cache',name),path.join(cache,name))}
    catch(error:any){if(error.code!=='EEXIST')throw error}
   }
  }catch(error:any){if(error.code!=='ENOENT')throw error}
 }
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
 // Every stage now shares the project's work directory. Two parent levels
 // would resolve to the repository root and incorrectly share Codex state
 // among all projects. Hold the lease through the CLI's actual close event.
 const lease=acquireCodexLease(workDir);
 try{
 const codexHome=await prepareCodexHome(path.join(os.homedir(),'.codex'),codexWorkspaceHome(workDir),ctx.onLog,{minimal:ctx.minimalResources===true});
 // The OS-level task sandbox is authoritative. A nested Codex sandbox on
 // macOS cannot start sandboxed shell/Node tools inside it.
 const taskTmp=path.join(workDir,'.studio-tmp'),taskHome=path.join(workDir,'.studio-home');
 const cacheEnv=toolCacheEnvironment(workDir);
 await mkdir(taskTmp,{recursive:true});await mkdir(taskHome,{recursive:true});await mkdir(cacheEnv.XDG_CACHE_HOME,{recursive:true});
 const profile=codexSandboxProfile({cwd:workDir,codexHome,controllerPort});
 await ensureRuntimeDir(ctx.cwd);
 const isolationFile=runtimePath(ctx.cwd,'isolation.sb');
 await writeFile(isolationFile,profile);
 const output=runtimePath(ctx.cwd,'agent-final.txt');
 const resumeId=await localCodexSession(codexHome,task.sessionId);
 if(task.sessionId&&!resumeId)ctx.onLog('\n[Codex] 原会话不在当前项目的独立运行目录，将从已有工程和对话记录继续。\n');
 const attempt=async(resume:string|undefined,markStarted:()=>void)=>{
  const args=['-f',isolationFile,'codex','exec',...(resume?['resume','--skip-git-repo-check',resume]:['--skip-git-repo-check','-C',ctx.cwd]),'--dangerously-bypass-approvals-and-sandbox','--json','-o',output];
  if(task.model)args.push('--model',task.model);
  for(const image of Array.isArray(task.images)?task.images:[])if(typeof image==='string'&&image)args.push('-i',image);
  args.push('-');
  let sessionId=resume,usage:any=null,lastSaved:string|undefined;
  const onLine=(line:string)=>{
   try{
    const event=JSON.parse(line);
    sessionId=event.thread_id||event.threadId||event.session_id||event.sessionId||sessionId;
    if(sessionId&&sessionId!==lastSaved){lastSaved=sessionId;ctx.onSession?.(sessionId)}
    if(event.type==='turn.started'||event.type==='item.started'||event.type==='item.completed')markStarted();
    if(event.type==='turn.completed'&&event.usage)usage=event.usage;
   }catch{}
  };
  // Do not allow a previous round's final response to masquerade as success.
  await unlink(output).catch(error=>{if(error.code!=='ENOENT')throw error});
  const recoveryNote=!resume&&task.sessionId?'\n此前运行过当前项目，请先检查已有工程文件和用户已经回答的问题，从剩余进度继续；不要重复生成已完成的文件或要求用户重复确认。':'';
  const prompt=!resume&&task.sessionId&&ctx.fallbackPrompt?await ctx.fallbackPrompt():ctx.prompt;
  try{
   await run('/usr/bin/sandbox-exec',args,{
    ...ctx,timeout:agentTimeoutMs(),stall:agentStallMs(),onLine,onSpawn:pid=>lease.attach(pid),processGroup:true,
    env:{...process.env,CODEX_HOME:codexHome,TMPDIR:taskTmp,TMP:taskTmp,TEMP:taskTmp,CFFIXED_USER_HOME:taskHome,XDG_CACHE_HOME:cacheEnv.XDG_CACHE_HOME,EARSHOT_HOME:cacheEnv.EARSHOT_HOME,XDG_CONFIG_HOME:path.join(taskHome,'.config'),...toolEnvironment()},
    input:prompt+(prompt.includes(interactionProtocol)?'':'\n'+interactionProtocol)+recoveryNote
   });
  }catch(error:any){
   // Any failure (timeout, API 502, sandbox exit, module error) keeps the
   // session so retry resumes the same conversation instead of starting over.
   if(sessionId)Object.assign(error,{sessionId});
   throw error;
  }
  const final=(await readFile(output,'utf8')).trim();
  const parsed=parseAgentFinalJson(final);
  return {workDir:ctx.cwd,summary:parsed?.summary||(!parsed?.interaction?final:undefined),interaction:parsed?.interaction,sessionId,usage};
 };
 return await recoverCodexResume(resumeId,attempt,ctx.onLog,ctx.signal);
 }finally{lease.release()}
 }
}
