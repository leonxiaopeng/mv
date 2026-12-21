import path from 'node:path';
import os from 'node:os';
import {realpathSync,existsSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {chromeCandidates,nodePathValue,runtimeModules} from '../runtime/paths.ts';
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
// Tool caches that must stay inside the project workspace because the macOS
// sandbox only allows writes there (and the real ~/.cache stays read-only).
// earshot resolves its cache from EARSHOT_HOME, NOT XDG_CACHE_HOME, so it
// needs its own entry pointing into the writable .studio-cache directory.
export function toolCacheEnvironment(workDir:string){
 const cacheDir=path.join(workDir,'.studio-cache');
 return {XDG_CACHE_HOME:cacheDir,EARSHOT_HOME:path.join(cacheDir,'earshot')};
}

// GUI applications inherit the macOS system proxy; CLI children launched by
// Node generally do not. Respect explicitly configured environment variables
// and otherwise share the workstation's enabled HTTP(S) proxy with the Agent.
export function proxyEnvironment(settings:string,existing:Record<string,string|undefined>=process.env){
 const result:Record<string,string>={};
 const value=(key:string)=>settings.match(new RegExp('^\\s*'+key+'\\s*:\\s*(.+?)\\s*$','m'))?.[1];
 for(const protocol of ['HTTP','HTTPS']){
  const upper=protocol+'_PROXY',lower=upper.toLowerCase();
  if(existing[upper]!==undefined||existing[lower]!==undefined||existing.ALL_PROXY!==undefined||existing.all_proxy!==undefined)continue;
  if(value(protocol+'Enable')!=='1')continue;
  const host=value(protocol+'Proxy'),port=Number(value(protocol+'Port'));
  if(!host||!Number.isInteger(port)||port<1||port>65535)continue;
  const address=host.includes(':')?`[${host}]`:host;
  result[upper]=result[lower]=`http://${address}:${port}`;
 }
 if(Object.keys(result).length&&existing.NO_PROXY===undefined&&existing.no_proxy===undefined){
  const local=['localhost','127.0.0.1','::1'];
  const exceptions=settings.match(/ExceptionsList\s*:\s*<array>\s*\{([\s\S]*?)\}/)?.[1]||'';
  for(const line of exceptions.split('\n')){
   const entry=line.match(/^\s*\d+\s*:\s*(.+?)\s*$/)?.[1];
   if(entry&&entry!=='<local>')local.push(entry.replace(/^\*\./,'.'));
  }
  result.NO_PROXY=result.no_proxy=[...new Set(local)].join(',');
 }
 return result;
}

function systemProxyEnvironment(){
 if(process.platform!=='darwin')return {};
 try{return proxyEnvironment(execFileSync('/usr/sbin/scutil',['--proxy'],{encoding:'utf8',timeout:2000}))}
 catch{return {}}
}
// Environment handed to every agent CLI run so tools in the workspace (page
// capture, SFX sourcing) find the shared browser or Python interpreter the
// platform resolved. Only absolute paths that exist are passed.
export function toolEnvironment(){
 const env:Record<string,string>=systemProxyEnvironment();
 const chrome=chromeCandidates().find(file=>existsSync(file));
 if(chrome)env.CHROME_PATH=chrome;
 // Any helper copied into the project workspace (page-capture.mjs,
 // asset-finder.mjs) and any Skill script resolves shared modules through the
 // same NODE_PATH instead of needing node_modules in the project.
 env.NODE_PATH=nodePathValue();
 env.STUDIO_RUNTIME_MODULES=runtimeModules;
 if(process.env.SKILL_NODE_PATHS)env.SKILL_NODE_PATHS=process.env.SKILL_NODE_PATHS;
 return env;
}
