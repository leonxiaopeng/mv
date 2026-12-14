import {access,readFile,writeFile,realpath} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {createRequire} from 'node:module';
import {run} from './process.ts';
import {assert,validateArtifact} from '../../../../packages/shared/src/contracts.ts';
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
 const quote=s=>JSON.stringify(s);
 // OS-level write isolation supplements Codex's workspace sandbox. Controller DB is never writable.
 // Codex may use a local routing service to reach its model. Block the studio
 // controller port specifically, rather than all loopback traffic.
 const controllerPort=Number(process.env.PORT||5173);
 assert(Number.isInteger(controllerPort)&&controllerPort>0&&controllerPort<=65535,'无效工作台端口');
 const profile=`(version 1)(allow default)(deny file-write*)(allow file-write* (subpath ${quote(await realpath(ctx.cwd))}) (subpath ${quote(await realpath(os.tmpdir()))}) (subpath ${quote(path.join(os.homedir(),'.codex'))}))(deny network-outbound (remote ip "localhost:${controllerPort}"))`;
 await writeFile(path.join(ctx.cwd,'isolation.sb'),profile);
 const args=['-f',path.join(ctx.cwd,'isolation.sb'),'codex','exec','--ignore-user-config','--skip-git-repo-check','--ephemeral','--sandbox','workspace-write','--config','approvals_reviewer="auto_review"','-C',ctx.cwd,'--json'];
 if(task.model)args.push('--model',task.model);args.push('-');
 await run('/usr/bin/sandbox-exec',args,{...ctx,input:ctx.prompt});
 return {workDir:ctx.cwd};
 }
}
