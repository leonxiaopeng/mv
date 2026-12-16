import path from 'node:path';

const mimeFor=(file:string)=>{
 const ext=path.extname(file).toLowerCase();
 return ({'.html':'text/html; charset=utf-8','.js':'application/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.json':'application/json; charset=utf-8','.md':'text/markdown; charset=utf-8','.txt':'text/plain; charset=utf-8','.mp4':'video/mp4','.mov':'video/quicktime','.webm':'video/webm','.mkv':'video/x-matroska','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp','.gif':'image/gif','.srt':'text/plain; charset=utf-8'}[ext]||'application/octet-stream');
};

export async function breakdownRoutes({req,res,url,parts,breakdown,json,body,sendFile,media}:any){
 // /breakdown-media/<id>/<relative path>
 if(parts[0]==='breakdown-media'&&parts.length>=3&&req.method==='GET'){
  const file=breakdown.pathFor(parts[1],parts.slice(2).join('/'));
  const ext=path.extname(file).toLowerCase();
  if(['.mp4','.mov','.webm','.mkv'].includes(ext)){await media(req,res,file);return true}
  await sendFile(res,file,{'Content-Type':mimeFor(file),'Cache-Control':'private, max-age=3600'});return true;
 }
 if(parts[0]!=='api'||parts[1]!=='breakdowns')return false;
 const id=parts[2],operation=parts.slice(3).join('/');
 if(req.method==='GET'&&!id){json(res,200,await breakdown.list());return true}
 if(req.method==='GET'&&!operation){json(res,200,await breakdown.read(id));return true}
 if(req.method==='DELETE'&&!operation){json(res,200,await breakdown.remove(id));return true}
 if(req.method==='POST'&&!id&&!operation){
  const input=JSON.parse((await body(req)).toString()||'{}');
  json(res,201,await breakdown.create(input));return true;
 }
 if(req.method==='POST'&&operation==='run'){
  const record=await breakdown.read(id);
  if(!record.videoFile)throw new Error('请先上传原片');
  breakdown.start(id);
  json(res,200,await breakdown.read(id));return true;
 }
 if(req.method==='POST'&&(operation==='video'||operation==='subtitle')){
  const filename=decodeURIComponent(String(req.headers['x-filename']||(operation==='video'?'原片.mp4':'原字幕.srt')));
  const max=operation==='video'?2*1024*1024*1024:64*1024*1024;
  const content=await body(req,max);
  const record=await breakdown.saveFile(id,operation as 'video'|'subtitle',content,filename);
  json(res,200,record);return true;
 }
 throw new Error('未知拆片操作');
}
