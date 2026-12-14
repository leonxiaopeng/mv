// Best-effort extraction of file paths that an agent actually touched during a
// run. This is evidence, not a sandbox: it reads the CLI transcript.
export function observedReads(transcript:string):{paths:string[];toolEvents:number}{
 const paths=new Set<string>();let toolEvents=0;
 const commandReads=(command:string)=>{
  const variables=new Map<string,string>();
  for(const line of command.split('\n')){
   for(const match of line.matchAll(/\b([A-Za-z_]\w*)=(\/[\w./-]+)/g))variables.set(match[1],match[2]);
   // A path mentioned in a prompt or in a file write is not read evidence.
   if(!/\b(?:cat|sed|rg|grep|head|tail|less|more)\b/.test(line))continue;
   const expanded=line.replace(/\$\{([A-Za-z_]\w*)\}|\$([A-Za-z_]\w*)/g,(original,braced,bare)=>variables.get(braced||bare)??original);
   for(const match of expanded.matchAll(/\/[\w./-]+\.[a-z0-9]+\b/gi))paths.add(match[0]);
  }
 };
 const visit=(value:any,key?:string)=>{
  if(typeof value==='string'){
   // Read/View tool calls carry the path in file_path/path; Codex reports shell
   // commands, so pull plausible absolute paths out of the command text.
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
