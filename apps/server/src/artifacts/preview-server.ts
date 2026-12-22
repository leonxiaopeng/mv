import http from 'node:http';
import {createReadStream} from 'node:fs';
import {stat,realpath} from 'node:fs/promises';
import path from 'node:path';
import {randomBytes,createHmac} from 'node:crypto';
import {safePreviewFile,fileHash} from './collector.ts';
import {hash} from '../../../../packages/shared/src/contracts.ts';
import {mimeForFile} from '../../../../packages/shared/src/assets.ts';

// Isolated loopback origin for live previews. It is intentionally separate
// from the control server: it never sets or reads the control cookie, never
// exposes project metadata or APIs, and only serves frozen preview snapshots
// plus their player shell. Browser requests to the control port are blocked
// by CSP (`connect-src 'self'`) and by the control server's Origin check.

export interface PreviewServerHandle {
 origin:string;
 secret:string;
 close:()=>Promise<void>;
}

export type PublishedSnapshot={root:string;snapshotFiles:{path:string;sha256:string}[];snapshotDigest:string};
type SnapshotResolver=(projectId:string,jobId:string,contentHash?:string)=>Promise<PublishedSnapshot|null>|PublishedSnapshot|null;
export function snapshotFileMap(snapshot:Pick<PublishedSnapshot,'snapshotFiles'|'snapshotDigest'>){
 const files=snapshot.snapshotFiles;
 if(!Array.isArray(files)||!files.length||!snapshot.snapshotDigest||hash([...files].sort((a,b)=>a.path.localeCompare(b.path)))!==snapshot.snapshotDigest)return null;
 const result=new Map<string,string>();
 for(const file of files){if(typeof file.path!=='string'||!/^[a-f0-9]{64}$/.test(file.sha256)||result.has(file.path))return null;result.set(file.path,file.sha256)}
 return result;
}
const tokenFor=(secret:string,projectId:string,jobId:string)=>createHmac('sha256',secret).update(JSON.stringify([projectId,jobId])).digest('hex');

const contains=(base:string,target:string)=>target===base||target.startsWith(base+path.sep);

