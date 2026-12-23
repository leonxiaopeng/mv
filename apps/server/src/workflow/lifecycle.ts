import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {projectDirectoryName} from '../artifacts/workspace.ts';
import {cleanupBundleCache, cleanupJobTempDirs, cleanupProjectPreviews, directorySize} from './cleanup.ts';

export interface LifecyclePolicy {
  keepBundles: number;
  keepProjectPreviews: number;
}

export const defaultLifecyclePolicy: LifecyclePolicy = {keepBundles: 2, keepProjectPreviews: 3};

// Read the live Store without invoking Store's startup migration/job recovery.
// If the database cannot be read, conservatively skip project/bundle pruning.
function references(root:string){
 let db:DatabaseSync|undefined;
 try{
  db=new DatabaseSync(path.join(root,'data','studio.db'),{readOnly:true});
  const projects=(db.prepare('SELECT id,body FROM projects').all() as any[]).map(row=>JSON.parse(row.body));
  const activeRows=db.prepare("SELECT project FROM jobs WHERE status IN ('queued','running')").all() as any[];
  const active=new Set(activeRows.map(row=>row.project));
  const names=new Map<string,{jobIds:Set<string>;active:boolean;external?:string}>();
  for(const project of projects){
   const jobIds=new Set<string>();
   for(const revision of [...Object.values(project.revisions||{}),...(project.revisionHistory||[]).map((entry:any)=>entry.revision)] as any[]){
    if(revision?.jobId)jobIds.add(revision.jobId);
    if(revision?.livePreview?.snapshotJobId)jobIds.add(revision.livePreview.snapshotJobId);
    if(revision?.draft?.livePreview?.snapshotJobId)jobIds.add(revision.draft.livePreview.snapshotJobId);
   }
   for(const versions of Object.values(project.review?.versions||{}) as any[][])for(const version of versions)for(const id of [version.jobId,version.revisionJobId,version.previousJobId])if(id)jobIds.add(id);
   if(project.outputJob)jobIds.add(project.outputJob);
   const item:{jobIds:Set<string>;active:boolean;external?:string}={jobIds,active:active.has(project.id)};
   names.set(projectDirectoryName(project),item);names.set(project.id,item);
   // External workspaces are not under projects/: remember the folder so the
   // same temp/preview cleanup applies without ever deleting user material.
   if(project?.workspace?.external&&project.workspace.path){item.external=String(project.workspace.path);names.set('external:'+project.id,item)}
  }
  return {names,anyActive:active.size>0};
 }catch{return null}
 finally{db?.close()}
}

/** Dry-run friendly cleanup plan. Callers must opt into apply. */
export async function planLifecycle(root:string,cacheDir:string,policy=defaultLifecyclePolicy){
 const inventory=references(root),projectsRoot=path.join(root,'projects'),projects:any[]=[];
 for(const entry of await import('node:fs/promises').then(fs=>fs.readdir(projectsRoot,{withFileTypes:true}).catch(()=>[] as any[]))){
  if(!entry.isDirectory())continue;
  const dir=path.join(projectsRoot,entry.name),reference=inventory?.names.get(entry.name),skip=!reference||reference.active;
  const temp=skip?[]:await cleanupJobTempDirs(dir,{dryRun:true,credentials:true});
  const previews=skip?[]:await cleanupProjectPreviews(dir,{keep:policy.keepProjectPreviews,dryRun:true,protectedJobIds:reference.jobIds});
  projects.push({name:entry.name,temp,previews,bytes:await directorySize(dir),skipped:skip?'活动任务或缺少可信历史引用':null});
 }
 for(const [key,reference] of inventory?.names||[]){
  if(!key.startsWith('external:'))continue;
  const dir=(reference as any).external;if(!dir)continue;
  const skip=reference.active;
  const temp=skip?[]:await cleanupJobTempDirs(dir,{dryRun:true,credentials:true});
  const previews=skip?[]:await cleanupProjectPreviews(dir,{keep:policy.keepProjectPreviews,dryRun:true,protectedJobIds:reference.jobIds});
  projects.push({name:dir,temp,previews,bytes:await directorySize(dir),skipped:skip?'活动任务':null,external:true});
 }
 const bundles=!inventory||inventory.anyActive?[]:await cleanupBundleCache(cacheDir,{keep:policy.keepBundles,dryRun:true});
 return {policy,projects,bundles};
}

export async function applyLifecycle(root:string,cacheDir:string,policy=defaultLifecyclePolicy){
 const plan=await planLifecycle(root,cacheDir,policy);
 const externalDirs=new Map<string,string>();
 for(const [key,reference] of references(root)?.names||[])if(key.startsWith('external:'))externalDirs.set((reference as any).external,key);
 for(const project of plan.projects){
  const current=project.external?(externalDirs.has(project.name)?references(root)?.names.get(externalDirs.get(project.name)!):null):references(root)?.names.get(project.name);
  if(!current||current.active)continue;
  const dir=project.external?project.name:path.join(root,'projects',project.name);
  await cleanupJobTempDirs(dir,{credentials:true});
  await cleanupProjectPreviews(dir,{keep:policy.keepProjectPreviews,protectedJobIds:current.jobIds});
 }
 const current=references(root);
 if(current&&!current.anyActive)await cleanupBundleCache(cacheDir,{keep:policy.keepBundles});
 return plan;
}
