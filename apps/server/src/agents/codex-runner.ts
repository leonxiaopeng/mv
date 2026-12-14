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
 async check(){await run('codex',['--version'],{timeout:10000});await access('/usr/bin/sandbox-exec');return {id:this.id,available:true}}
 async execute(task,ctx){
 await this.check();
 const quote=s=>JSON.stringify(s);
 // OS-level write isolation supplements Codex's workspace sandbox. Controller DB is never writable.
 const profile=`(version 1)(allow default)(deny file-write*)(allow file-write* (subpath ${quote(await realpath(ctx.cwd))}) (subpath ${quote(await realpath(os.tmpdir()))}) (subpath ${quote(path.join(os.homedir(),'.codex'))}))(deny network-outbound (remote ip "localhost:*"))`;
 await writeFile(path.join(ctx.cwd,'isolation.sb'),profile);
 const args=['-f',path.join(ctx.cwd,'isolation.sb'),'codex','exec','--ignore-user-config','--skip-git-repo-check','--ephemeral','--sandbox','workspace-write','-C',ctx.cwd,'--json'];
 if(task.model)args.push('--model',task.model);args.push('-');
 await run('/usr/bin/sandbox-exec',args,{...ctx,input:ctx.prompt});
 return {workDir:ctx.cwd};
 }
}
