// Shared constants and pure helpers for the review workbench. Keeping them in
// one module lets the workbench and its sub-components agree on shape painting,
// status labels and formatting without threading helpers through props.

export type ReviewTool='ellipse'|'arrow'|'rect'|'pen';
export type ReviewShape={type:ReviewTool;points:{x:number;y:number}[]};
export const TOOLS:[ReviewTool,string][]=[['ellipse','1 椭圆圈'],['arrow','2 箭头'],['rect','3 矩形'],['pen','4 自由笔']];
export const SPEEDS=[0.5,1,1.5];
export const DISPLAY_STATUS:Record<string,string>={待处理:'待改',再改:'待改',失败:'待改',改中:'改中',待看:'待看',通过:'通过'};
// Agent display names come from the project's registered agents; no agent id
// is hardcoded in the UI.
export const agentLabel=(agentId:string)=>agentId&&agentId!=='manual'?agentId.charAt(0).toUpperCase()+agentId.slice(1):'手动';
export const projectAgents=(project:any):string[]=>(Array.isArray(project?.agents)?project.agents:[]).filter((id:any)=>typeof id==='string'&&id&&id!=='manual');
export const clamp=(value:number,min:number,max:number)=>Math.min(max,Math.max(min,value));
export const fmt=(seconds:number)=>{const safe=Number.isFinite(seconds)?Math.max(0,seconds):0;return `${String(Math.floor(safe/60)).padStart(2,'0')}:${(safe%60).toFixed(3).padStart(6,'0')}`};
export const mediaUrl=(projectId:string,file:string)=>`/review-media/${projectId}/${file.split('/').map(encodeURIComponent).join('/')}`;
export const noteDisplayStatus=(note:any)=>DISPLAY_STATUS[note.status]||note.status||'待改';
export const assetTypeLabels:Record<string,string>={image:'图片',video:'视频',audio:'音频',subtitle:'字幕',document:'文稿',code:'代码',other:'文件'};
export const assetTypeIcons:Record<string,string>={image:'▣',video:'▶',audio:'♫',subtitle:'字',document:'▤',code:'{}',other:'▣'};
export const assetRoles:[string,string][]=[['visual','主视觉'],['background','背景'],['overlay','叠加'],['audio','音频'],['reference','参考']];
export const assetRoleLabel=(value:string)=>assetRoles.find(([id])=>id===value)?.[1]||value;
export const fileName=(value:any)=>String(value||'').split('/').at(-1)||String(value||'');

export function paintShape(context:CanvasRenderingContext2D,shape:ReviewShape,alpha=1){
 const points=shape?.points||[];if(!points.length)return;
 const w=context.canvas.width,h=context.canvas.height;
 const p=points.map(point=>({x:point.x*w,y:point.y*h}));
 const a=p[0],b=p.at(-1) as {x:number;y:number};
 context.save();context.globalAlpha=alpha;context.strokeStyle='#ff3b30';context.lineWidth=w*.004;context.lineCap='round';context.lineJoin='round';context.beginPath();
 if(shape.type==='ellipse')context.ellipse((a.x+b.x)/2,(a.y+b.y)/2,Math.max(.1,Math.abs(b.x-a.x)/2),Math.max(.1,Math.abs(b.y-a.y)/2),0,0,Math.PI*2);
 else if(shape.type==='rect')context.rect(a.x,a.y,b.x-a.x,b.y-a.y);
 else if(shape.type==='arrow'){
  context.moveTo(a.x,a.y);context.lineTo(b.x,b.y);
  const theta=Math.atan2(b.y-a.y,b.x-a.x),len=w*.022;
  for(const angle of [-.5,.5]){context.moveTo(b.x,b.y);context.lineTo(b.x-len*Math.cos(theta+angle),b.y-len*Math.sin(theta+angle))}
 }else{
  context.moveTo(a.x,a.y);for(const point of p.slice(1))context.lineTo(point.x,point.y);
 }
 context.stroke();context.restore();
}

export function pipelineText(pipeline:any){
 const c=pipeline?.counts;if(!c)return '';
 const parts=[`镜头 ${c.total}`];
 for(const key of ['通过','待看','改中','待改'])if(c[key])parts.push(`${key} ${c[key]}`);
 if(c.stale)parts.push(`过期 ${c.stale}`);
 if(c.missing)parts.push(`缺失 ${c.missing}`);
 return parts.join(' · ');
}

export function noteProgressText(note:any,now:number){
 if(!note?.progressStage||note.status==='通过')return '';
 const stamp=note.stageAt||note.claimedAt;
 const ago=(value:any)=>{
  const ms=Date.parse(value||'');
  if(!Number.isFinite(ms))return '';
  const minutes=Math.max(0,Math.round((now-ms)/60000));
  return minutes<1?'刚刚':`${minutes} 分钟前`;
 };
 let text=`${note.owner?`${note.owner} · `:''}${note.progressStage}${stamp?`（${ago(stamp)}）`:''}`;
 if(note.eta&&note.status==='改中'){
  const eta=Date.parse(note.eta);
  if(Number.isFinite(eta)){
   const left=Math.round((eta-now)/60000);
   text+=left>0?` · 预计还要 ${left} 分钟`:' · 已超预计时间';
  }
 }
 if(note.claimedAt&&note.doneAt){
  const spent=Math.max(1,Math.round((Date.parse(note.doneAt)-Date.parse(note.claimedAt))/60000));
  if(Number.isFinite(spent))text+=` · 共用 ${spent} 分钟`;
 }
 return text;
}

export function isNoteWorking(note:any,agents:string[]=[]){
 const assignee=note?.assignee&&note.assignee!=='manual'?note.assignee:(note?.owner?agents.find(id=>agentLabel(id)===note.owner):'manual');
 return Boolean(assignee&&assignee!=='manual'&&(agents.length===0||agents.includes(assignee)))&&note?.status==='改中'&&note?.owner===agentLabel(assignee)&&!/没做成|返修失败/.test(note?.progressStage||'');
}

export function versionLabel(project:any,sceneId:string,versionId:string){
 if(versionId==='base')return '原始';
 const list=project.review?.versions?.[sceneId]||[];
 const found=list.find((version:any)=>version.id===versionId);
 const number=Number(found?.version??String(versionId).replace(/^V/i,''));
 return Number.isFinite(number)&&number>0?`v${number}`:String(versionId);
}

/** Shot status derived from its notes, falling back to an explicit user mark. */
export function shotStatusFor(project:any,allNotes:any[],sceneId:string){
 const scoped=allNotes.filter((note:any)=>note.sceneId===sceneId);
 if(scoped.some((note:any)=>note.status==='改中'))return '改中';
 if(scoped.some((note:any)=>note.status==='待看'))return '待看';
 if(scoped.some((note:any)=>['待处理','再改','失败'].includes(note.status)))return '待改';
 if(scoped.length&&scoped.every((note:any)=>note.status==='通过'))return '通过';
 const explicit=project.review?.shotStatus?.[sceneId]?.status;
 if(explicit==='通过'||explicit==='待改')return explicit;
 return 'none';
}
