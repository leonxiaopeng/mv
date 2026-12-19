import path from 'node:path';
import {rm} from 'node:fs/promises';
import {mimeForFile} from '../../../../packages/shared/src/assets.ts';
import {receiveToFile} from '../http/request.ts';

const VIDEO_EXTS=['.mp4','.mov','.webm','.mkv'];

export async function breakdownRoutes({req,res,parts,breakdown,json,body,sendFile,media}:any){
 // /breakdown-media/<id>/<relative path>
 if(parts[0]==='breakdown-media'&&parts.length>=3&&req.method==='GET'){
  const file=breakdown.pathFor(parts[1],parts.slice(2).join('/'));
  const ext=path.extname(file).toLowerCase();
  if(VIDEO_EXTS.includes(ext)){await media(req,res,file);return true}
  await sendFile(res,file,{'Content-Type':mimeForFile(file),'Cache-Control':'private, max-age=3600'});return true;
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
  const kind=operation as 'video'|'subtitle';
  // Read the record first so an invalid id never reaches the filesystem.
  await breakdown.read(id);
  // Stream straight into the breakdown directory's staging temp file so a
  // 2 GB reference video never has to fit in memory.
  const staging=path.join(breakdown.dirFor(id),'.upload.tmp');
  const received=await receiveToFile(req,staging,max);
  let record;
  try{record=await breakdown.saveFileFromPath(id,kind,received.temp,filename)}
  catch(error){await rm(received.temp,{force:true}).catch(()=>{});throw error}
  json(res,200,record);return true;
 }
 throw new Error('未知拆片操作');
}
