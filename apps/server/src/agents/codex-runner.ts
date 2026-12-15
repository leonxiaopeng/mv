import {access,readFile,writeFile,realpath,copyFile,mkdir,symlink} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {run} from './process.ts';
import {parseAgentFinalJson} from './final-json.ts';
import {assert} from '../../../../packages/shared/src/contracts.ts';
import {sandboxProfile} from './sandbox.ts';
export function codexSandboxProfile({cwd,codexHome,controllerPort=Number(process.env.PORT||5173)}:{cwd:string;codexHome:string;controllerPort?:number}){
 return sandboxProfile({cwd,writable:[codexHome],controllerPort});
}
async function prepareCodexHome(realHome:string,target:string){
 await mkdir(target,{recursive:true});
 await mkdir(path.join(target,'tmp'),{recursive:true});
 for(const name of ['auth.json','config.toml']){
  try{await copyFile(path.join(realHome,name),path.join(target,name))}catch{}
 }
 try{await symlink(path.join(realHome,'skills'),path.join(target,'skills'),'dir')}catch{}
 return target;
}
export class CodexAdapter {
 id='codex';
 async check(){
  if(process.env.CODEX_SANDBOX_NETWORK_DISABLED==='1')throw new Error('当前服务继承了 Codex 的禁网沙箱（CODEX_SANDBOX_NETWORK_DISABLED=1），无法连接模型。请在普通终端中启动 npm run dev，再重试任务。');
  await run('codex',['--version'],{timeout:10000});await access('/usr/bin/sandbox-exec');return {id:this.id,available:true,defaultModel:null,defaultModelSource:'cli-default'};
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
 const profile=codexSandboxProfile({cwd:workDir,codexHome,controllerPort});
 await writeFile(path.join(ctx.cwd,'isolation.sb'),profile);
 const output=path.join(ctx.cwd,'agent-final.txt');
 const resume=typeof task.sessionId==='string'&&/^[\w-]{8,100}$/.test(task.sessionId);
 const args=['-f',path.join(ctx.cwd,'isolation.sb'),'codex','exec',...(resume?['resume','--skip-git-repo-check',task.sessionId]:['--ignore-user-config','--skip-git-repo-check','--sandbox','workspace-write','--config','approvals_reviewer="auto_review"','-C',ctx.cwd]),'--json','-o',output];
 if(task.model)args.push('--model',task.model);args.push('-');
 let sessionId=task.sessionId,partial='',usage:any=null;
 const onLog=(chunk:string)=>{ctx.onLog(chunk);partial+=chunk;const lines=partial.split('\n');partial=lines.pop()||'';for(const line of lines){try{const event=JSON.parse(line);if(event.type==='thread.started')sessionId=event.thread_id||event.threadId;if(event.type==='turn.completed'&&event.usage)usage=event.usage}catch{}}};
 const instruction=`\n交互协议：若必须询问用户，请结束本轮并且最终只输出 JSON：{"interaction":{"type":"question|choice|approval|revision_request","interactionId":"新 UUID","question":"问题文本","options":[{"label":"显示文本","value":"值"}],"artifactRefs":[]},"summary":"进度摘要"}。无需询问时正常完成任务并输出摘要。不得自行回答用户问题或代替用户批准。`;
 await run('/usr/bin/sandbox-exec',args,{...ctx,onLog,env:{...process.env,CODEX_HOME:codexHome,TMPDIR:path.join(codexHome,'tmp')},input:ctx.prompt+instruction});
 const final=(await readFile(output,'utf8')).trim();
 const parsed=parseAgentFinalJson(final)
 return {workDir:ctx.cwd,summary:parsed?.summary||(!parsed?.interaction?final:undefined),interaction:parsed?.interaction,sessionId,usage};
 }
}
