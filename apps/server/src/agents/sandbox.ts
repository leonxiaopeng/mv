import path from 'node:path';
import os from 'node:os';
import {realpathSync,existsSync} from 'node:fs';
const quote=(value:string)=>JSON.stringify(value);
// Two details decide whether an agent CLI can run at all inside the outer
// sandbox, and both are easy to miss:
//  * zsh creates here-document temp files under /private/tmp even when TMPDIR
//    points elsewhere, so denying it breaks every `python3 - <<'PY'` command;
//  * every shell writes /dev/null during startup, and /bin/zsh -lc sources
//    login files that write it too.
// Without these the run fails with "operation not permitted: /dev/null" or
// "can't create temp file for here document" instead of an agent error.
const SHELL_SUBPATHS=['/private/tmp'];
const SHELL_LITERALS=['/dev/null','/dev/tty'];
// Only the controller port is blocked on loopback. Agent CLIs may need a local
// proxy or routing helper to reach their model endpoint; denying all of
// localhost makes them reconnect five times and fail.
export function sandboxProfile({cwd,writable=[],literals=[],controllerPort=Number(process.env.PORT||5173)}:{cwd:string;writable?:string[];literals?:string[];controllerPort?:number}){
 // macOS /var and /tmp are symlinks to /private/var and /private/tmp; Seatbelt
 // matches the resolved path, so include both the given and real paths.
 const canonical=(value:string)=>{const resolved=path.resolve(value);try{return realpathSync(resolved)}catch{return resolved}};
 const allWritable=[cwd,...writable].flatMap(value=>[path.resolve(value),canonical(value)]);
 const subpaths=[...new Set([...allWritable,...SHELL_SUBPATHS])];
 const literalPaths=[...new Set([...literals,...SHELL_LITERALS])];
 const allow=[...subpaths.map(p=>`(subpath ${quote(p)})`),...literalPaths.map(p=>`(literal ${quote(p)})`)].join(' ');
 const network=Number.isInteger(controllerPort)&&controllerPort>0?`(deny network-outbound (remote ip "localhost:${controllerPort}"))`:'';
 return `(version 1)(allow default)(deny file-write*)(allow file-write* ${allow})${network}`;
}
export function homeStateDirs(home=os.homedir()){return [path.join(home,'.codex')]}

// Environment handed to every agent CLI run so tools in the workspace (page
// capture, SFX sourcing) find the shared browser or Python interpreter the
// platform resolved. Only absolute paths that exist are passed.
export function toolEnvironment(){
 const env:Record<string,string>={};
 if(process.env.CHROME_PATH&&existsSync(process.env.CHROME_PATH))env.CHROME_PATH=process.env.CHROME_PATH;
 if(process.env.SKILL_NODE_PATHS)env.SKILL_NODE_PATHS=process.env.SKILL_NODE_PATHS;
 return env;
}
