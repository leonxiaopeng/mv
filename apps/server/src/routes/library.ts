import {createReadStream} from 'node:fs';
import {stat} from 'node:fs/promises';

function serveMedia(req:any,res:any,file:string,mime:string,size:number){
 const range=req.headers.range;
 const match=range?.match(/^bytes=(\d+)-(\d*)$/);
 if(!match){
  res.writeHead(200,{'Content-Type':mime,'Content-Length':size,'Accept-Ranges':'bytes','Cache-Control':'private, max-age=3600'});
  createReadStream(file).pipe(res);
  return;
 }
 let start=Number(match[1]),end=match[2]?Math.min(Number(match[2]),size-1):size-1;
 if(start>end||start>=size){res.writeHead(416,{'Content-Range':`bytes */${size}`});res.end();return}
 res.writeHead(206,{'Content-Type':mime,'Content-Length':end-start+1,'Accept-Ranges':'bytes','Content-Range':`bytes ${start}-${end}/${size}`,'Cache-Control':'private, max-age=3600'});
 createReadStream(file,{start,end}).pipe(res);
}

export async function libraryRoutes({req,res,url,parts,library,json,body}:any){
 if(parts[0]!=='api'||parts[1]!=='library')return false;
 if(req.method==='GET'){
  if(parts.length===2){
   json(res,200,library.list({kind:url.searchParams.get('kind')||'',status:url.searchParams.get('status')||'',q:url.searchParams.get('q')||''}));
   return true;
  }
  if(parts.length===3){
   json(res,200,library.get(parts[2]));
   return true;
  }
  if(parts.length===4&&parts[3]==='file'){
   const asset=library.get(parts[2]);
   const file=await library.filePath(asset);
   const info=await stat(file);
   serveMedia(req,res,file,asset.mime||'application/octet-stream',info.size);
   return true;
  }
 }
 if(req.method==='POST'&&parts.length===4){
  const input=JSON.parse((await body(req)).toString()||'{}');
  if(parts[3]==='update'){
   json(res,200,library.update(parts[2],input));
   return true;
  }
  if(parts[3]==='delete'){
   json(res,200,await library.remove(parts[2]));
   return true;
  }
 }
 return false;
}
