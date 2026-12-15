// Agents are asked to finish with a single JSON object for the interaction
// protocol, but models sometimes wrap it in prose or a fenced block. Extract
// the structured final answer without losing a pending Skill question.
function balancedObjects(text:string){
 const found:any[]=[];
 for(let start=0;start<text.length;start++){
  if(text[start]!=='{')continue;
  let depth=0,inString=false,escaped=false,end=-1;
  for(let i=start;i<text.length;i++){
   const ch=text[i];
   if(inString){
    if(escaped){escaped=false;continue}
    if(ch==='\\'){escaped=true;continue}
    if(ch==='"')inString=false;
    continue;
   }
   if(ch==='"'){inString=true;continue}
   if(ch==='{')depth++;
   else if(ch==='}'){
    depth--;
    if(depth===0){end=i;break}
   }
  }
  if(end<0)continue;
  try{const value=JSON.parse(text.slice(start,end+1));if(value&&typeof value==='object'&&!Array.isArray(value))found.push(value)}catch{}
  start=end;
 }
 return found;
}

export function parseAgentFinalJson(text?:string):any{
 const raw=String(text||'').trim();
 if(!raw)return null;
 const direct=raw.replace(/^```(?:json)?\s*|\s*```$/g,'').trim();
 try{const value=JSON.parse(direct);if(value&&typeof value==='object'&&!Array.isArray(value))return value}catch{}
 const objects=balancedObjects(raw);
 return objects.findLast((value:any)=>value.interaction)||objects.find((value:any)=>value.ready===true)||objects.find((value:any)=>typeof value.summary==='string')||objects[0]||null;
}
