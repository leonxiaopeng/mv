import {createReadStream} from 'node:fs';
import {copyFile,mkdir,stat} from 'node:fs/promises';
import path from 'node:path';
import {assert} from '../../../../packages/shared/src/contracts.ts';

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

async function exportLibraryAsset({library,store,workflow,uploadsRoot,projectId,assetId}:any){
 assert(projectId,'缺少项目 ID');
 const project=store.get(projectId);
 const asset=library.get(assetId);
 assert(asset.status!=='rejected','该素材已被拒绝，不能复用');
 assert(!store.jobs(projectId).some((job:any)=>['queued','running'].includes(job.status)),'已有任务正在执行，请等待完成后再复用素材');
 const source=asset.quality?.best?.id&&asset.quality.best.id!==asset.id?library.get(asset.quality.best.id):asset;
 const file=await library.filePath(source);
 const kind=source.kind==='font'?'fonts':source.kind==='music'?'music':source.kind==='sfx'?'sfx':source.kind;
 const family=source.kind==='font'?String(source.metadata?.family||source.title):'';
 const name=path.basename(file);
 const {projectAssetLocation}=await import('../assets/location.ts');
 const location=projectAssetLocation({project,uploadsRoot,relativePath:`found/library/${kind}/${family?family+'/':''}${name}`});
 await mkdir(path.dirname(location.path),{recursive:true});
 await copyFile(file,location.path);
 const {analyzeAsset}=await import('../assets/analyzer.ts');
 const projectDir=typeof workflow.projectDirFor==='function'?workflow.projectDirFor(project):path.join(workflow.root,projectId);
 const record=await analyzeAsset({name:path.basename(location.path),relativePath:location.relativePath,path:location.path,source:{kind:'provider',provider:'library',url:'library://'+source.id,fetchedAt:new Date().toISOString()},license:source.license},{keyframeDir:path.join(projectDir,'keyframes')});
 record.description=source.description||source.metadata?.family||'';
 record.metadata={...record.metadata,title:source.title,libraryAssetId:source.id};
 project.assetManifest=project.assetManifest||{schemaVersion:1,assets:[]};
 if(!project.assetManifest.assets.some((item:any)=>item.relativePath===record.relativePath))project.assetManifest.assets=[...project.assetManifest.assets,record];
 project.assets=[...(project.assets||[]),{name:path.basename(location.path),relativePath:location.relativePath,path:location.path,origin:'library'}];
 if(typeof workflow.refreshAssetManifestFile==='function')await workflow.refreshAssetManifestFile(project,projectDir);
 source.usageCount=(source.usageCount||0)+1;source.updatedAt=new Date().toISOString();library.store.libraryAsset(source);
 store.save(project);
 return {asset:record,libraryAssetId:source.id,css:source.css};
}

export async function libraryRoutes({req,res,url,parts,library,json,body,store,workflow,uploadsRoot}:any){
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
  if(parts.length===4&&parts[3]==='thumb'){
   const asset=library.get(parts[2]);
   const thumb=asset.thumbnail?path.resolve(library.root,asset.thumbnail):null;
   if(!thumb||!thumb.startsWith(library.root+path.sep)){res.writeHead(404);res.end();return true}
   const info=await stat(thumb).catch(()=>null);
   if(!info){res.writeHead(404);res.end();return true}
   serveMedia(req,res,thumb,'image/jpeg',info.size);
   return true;
  }
  if(parts.length===4&&parts[3]==='export'){
   // Reuse material from the shared library in a project: copies the best copy
   // into the project's upload folder (found/library/…) and records it in the
   // project asset manifest.
   json(res,200,await exportLibraryAsset({library,store,workflow,uploadsRoot,projectId:url.searchParams.get('projectId')||'',assetId:parts[2]}));
   return true;
  }
 }
 if(req.method==='POST'&&parts.length===4&&parts[3]==='export'){
  const input=JSON.parse((await body(req)).toString()||'{}');
  json(res,200,await exportLibraryAsset({library,store,workflow,uploadsRoot,projectId:input.projectId||url.searchParams.get('projectId')||'',assetId:parts[2]}));
  return true;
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
