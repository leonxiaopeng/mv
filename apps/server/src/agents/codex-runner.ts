import {access,readFile,writeFile,realpath} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {createRequire} from 'node:module';
import {run} from './process.ts';
import {assert} from '../../../../packages/shared/src/contracts.ts';
import {sandboxProfile} from './sandbox.ts';
export const skillRoot=process.env.TALKCRAFT_PATH||path.join(os.homedir(),'.codex/skills/video-talkcraft');
export const runtimeRequire=createRequire(path.join(skillRoot,'runtime/package.json'));
export class CodexAdapter {
 id='codex';
 async check(){
  if(process.env.CODEX_SANDBOX_NETWORK_DISABLED==='1')throw new Error('当前服务继承了 Codex 的禁网沙箱（CODEX_SANDBOX_NETWORK_DISABLED=1），无法连接模型。请在普通终端中启动 npm run dev，再重试任务。');
  await run('codex',['--version'],{timeout:10000});await access('/usr/bin/sandbox-exec');return {id:this.id,available:true};
 }
 async execute(task,ctx){
 await this.check();
 const controllerPort=Number(process.env.PORT||5173);
 assert(Number.isInteger(controllerPort)&&controllerPort>0&&controllerPort<=65535,'无效工作台端口');
 // OS-level write isolation supplements Codex's workspace sandbox. Controller DB is never writable.
 const profile=sandboxProfile({cwd:await realpath(ctx.cwd),writable:[os.tmpdir(),path.join(os.homedir(),'.codex')],controllerPort});
 await writeFile(path.join(ctx.cwd,'isolation.sb'),profile);
 const output=path.join(ctx.cwd,'agent-final.txt');
 const resume=typeof task.sessionId==='string'&&/^[\w-]{8,100}$/.test(task.sessionId);
 const args=['-f',path.join(ctx.cwd,'isolation.sb'),'codex','exec',...(resume?['resume','--skip-git-repo-check',task.sessionId]:['--ignore-user-config','--skip-git-repo-check','--sandbox','workspace-write','--config','approvals_reviewer="auto_review"','-C',ctx.cwd]),'--json','-o',output];
 if(task.model)args.push('--model',task.model);args.push('-');
 let sessionId=task.sessionId,partial='',usage:any=null;
 const onLog=(chunk:string)=>{ctx.onLog(chunk);partial+=chunk;const lines=partial.split('\n');partial=lines.pop()||'';for(const line of lines){try{const event=JSON.parse(line);if(event.type==='thread.started')sessionId=event.thread_id||event.threadId;if(event.type==='turn.completed'&&event.usage)usage=event.usage}catch{}}};
 const instruction=`\n交互协议：若必须询问用户，请结束本轮并且最终只输出 JSON：{"interaction":{"type":"question|choice|approval|revision_request","interactionId":"新 UUID","question":"问题文本","options":[{"label":"显示文本","value":"值"}],"artifactRefs":[]},"summary":"进度摘要"}。无需询问时正常完成任务并输出摘要。不得自行回答用户问题或代替用户批准。`;
 await run('/usr/bin/sandbox-exec',args,{...ctx,onLog,input:ctx.prompt+instruction});
 const final=(await readFile(output,'utf8')).trim();
 let parsed:any;try{parsed=JSON.parse(final.replace(/^```(?:json)?\s*|\s*```$/g,''))}catch{}
 return {workDir:ctx.cwd,summary:parsed?.summary||(!parsed?.interaction?final:undefined),interaction:parsed?.interaction,sessionId,usage};
 }
}
