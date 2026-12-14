export async function projectRoutes({req,res,url,parts,store,workflow,json,body}:any){
 if(parts[0]!=='api'||parts[1]!=='projects'||!parts[2])return false;
 const id=parts[2],operation=parts.slice(3).join('/');
 if(req.method==='GET'&&operation==='events'){
  store.get(id);res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache','Connection':'keep-alive'});let last='';const emit=()=>{const value=JSON.stringify({...store.get(id),jobs:store.jobs(id)});if(value!==last){last=value;res.write('data: '+JSON.stringify({changed:true})+'\n\n')}else res.write(': heartbeat\n\n')};emit();const timer=setInterval(emit,1000);req.on('close',()=>clearInterval(timer));return true;
 }
 if(req.method==='GET'){
  const p=store.get(id);
  json(res,200,operation==='artifacts'?Object.values(p.revisions).map((r:any)=>r.artifactManifest):operation==='storyboard'?p.revisions.storyboard:operation==='plan'?p.revisions.plan:operation==='jobs'?store.jobs(id):{...p,jobs:store.jobs(id)});return true;
 }
 const input=JSON.parse((await body(req)).toString()||'{}');let result;
 switch(operation){
  case 'analyze':case 'start':result=workflow.start(id);break;
  case 'plan/approve':result=workflow.approve(id,'plan',input.hash);break;
  case 'storyboard/approve':result=workflow.approve(id,'storyboard',input.hash);break;
  case 'final/approve':result=workflow.approve(id,'production',input.hash);break;
  case 'approve':result=workflow.approve(id,input.stage,input.hash);break;
  case 'revisions':case 'revise':result=workflow.revise(id,input.stage,input.feedback);break;
  case 'retry':result=workflow.retry(id);break;
  case 'cancel':workflow.cancel(id);result={ok:true};break;
  default:throw new Error('未知项目操作');
 }
 json(res,200,result);return true;
}
