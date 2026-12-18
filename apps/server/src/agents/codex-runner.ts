import {access,readFile,writeFile,realpath,copyFile,mkdir,symlink,lstat,readdir,unlink} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {run} from './process.ts';
import {parseAgentFinalJson} from './final-json.ts';
import {assert} from '../../../../packages/shared/src/contracts.ts';
import {sandboxProfile,toolEnvironment} from './sandbox.ts';
import {runtimePath,ensureRuntimeDir} from '../workflow/context.ts';
export function codexSandboxProfile({cwd,codexHome,controllerPort=Number(process.env.PORT||5173)}:{cwd:string;codexHome:string;controllerPort?:number}){
 return sandboxProfile({cwd,writable:[codexHome],controllerPort});
}
// The user's ~/.codex/config.toml can pull in dozens of plugins, marketplaces
// and MCP servers; those tool/plugin instructions are re-sent to the model on
// every turn and inflate the prompt by tens of thousands of tokens. Keep only
// the model/provider/profile settings needed for a non-interactive task.
export function minimalCodexConfig(source:string){
 const keepTop=new Set(['model','model_provider','model_reasoning_effort','model_reasoning_summary','model_verbosity','approval_policy','sandbox_mode','profile','service_tier','disable_response_storage']);
 const keepSection=/^\[\[?(model_providers|profiles)(\.|\]|\])/;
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
export async function prepareCodexHome(realHome:string,target:string){
 await mkdir(target,{recursive:true});
 await mkdir(path.join(target,'tmp'),{recursive:true});
 try{await copyFile(path.join(realHome,'auth.json'),path.join(target,'auth.json'))}catch{}
 try{
  const source=await readFile(path.join(realHome,'config.toml'),'utf8');
  await writeFile(path.join(target,'config.toml'),minimalCodexConfig(source));
 }catch{}
 const skills=path.join(target,'skills');
 // Older runtimes linked the entire directory. Codex replaces skills/.system
 // during startup, so that link makes it write into the protected real home.
 try{if((await lstat(skills)).isSymbolicLink())await unlink(skills)}catch(e:any){if(e.code!=='ENOENT')throw e}
 await mkdir(skills,{recursive:true});
 try{
  for(const name of await readdir(path.join(realHome,'skills'))){
   if(name==='.system')continue;
   try{await symlink(path.join(realHome,'skills',name),path.join(skills,name))}
   catch(e:any){if(e.code!=='EEXIST')throw e}
  }
 }catch(e:any){if(e.code!=='ENOENT')throw e}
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
 // Keep Codex's session/auth state in a per-project runtime directory instead
 // of writable ~/.codex, so the agent cannot alter user settings or skills.
 // Locating it two levels above the task directory (projects/<id>/.runtime/codex)
 // also preserves session continuity across scene jobs of the same project.
 const codexHome=await prepareCodexHome(path.join(os.homedir(),'.codex'),path.join(path.dirname(path.dirname(workDir)),'.runtime','codex'));
 // OS-level write isolation supplements Codex's workspace sandbox. Controller DB is never writable.
 const taskTmp=path.join(workDir,'.studio-tmp'),taskHome=path.join(workDir,'.studio-home');
 await mkdir(taskTmp,{recursive:true});await mkdir(taskHome,{recursive:true});
 const profile=codexSandboxProfile({cwd:workDir,codexHome,controllerPort});
 await ensureRuntimeDir(ctx.cwd);
 const isolationFile=runtimePath(ctx.cwd,'isolation.sb');
 await writeFile(isolationFile,profile);
 const output=runtimePath(ctx.cwd,'agent-final.txt');
 const resume=typeof task.sessionId==='string'&&/^[\w-]{8,100}$/.test(task.sessionId);
 const args=['-f',isolationFile,'codex','exec',...(resume?['resume','--skip-git-repo-check',task.sessionId]:['--ignore-user-config','--skip-git-repo-check','--sandbox','workspace-write','--config','approvals_reviewer="auto_review"','-C',ctx.cwd]),'--json','-o',output];
 if(task.model)args.push('--model',task.model);for(const image of Array.isArray(task.images)?task.images:[])if(typeof image==='string'&&image)args.push('-i',image);args.push('-');
 let sessionId=task.sessionId,usage:any=null,liveInteraction:any=null;
 const textOf=(value:any):string=>{if(typeof value==='string')return value;if(Array.isArray(value))return value.map(textOf).join('\n');if(value&&typeof value==='object')return Object.values(value).map(textOf).join('\n');return ''};
 const onLine=(line:string)=>{try{const event=JSON.parse(line);sessionId=event.thread_id||event.threadId||event.session_id||event.sessionId||sessionId;if(event.type==='turn.completed'&&event.usage)usage=event.usage;const parsed=parseAgentFinalJson(textOf(event));if(parsed?.interaction){liveInteraction=parsed.interaction;return true}}catch{}return false};
 const onLog=(chunk:string)=>ctx.onLog(chunk);
 const instruction=`\n交互协议：运行中一旦需要用户输入，立即输出唯一的 interaction JSON（可嵌在当前 stream event 中）并停止当前轮；不要继续猜测，也不要把阻塞问题写进摘要、openQuestions 或 creative-script.questions。结构兼容以下几种写法：{"interaction":{"type":"question|choice|clarification|approval|revision_request","interactionId":"新 UUID","question":"问题总述","questions":[{"id":"q1","kind":"question|choice|multi","question":"具体问题","context":"为什么需要用户决定","options":[{"label":"显示文本","value":"值"}],"multiple":false,"placeholder":"补充提示","allowAgentDefault":true}],"options":[{"label":"显示文本","value":"值"}],"multiple":false,"artifactRefs":[]},"summary":"进度摘要"}。交互形式由你按需要决定：可以是单个问题，也可以用 questions 一次问多个；选项可单选、多选，也可以要用户自由回答。无需询问时正常完成任务并输出摘要。不得自行回答用户问题或代替用户批准。`;
 await run('/usr/bin/sandbox-exec',args,{...ctx,onLog,onLine,env:{...process.env,CODEX_HOME:codexHome,TMPDIR:taskTmp,TMP:taskTmp,TEMP:taskTmp,CFFIXED_USER_HOME:taskHome,XDG_CACHE_HOME:path.join(workDir,'.studio-cache'),XDG_CONFIG_HOME:path.join(taskHome,'.config'),...toolEnvironment()},input:ctx.prompt+instruction});
 if(liveInteraction)return {workDir:ctx.cwd,interaction:liveInteraction,sessionId,usage};
 const final=(await readFile(output,'utf8')).trim();
 const parsed=parseAgentFinalJson(final)
 return {workDir:ctx.cwd,summary:parsed?.summary||(!parsed?.interaction?final:undefined),interaction:parsed?.interaction,sessionId,usage};
 }
}
