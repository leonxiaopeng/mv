import {createReadStream} from 'node:fs';
import {stat} from 'node:fs/promises';
import path from 'node:path';
import {safeFile} from '../artifacts/collector.ts';
import {readSfxIndex,setCueInstance,replaceSfxAsset,resolveSfx} from '../material/sfx.ts';
import {mimeForFile} from '../../../../packages/shared/src/assets.ts';

const readCues=async(cwd:string)=>{
 for(const relative of ['.runtime/sound/sfx-cues.json','audio/sfx-cues.json','sound-plan.json']){
  try{const doc=JSON.parse(await (await import('node:fs/promises')).readFile(path.join(cwd,...relative.split('/')),'utf8'));if(Array.isArray(doc.events))return doc.events}catch{}
 }
 return [];
};

export async function projectMaterialSfxRoutes({req,res,parts,store,workflow,library,json,body,base}:any){
 const projectDir=(project:any)=>typeof workflow?.projectDirFor==='function'?workflow.projectDirFor(project):path.join(base,'projects',project.id);
 if(parts[0]==='project-sfx'&&parts.length===3&&req.method==='GET'){
  const project=store.get(parts[1]);
  const index=await readSfxIndex(projectDir(project));
  const asset=index.assets[parts[2]];
  if(!asset)throw new Error('试听音效不存在');
  const file=await safeFile(projectDir(project),asset.file);
  const info=await stat(file);
  res.writeHead(200,{'Content-Type':mimeForFile(file),'Content-Length':info.size,'Accept-Ranges':'bytes','Cache-Control':'private, max-age=3600'});
  createReadStream(file).pipe(res);
  return true;
 }
 if(parts[0]!=='api'||parts[1]!=='projects'||!parts[2]||parts[3]!=='sfx')return false;
 const id=parts[2],operation=parts[4]||'',cwd=projectDir(store.get(id));
 const project=store.get(id);
 if(req.method==='GET'&&!operation){
  const index=await readSfxIndex(cwd);
  const instances=await readCues(cwd);
  const assets=Object.values(index.assets).map((asset:any)=>({
   id:asset.id,title:asset.title,description:asset.description,tags:asset.tags,durationSeconds:asset.durationSeconds,
   fileUrl:`/project-sfx/${encodeURIComponent(id)}/${encodeURIComponent(asset.id)}`,source:asset.source,
   scenes:[...new Set(instances.filter((cue:any)=>cue.sfxId===asset.id).map((cue:any)=>cue.sceneId))],
  }));
  json(res,200,{assets,instances});return true;
 }
 if(req.method!=='POST')return false;
 const input=JSON.parse((await body(req)).toString()||'{}');
 if(operation==='resolve'){json(res,200,await resolveSfx({cwd,query:input.query||'',tags:input.tags||[],library}));return true}
 const markSoundChanged=(affectedScenes:string[])=>{
  const stage=project.revisions?.production?'production':project.revisions?.storyboard?'storyboard':project.revisions?.plan?.artifact?'plan':null;
  if(!stage)return null;
  const revision=project.revisions[stage];
  // Sound timing/asset changes within the approved direction affect the
  // actual preview and delivery, not the already approved plan decision.
  if(stage!=='plan')workflow.invalidate(project,stage);
  revision.previewStale=true;revision.reviewVerified=false;
  revision.soundNeedsRefresh=true;revision.soundAffectedScenes=affectedScenes;
  if(revision.livePreview)revision.livePreview={...revision.livePreview,stale:true,staleReason:'音效已修改，等待重新合成'};
  if(revision.draft)revision.draft={...revision.draft,livePreview:revision.livePreview||null};
  store.save(project);
  const prior=project.status;
  return workflow.enqueue(project,'preview-refresh',{reviewStage:stage,previousStatus:prior,soundChanged:true,affectedScenes});
 };
 if(operation==='cue'){
  if(store.jobs(id).some((job:any)=>['queued','running','waiting'].includes(job.status)))throw new Error('已有任务正在执行，请等待完成后再修改声音');
  const result=await setCueInstance({cwd,sceneId:String(input.sceneId||''),eventId:input.eventId?String(input.eventId):undefined,sfxId:input.sfxId?String(input.sfxId):undefined,patch:{gainDb:input.gainDb,sourceOffsetSeconds:input.sourceOffsetSeconds,durationFrames:input.durationFrames,plannedFrame:input.plannedFrame,alignment:input.alignment}});
  const refresh=markSoundChanged([String(input.sceneId||'')].filter(Boolean));
  if(refresh)(result as any).refreshJobId=refresh.id;
  json(res,200,result);return true;
 }
 if(operation==='replace'){
  if(store.jobs(id).some((job:any)=>['queued','running','waiting'].includes(job.status)))throw new Error('已有任务正在执行，请等待完成后再替换音效');
  let file:string|undefined;
  if(input.libraryAssetId&&library&&typeof library.get==='function'){
   const libraryAsset=library.get(String(input.libraryAssetId));
   file=await library.filePath(libraryAsset);
  }else if(typeof input.sourceFile==='string'&&input.sourceFile.startsWith('public/assets/')){
   file=await safeFile(cwd,input.sourceFile);
  }
  const result=await replaceSfxAsset({cwd,oldSfxId:String(input.sfxId||''),file,meta:input.meta||{},confirm:input.confirm===true,library});
  if(result.switched){const refresh=markSoundChanged((result as any).affectedScenes||[]);if(refresh)(result as any).refreshJobId=refresh.id}
  json(res,200,result);return true;
 }
 throw new Error('未知声音操作');
}
