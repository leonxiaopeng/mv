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
 assert(!asset.metadata?.creativeCase&&!asset.metadata?.componentCandidate,'案例与动效候选只能作为创作参考，不作为普通素材复制');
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
  if(parts.length===3&&parts[2]==='cases'){
   const ids=library.store.libraryAssets().filter((item:any)=>item.status==='approved'&&item.metadata?.creativeCase).slice(0,30).map((item:any)=>item.id);
   const cases=await library.caseReferences(ids);
   json(res,200,{cases:cases.map((item:any)=>({id:item.id,title:item.title,description:item.description,preferences:item.preferences,projectId:item.projectId,revisionHash:item.revisionHash,engine:item.engine,available:item.available,warning:item.warning}))});return true;
  }
  if(parts.length===3&&parts[2]==='recognizable'){
   const project=store.get(url.searchParams.get('projectId')||'');
   const revisions=['production','storyboard'].flatMap(stage=>{const revision=project.revisions?.[stage];return revision?.hash&&revision.artifactManifest?.artifacts?.length?[{stage,hash:revision.hash,jobId:revision.jobId,engine:revision.artifactManifest.engine,scenes:(revision.artifact?.scenes||[]).map((scene:any)=>({id:scene.id,design:scene.design}))}]:[]});
   json(res,200,{revisions});return true;
  }
  if(parts.length===4&&parts[3]==='case-preview'){
   const [reference]=await library.caseReferences([parts[2]]);
   assert(reference?.available,'案例预览已变化或不可用，请重新保存');
   if(reference.preview.kind==='video'){
    const info=await stat(reference.preview.path);serveMedia(req,res,reference.preview.path,reference.preview.path.endsWith('.webm')?'video/webm':'video/mp4',info.size);return true;
   }
   res.writeHead(302,{Location:'/player/'+encodeURIComponent(reference.projectId)+'/'+encodeURIComponent(reference.preview.jobId)+'/index.html?hash='+encodeURIComponent(reference.preview.contentHash||'')});res.end();return true;
  }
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
 if(req.method==='POST'&&parts.length===3&&['cases','component-candidates','collect','index'].includes(parts[2])){
  const input=JSON.parse((await body(req)).toString()||'{}');
  if(parts[2]==='index'){
   const {refreshLibraryDerived,writeLibraryIndex}=await import('../library/cache.ts');
   await refreshLibraryDerived({library,upgradeIcons:false});
   const index=await writeLibraryIndex({library,root:library.root});json(res,200,{total:index.total,usable:index.usable});return true;
  }
  if(parts[2]==='component-candidates'){json(res,201,await library.saveComponentCandidate(input));return true}
  const project=store.get(String(input.projectId||''));
  assert(!store.jobs(project.id).some((job:any)=>['queued','running'].includes(job.status)),'已有任务正在执行，请等待完成后操作');
  const projectDir=workflow.projectDirFor(project);
  if(parts[2]==='cases'){
   json(res,201,await library.saveCase({...input,project,projectDir}));return true;
  }
  // Collection is an explicit library operation, never a prerequisite for a
  // creative stage or approval. No new external fetching or AI invocation.
  const revision=project.revisions?.production||project.revisions?.storyboard||project.revisions?.plan;
  assert(revision?.jobId,'项目还没有可收录的创作版本');
  const job=store.jobs(project.id).find((job:any)=>job.id===revision.jobId);
  assert(job,'未找到所选版本的任务');
  const {absorbStageIntoLibrary,writeLibraryIndex}=await import('../library/cache.ts');
  const summary=await absorbStageIntoLibrary({library,project,cwd:revision.artifactManifest?.workDir||projectDir,projectDir,uploadsRoot,job,artifactManifest:revision.artifactManifest,upgradeIcons:false});
  await writeLibraryIndex({library,root:library.root});json(res,200,summary);return true;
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
