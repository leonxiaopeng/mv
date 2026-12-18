import {access,readFile,realpath,writeFile,copyFile,mkdtemp,mkdir,rm} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {run} from './process.ts';
import {parseAgentFinalJson} from './final-json.ts';
import {sandboxProfile,toolEnvironment} from './sandbox.ts';
import {runtimePath,ensureRuntimeDir} from '../workflow/context.ts';
export function claudeConfigDir(env:Record<string,string|undefined>=process.env,home=os.homedir()){
 return env.CLAUDE_CONFIG_DIR||path.join(home,'.claude');
}
// Read the same settings files the CLI reads so the workbench can display the
// model the CLI will actually use when no --model is passed.
export async function readClaudeSettings(dir=claudeConfigDir()){
 const merged:any={env:{}};
 for(const name of ['settings.json','settings.local.json']){
  try{const value=JSON.parse(await readFile(path.join(dir,name),'utf8'));if(value&&typeof value==='object'){merged.env={...merged.env,...(value.env||{})};for(const [key,item] of Object.entries(value))if(key!=='env')merged[key]=item}}catch{}
 }
 return merged;
}
// Resolve an alias such as "sonnet" with the ANTHROPIC_DEFAULT_<ALIAS>_MODEL
// mapping; otherwise return the explicitly configured name unchanged.
export function resolveClaudeModel({settings={},env=process.env}:{settings?:any;env?:Record<string,string|undefined>}={}){
 const settingsEnv=(settings&&settings.env)||{};
 const values:Record<string,string|undefined>={...settingsEnv,...env};
 const envModel=typeof values.ANTHROPIC_MODEL==='string'&&values.ANTHROPIC_MODEL.trim()?values.ANTHROPIC_MODEL.trim():null;
 const settingsModel=typeof settings?.model==='string'&&settings.model.trim()?settings.model.trim():null;
 const selected=envModel||settingsModel||null;
 const source=envModel?'env.ANTHROPIC_MODEL':settingsModel?'settings.model':'cli-default';
 if(!selected||selected.toLowerCase()==='default')return {model:null,alias:null,configured:selected,source};
 if(/^(fable|opus|sonnet|haiku)$/i.test(selected)){
  const key=`ANTHROPIC_DEFAULT_${selected.toUpperCase()}_MODEL`;
  const mapped=typeof values[key]==='string'&&values[key].trim()?values[key].trim():null;
  if(mapped&&mapped!==selected)return {model:mapped,alias:selected,configured:selected,source,variable:key};
 }
 return {model:selected,alias:null,configured:selected,source};
}
// Same OS-level boundary as the Codex runner: the agent may only write its task
// directory and this task's isolated CLI state/temp directories, and cannot
// reach the controller on localhost. The real ~/.claude settings, skills and
// memories stay read-only so one task cannot persist changes for later runs.
export function claudeSandboxProfile({cwd,tmp=os.tmpdir(),stateDirs=[],controllerPort=Number(process.env.PORT||5173)}:{cwd:string;tmp?:string;stateDirs?:string[];controllerPort?:number}){
 const writable=[tmp,...stateDirs.map(p=>path.resolve(p))];
 return sandboxProfile({cwd,writable,literals:[],controllerPort});
}
// `claude -p` can exit 0 while reporting an API/auth failure in its result
// event, so the exit code alone is not evidence that the task ran.
export function assertClaudeResult(output:string){
 const events=output.split('\n').filter(line=>line.trim().startsWith('{')).map(line=>{try{return JSON.parse(line)}catch{return null}}).filter(Boolean);
 const result=events.filter((event:any)=>event.type==='result').at(-1);
 if(!result)throw new Error('Claude 没有返回结果事件，无法确认任务执行：'+output.slice(-600));
 if(result.is_error||result.subtype!=='success')throw new Error('Claude 执行失败：'+(result.result||result.api_error_status||result.subtype));
 return result;
}
export class ClaudeAdapter {
 id='claude';
 command:string;
 stateDirs:string[];
 cached:any=null;
 checkedAt=0;
 constructor(options:any={}){
  this.command=options.command||process.env.CLAUDE_BIN||'claude';
  this.stateDirs=options.stateDirs||(process.env.CLAUDE_STATE_DIRS?process.env.CLAUDE_STATE_DIRS.split(':').filter(Boolean):[]);
 }
 async check(){
  if(this.cached&&Date.now()-this.checkedAt<60000)return this.cached;
  await run(this.command,['--version'],{timeout:15000});
  await access('/usr/bin/sandbox-exec');
  let auth:any=null;
  try{const output=await run(this.command,['auth','status'],{timeout:20000});auth=JSON.parse(output.slice(output.indexOf('{')))}catch{}
  if(auth?.loggedIn===false)throw new Error('Claude CLI 未登录，请先运行 claude auth login');
  const model=resolveClaudeModel({settings:await readClaudeSettings()});
  this.cached={id:this.id,available:true,authMethod:auth?.authMethod||'unknown',defaultModel:model.model,defaultModelAlias:model.alias,defaultModelSource:model.source};
  this.checkedAt=Date.now();
  return this.cached;
 }
 async execute(task,ctx){
  await this.check();
  // Give the CLI a throwaway config directory seeded with the user's settings
  // (model/env only). Writes to sessions/caches stay inside this task and are
  // removed afterwards; real ~/.claude skills/settings can never be modified.
  const configDir=await mkdtemp(path.join(os.tmpdir(),'studio-claude-'));
  const source=claudeConfigDir();
  for(const name of ['settings.json','settings.local.json']){
   try{await copyFile(path.join(source,name),path.join(configDir,name))}catch{}
  }
  try{
   const realCwd=await realpath(ctx.cwd);
   const taskTmp=path.join(realCwd,'.studio-tmp'),taskHome=path.join(realCwd,'.studio-home');
   await mkdir(taskTmp,{recursive:true});await mkdir(taskHome,{recursive:true});
   const profile=claudeSandboxProfile({cwd:realCwd,stateDirs:[...this.stateDirs,configDir]});
   await ensureRuntimeDir(ctx.cwd);
   const isolationFile=runtimePath(ctx.cwd,'isolation.sb');
   await writeFile(isolationFile,profile);
   const args=['-f',isolationFile,this.command,'-p','--output-format','stream-json','--verbose','--permission-mode','bypassPermissions','--disable-slash-commands','--strict-mcp-config','--no-chrome'];
   if(typeof task.sessionId==='string'&&task.sessionId)args.push('--resume',task.sessionId);
   // Claude Code confines file tools to the working directory; the Skill lives
   // outside it, so grant read access explicitly (writes stay denied by the sandbox).
   for(const dir of ctx.readDirs||[])args.push('--add-dir',dir);
   if(task.model)args.push('--model',task.model);
   const protocol='\n交互协议：运行中一旦需要用户输入，立即输出唯一的 interaction JSON（可嵌在当前 stream event 中）并停止当前轮；不要继续猜测，也不要把阻塞问题写进摘要、openQuestions 或 creative-script.questions。结构兼容以下几种写法：{"interaction":{"type":"question|choice|clarification|approval|revision_request","interactionId":"新 UUID","question":"问题总述","questions":[{"id":"q1","kind":"question|choice|multi","question":"具体问题","context":"为什么需要用户决定","options":[],"multiple":false,"placeholder":"补充提示","allowAgentDefault":true}],"options":[],"multiple":false,"artifactRefs":[]},"summary":"进度"}。交互形式由你按需要决定：单问题或多问题、单选或多选、选项或自由回答都可以。不要自行回答或批准。';
   let sessionId=task.sessionId,liveInteraction:any=null;
   const textOf=(value:any):string=>{if(typeof value==='string')return value;if(Array.isArray(value))return value.map(textOf).join('\n');if(value&&typeof value==='object')return Object.values(value).map(textOf).join('\n');return ''};
   const onLine=(line:string)=>{try{const event=JSON.parse(line);sessionId=event.session_id||event.sessionId||sessionId;const parsed=parseAgentFinalJson(textOf(event));if(parsed?.interaction){liveInteraction=parsed.interaction;return true}}catch{}return false};
   const output=await run('/usr/bin/sandbox-exec',args,{...ctx,onLine,env:{...process.env,CLAUDE_CONFIG_DIR:configDir,TMPDIR:taskTmp,TMP:taskTmp,TEMP:taskTmp,CFFIXED_USER_HOME:taskHome,XDG_CACHE_HOME:path.join(realCwd,'.studio-cache'),XDG_CONFIG_HOME:path.join(taskHome,'.config'),...toolEnvironment()},input:ctx.prompt+protocol});
   if(liveInteraction)return {workDir:ctx.cwd,interaction:liveInteraction,sessionId};
   const result=assertClaudeResult(output);
   const final=String(result.result||'').trim();const parsed=parseAgentFinalJson(final)
   return {workDir:ctx.cwd,summary:parsed?.summary||(!parsed?.interaction?final:undefined),interaction:parsed?.interaction};
  }finally{await rm(configDir,{recursive:true,force:true}).catch(()=>{})}
 }
}