export async function startPreviewServer({resolveSnapshot}:{resolveSnapshot:SnapshotResolver}):Promise<PreviewServerHandle>{
 const secret=randomBytes(16).toString('hex');
 let actualOrigin='';
 const integrityCache=new Map<string,string>();
 const signature=(info:any)=>[info.dev,info.ino,info.size,info.mtimeMs,info.ctimeMs].join(':');
 const matches=async(file:string,expected:string)=>{
  const before=await stat(file),key=file+'\0'+expected,mark=signature(before);
  if(integrityCache.get(key)===mark)return true;
  if(await fileHash(file)!==expected||signature(await stat(file))!==mark)return false;
  if(integrityCache.size>=128)integrityCache.delete(integrityCache.keys().next().value!);
  integrityCache.set(key,mark);return true;
 };
 const server=http.createServer(async(req,res)=>{
  try{
   if(!['GET','HEAD'].includes(String(req.method))){res.writeHead(405,{'Content-Type':'text/plain'});res.end('Method not allowed');return}
   const host=String(req.headers.host||'');
   if(actualOrigin&&host!==new URL(actualOrigin).host){res.writeHead(403,{'Content-Type':'text/plain'});res.end('Forbidden');return}
   const url=new URL(req.url||'/',actualOrigin||'http://localhost');
   const parts=url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
   if(parts[0]!=='live'||!parts[2]||!parts[3]||parts[1]!==tokenFor(secret,parts[2],parts[3])){res.writeHead(404,{'Content-Type':'text/plain'});res.end('Not found');return}
   const projectId=parts[2],jobId=parts[3];
   if(!/^[\w-]{1,80}$/.test(projectId)||!/^[\w-]{1,100}$/.test(jobId)){res.writeHead(400,{'Content-Type':'text/plain'});res.end('Bad path');return}
   const contentHash=parts[4]==='version'?parts[5]:undefined;
   if(parts[4]==='version'&&(!contentHash||!/^[a-f0-9]{64}$/.test(contentHash))){res.writeHead(400);res.end('Bad snapshot hash');return}
   const snapshot=await resolveSnapshot(projectId,jobId,contentHash);
   const registered=snapshot&&snapshotFileMap(snapshot);
   if(!snapshot||!registered){res.writeHead(404,{'Content-Type':'text/plain'});res.end('Preview not available');return}
   const root=await realpath(snapshot.root).catch(()=>null);
   if(!root){res.writeHead(404,{'Content-Type':'text/plain'});res.end('Preview snapshot missing');return}
   const rest=parts.slice(contentHash?6:4).join('/');
   if(!rest){res.writeHead(302,{Location:new URL(previewPlayerUrl({origin:actualOrigin,secret},projectId,jobId,contentHash)!).pathname});res.end();return}
   const candidates:string[]=[];
   if(rest.startsWith('player/')){
    const inner=rest.slice('player/'.length);
    if(inner.startsWith('project/'))candidates.push(path.join(root,'project',inner.slice('project/'.length)));
    if(inner.startsWith('public/'))candidates.push(path.join(root,'project',inner));
    candidates.push(path.join(root,'player',inner));
   }else{
    candidates.push(path.join(root,rest));
   }
   let file:string|null=null;
   for(const candidate of candidates){
    const resolved=path.resolve(candidate);
    if(!contains(path.resolve(root),resolved))continue;
    try{
     const relative=path.relative(root,resolved).split(path.sep).join('/');
     const expected=registered.get(relative);
     if(!expected)continue;
     const safe=await safePreviewFile(root,relative);
     if(!safe||!await matches(safe.file,expected))continue;
     file=safe.file;break;
    }catch{}
   }
   if(!file){res.writeHead(404,{'Content-Type':'text/plain'});res.end('Not found');return}
   const info=await stat(file),ext=path.extname(file).toLowerCase();
   const type=ext==='.html'||ext==='.htm'?'text/html; charset=utf-8':ext==='.js'||ext==='.mjs'?'application/javascript; charset=utf-8':ext==='.css'?'text/css; charset=utf-8':mimeForFile(file);
   const headers:Record<string,string>={'Content-Type':type,'X-Content-Type-Options':'nosniff','Cache-Control':'no-store','Accept-Ranges':'bytes'};
   if(ext==='.html'||ext==='.htm')headers['Content-Security-Policy']="default-src 'self' data: blob: 'unsafe-inline' 'unsafe-eval'; frame-src 'self' data: blob:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; sandbox allow-scripts allow-same-origin";
   const range=/^bytes=(\d+)-(\d*)$/.exec(String(req.headers.range||''));
   if(range){
    const start=Number(range[1]),end=Math.min(Number(range[2]||info.size-1),info.size-1);
    if(start>end||start>=info.size){res.writeHead(416);res.end();return}
    res.writeHead(206,{...headers,'Content-Range':`bytes ${start}-${end}/${info.size}`,'Content-Length':end-start+1});
    if(req.method!=='HEAD')createReadStream(file,{start,end}).pipe(res);else res.end();
    return;
   }
   res.writeHead(200,{...headers,'Content-Length':info.size});
   if(req.method!=='HEAD')createReadStream(file).pipe(res);else res.end();
  }catch(error:any){
   if(!res.headersSent)res.writeHead(500,{'Content-Type':'text/plain'});
   if(!res.writableEnded)res.end('Preview server error');
  }
 });
 await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve)});
 const port=(server.address() as any).port;
 // Use the `localhost` hostname so the control cookie (host-only 127.0.0.1)
 // is never sent to this origin.
 actualOrigin=`http://localhost:${port}`;
 return {origin:actualOrigin,secret,close:()=>new Promise<void>(resolve=>server.close(()=>resolve()))};
}

export function previewPlayerUrl(server:{origin:string;secret:string}|null|undefined,projectId:string,jobId:string,contentHash?:string){
 if(!server)return null;
 return `${server.origin}/live/${tokenFor(server.secret,projectId,jobId)}/${encodeURIComponent(projectId)}/${encodeURIComponent(jobId)}${contentHash?`/version/${encodeURIComponent(contentHash)}`:''}/player/index.html`;
}
