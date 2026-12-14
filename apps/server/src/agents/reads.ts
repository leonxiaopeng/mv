// Best-effort extraction of file paths that an agent actually touched during a
// run. This is evidence, not a sandbox: it reads the CLI transcript.
export function observedReads(transcript:string):{paths:string[];toolEvents:number}{
 const paths=new Set<string>();let toolEvents=0;
 const visit=(value:any,key?:string)=>{
  if(typeof value==='string'){
   // Read/View tool calls carry the path in file_path/path; Codex reports shell
   // commands, so pull plausible absolute paths out of the command text.
   if((key==='file_path'||key==='path'||key==='absolute_path')&&value.includes('/'))paths.add(value);
   else if(key==='command'&&typeof value==='string'){
    for(const token of value.split(/\s+/))if(token.startsWith('/')&&/\.[a-z0-9]+$/i.test(token))paths.add(token.replace(/^['"]|['"]$/g,''));
   }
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
