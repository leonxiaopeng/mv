import {access,realpath,writeFile} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {run} from './process.ts';
import {sandboxProfile} from './sandbox.ts';
// Same OS-level boundary as the Codex runner: the agent may only write its task
// directory, the temp directory and its own CLI state, and cannot reach the
// controller on localhost. Approvals stay in the controller.
export function claudeSandboxProfile({cwd,tmp=os.tmpdir(),home=os.homedir(),stateDirs=[],controllerPort=Number(process.env.PORT||5173)}:{cwd:string;tmp?:string;home?:string;stateDirs?:string[];controllerPort?:number}){
 const writable=[tmp,...stateDirs.map(p=>path.resolve(p)),path.join(home,'.claude'),path.join(home,'Library/Caches/claude-cli-nodejs'),path.join(home,'Library/Application Support/ClaudeCode')];
 return sandboxProfile({cwd,writable,literals:[path.join(home,'.claude.json')],controllerPort});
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
  this.cached={id:this.id,available:true,authMethod:auth?.authMethod||'unknown'};
  this.checkedAt=Date.now();
  return this.cached;
 }
 async execute(task,ctx){
  await this.check();
  const profile=claudeSandboxProfile({cwd:await realpath(ctx.cwd),stateDirs:this.stateDirs});
  await writeFile(path.join(ctx.cwd,'isolation.sb'),profile);
  const args=['-f',path.join(ctx.cwd,'isolation.sb'),this.command,'-p','--output-format','stream-json','--verbose','--permission-mode','bypassPermissions','--no-session-persistence','--disable-slash-commands','--strict-mcp-config','--no-chrome'];
  // Claude Code confines file tools to the working directory; the Skill lives
  // outside it, so grant read access explicitly (writes stay denied by the sandbox).
  for(const dir of ctx.readDirs||[])args.push('--add-dir',dir);
  if(task.model)args.push('--model',task.model);
  const protocol='\n需要用户输入时，结束本轮并最终只输出 JSON：{"interaction":{"type":"question|choice|approval|revision_request","interactionId":"新 UUID","question":"问题","options":[],"artifactRefs":[]},"summary":"进度"}。不要自行回答或批准。';
  const output=await run('/usr/bin/sandbox-exec',args,{...ctx,input:ctx.prompt+protocol});
  const result=assertClaudeResult(output);
  const final=String(result.result||'').trim();let parsed:any;try{parsed=JSON.parse(final.replace(/^```(?:json)?\s*|\s*```$/g,''))}catch{}
  return {workDir:ctx.cwd,summary:parsed?.summary||(!parsed?.interaction?final:undefined),interaction:parsed?.interaction};
 }
}
