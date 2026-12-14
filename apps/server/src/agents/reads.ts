import os from 'node:os';
import path from 'node:path';

// Best-effort extraction of file paths that an agent actually touched during a
// run. This is evidence, not a sandbox: it reads the CLI transcript.
//
// Codex reports shell commands as one string, often several per script and
// sometimes wrapped in `zsh -lc '…'`. A read therefore has to be recognised in
// three shapes: a Read tool's `file_path`, an absolute path after `cat`/`sed`/
// `head`, and a path relative to a directory the agent `cd`-ed into. Writes
// (`> file`) are not reads and are dropped.
const READ_COMMAND=/\b(?:cat|sed|rg|grep|head|tail|less|more|awk|wc|file|xxd|strings|jq|diff)\b/;
const PATH_TOKEN=/(?:^|[\s"'`=:,(])([^\s"'`;|&()<>]+)(?=$|[\s"'`;|&)>,])/g;
const HAS_EXTENSION=/\.[A-Za-z0-9]{1,8}$/;

const expand=(value:string,vars:Map<string,string>,home:string)=>value
  .replace(/\$\{([A-Za-z_]\w*)\}|\$([A-Za-z_]\w*)/g,(original,braced,bare)=>vars.get(braced||bare)??original)
  .replace(/^~(?=\/|$)/,home);

function trackCwd(line:string,cwd:string|null,vars:Map<string,string>,home:string){
  const match=line.match(/(?:^|[\s;&|"'(])cd\s+(?:"([^"]+)"|'([^']+)'|([^\s;&|"'()]+))/);
  if(!match)return cwd;
  const target=expand(match[1]??match[2]??match[3],vars,home);
  if(!target||target==='-'||target.startsWith('$')||target.includes('*'))return cwd;
  return target.startsWith('/')?path.normalize(target):path.resolve(cwd||home,target);
}

function readPaths(line:string,cwd:string|null,vars:Map<string,string>,home:string,add:(value:string)=>void){
  // Everything after an output redirect is written, not read.
  const readable=line.split(/(?:^|\s)\d?>/)[0];
  for(const match of readable.matchAll(PATH_TOKEN)){
    const token=expand(match[1],vars,home).replace(/[.,;:]+$/,'');
    if(!token||token.startsWith('-')||token.startsWith('$')||token.includes('*')||!HAS_EXTENSION.test(token))continue;
    if(token.startsWith('/')){add(path.normalize(token));continue}
    if(!token.includes('/'))continue;
    add(token.replace(/^\.\//,''));
    if(cwd)add(path.normalize(path.join(cwd,token)));
  }
}

export function observedReads(transcript:string,baseDir?:string):{paths:string[];toolEvents:number}{
  const paths=new Set<string>();let toolEvents=0;
  const commandReads=(command:string)=>{
    const vars=new Map<string,string>();let cwd=baseDir?path.resolve(baseDir):null;
    for(const rawLine of command.split('\n')){
      // zsh -c "…" wraps inner quoting as \"…\"; unescape so the path token is
      // read as a quoted argument instead of a path that starts with a backslash.
      const line=rawLine.trim().replace(/\\"/g,'"');
      if(!line)continue;
      for(const match of line.matchAll(/\b([A-Za-z_]\w*)=("([^"]*)"|'([^']*)'|([^\s;&|]+))/g))vars.set(match[1],match[3]??match[4]??match[5]);
      cwd=trackCwd(line,cwd,vars,os.homedir());
      if(READ_COMMAND.test(line))readPaths(line,cwd,vars,os.homedir(),value=>paths.add(value));
    }
  };
  const visit=(value:any,key?:string)=>{
    if(typeof value==='string'){
      // Read/View tool calls carry the path in file_path/path; Codex reports
      // shell commands, so pull read paths out of the command text.
      if((key==='file_path'||key==='path'||key==='absolute_path')&&value.includes('/'))paths.add(value);
      else if(key==='command')commandReads(value);
      return;
    }
    if(Array.isArray(value)){for(const item of value)visit(item);return}
    if(value&&typeof value==='object'){
      if(value.type==='tool_use'||value.type==='tool_result'||value.type==='command_execution'||value.type==='item.completed'||value.type==='item.started')toolEvents++;
      for(const [childKey,child] of Object.entries(value))visit(child,childKey);
    }
  };
  for(const line of transcript.split('\n')){
    const text=line.trim();if(!text.startsWith('{'))continue;
    try{visit(JSON.parse(text))}catch{}
  }
  return {paths:[...paths],toolEvents};
}
