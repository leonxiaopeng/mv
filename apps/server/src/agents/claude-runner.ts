import {access,readFile,realpath,writeFile,copyFile,readdir,mkdir,rm,symlink,lstat,unlink} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {agentStallMs,agentTimeoutMs,run} from './process.ts';
import {parseAgentFinalJson} from './final-json.ts';
import {sandboxProfile,toolEnvironment,toolCacheEnvironment} from './sandbox.ts';
import {runtimePath,ensureRuntimeDir} from '../workflow/context.ts';
import {interactionProtocol} from '../skills/shared-tools.ts';
import {claudeActivityEvents} from '../../../../packages/shared/src/activity.ts';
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
// Keep installed resources visible in the isolated config while session logs
// and CLI state are local to this project. The OS sandbox protects the source.
async function linkClaudeResources(source:string,target:string){
 try{if((await lstat(target)).isSymbolicLink())await unlink(target)}catch(error:any){if(error.code!=='ENOENT')throw error}
 await mkdir(target,{recursive:true});
 for(const name of await readdir(source).catch(()=>[])){
  try{await symlink(path.join(source,name),path.join(target,name))}
  catch(error:any){if(error.code!=='EEXIST')throw error}
 }
}

/** Seed the isolated Claude config dir from the user's settings.
 *  includeResources=false (built-in presets such as 素材创作, which never read any
 *  external Skill) skips linking skills/commands/plugins and clears
 *  enabledPlugins, so the CLI neither loads nor advertises them — lower
 *  per-turn context and no temptation to read unrelated Skill docs. */
export async function prepareClaudeConfig({source,configDir,agentsSkills,includeResources=true}:{source:string;configDir:string;agentsSkills?:string|null;includeResources?:boolean}){
 await mkdir(configDir,{recursive:true});
 for(const name of ['settings.json','settings.local.json']){
  try{await copyFile(path.join(source,name),path.join(configDir,name))}catch{}
 }
 if(!includeResources){
  // Strip plugin enablement and stale resource links in this per-project dir.
  const settingsFile=path.join(configDir,'settings.json');
  try{
   const settings=JSON.parse(await readFile(settingsFile,'utf8'));
   if(settings&&typeof settings==='object'){
    settings.enabledPlugins={};
    delete settings.statusLine;
    await writeFile(settingsFile,JSON.stringify(settings,null,2));
   }
  }catch{}
  for(const name of ['skills','commands','plugins'])await rm(path.join(configDir,name),{recursive:true,force:true}).catch(()=>{});
  return configDir;
 }
 for(const name of ['skills','commands'])await linkClaudeResources(path.join(source,name),path.join(configDir,name));
 if(agentsSkills)await linkClaudeResources(agentsSkills,path.join(configDir,'skills'));
 await mkdir(path.join(configDir,'plugins'),{recursive:true});
 await linkClaudeResources(path.join(source,'plugins','cache'),path.join(configDir,'plugins','cache'));
 try{await copyFile(path.join(source,'plugins','installed_plugins.json'),path.join(configDir,'plugins','installed_plugins.json'))}catch{}
 return configDir;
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
  // Preserve the isolated session in the project runtime across user answers
  // and timeouts. The real ~/.claude remains read-only.
  const realCwd=await realpath(ctx.cwd);
  const configDir=runtimePath(realCwd,'claude-state');
  await mkdir(configDir,{recursive:true});
  const source=claudeConfigDir();
  const includeResources=ctx.minimalResources!==true;
  await prepareClaudeConfig({source,configDir,agentsSkills:path.join(os.homedir(),'.agents','skills'),includeResources});
  try{
   const taskTmp=path.join(realCwd,'.studio-tmp'),taskHome=path.join(realCwd,'.studio-home');
   const cacheEnv=toolCacheEnvironment(realCwd);
   await mkdir(taskTmp,{recursive:true});await mkdir(taskHome,{recursive:true});await mkdir(cacheEnv.XDG_CACHE_HOME,{recursive:true});
   const profile=claudeSandboxProfile({cwd:realCwd,stateDirs:[...this.stateDirs,configDir]});
   await ensureRuntimeDir(ctx.cwd);
   const isolationFile=runtimePath(ctx.cwd,'isolation.sb');
   await writeFile(isolationFile,profile);
   const args=['-f',isolationFile,this.command,'-p','--output-format','stream-json','--verbose','--include-partial-messages','--permission-mode','bypassPermissions'];
   const sessions=await readdir(path.join(configDir,'projects'),{recursive:true}).catch(()=>[] as string[]);
   const resumeId=typeof task.sessionId==='string'&&sessions.some(file=>path.basename(file)===`${task.sessionId}.jsonl`)?task.sessionId:undefined;
   if(resumeId)args.push('--resume',resumeId);
   else if(task.sessionId)ctx.onLog('\n[Claude] 原会话记录不可用，从已有工作文件继续。\n');
   // Claude Code confines file tools to the working directory; the Skill lives
   // outside it, so grant read access explicitly (writes stay denied by the sandbox).
   for(const dir of ctx.readDirs||[])args.push('--add-dir',dir);
   if(task.model)args.push('--model',task.model);
   const prompt=!resumeId&&task.sessionId&&ctx.fallbackPrompt?await ctx.fallbackPrompt():ctx.prompt;
   let sessionId=resumeId,resultEvent:string|undefined,lastSaved:any=undefined;
   const onLine=(line:string)=>{try{const event=JSON.parse(line);sessionId=event.session_id||event.sessionId||sessionId;if(sessionId&&sessionId!==lastSaved){lastSaved=sessionId;ctx.onSession?.(sessionId)}if(event.type==='result')resultEvent=line;for(const mapped of claudeActivityEvents(event))ctx.onEvent?.(mapped)}catch{}};
   let output:string;
   try{output=await run('/usr/bin/sandbox-exec',args,{...ctx,timeout:agentTimeoutMs(),stall:agentStallMs(),onLine,env:{...process.env,CLAUDE_CONFIG_DIR:configDir,TMPDIR:taskTmp,TMP:taskTmp,TEMP:taskTmp,CFFIXED_USER_HOME:taskHome,XDG_CACHE_HOME:cacheEnv.XDG_CACHE_HOME,EARSHOT_HOME:cacheEnv.EARSHOT_HOME,XDG_CONFIG_HOME:path.join(taskHome,'.config'),...toolEnvironment()},input:prompt+(prompt.includes(interactionProtocol)?'':'\n'+interactionProtocol),processGroup:true})}
   catch(error:any){if(sessionId)Object.assign(error,{sessionId});throw error}
   let result;
   try{result=assertClaudeResult(resultEvent||output)}catch(error:any){if(sessionId)Object.assign(error,{sessionId});throw error}
   const final=String(result.result||'').trim();const parsed=parseAgentFinalJson(final)
   return {workDir:ctx.cwd,summary:parsed?.summary||(!parsed?.interaction?final:undefined),interaction:parsed?.interaction,sessionId,usage:result.usage||null};
  }finally{
   // The session transcript is needed for resume; the seeded settings may
   // contain credentials and should only exist while the CLI is running.
   for(const name of ['settings.json','settings.local.json'])await rm(path.join(configDir,name),{force:true}).catch(()=>{});
  }
 }
}
