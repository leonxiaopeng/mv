import {rm, readdir, lstat, stat, realpath} from 'node:fs/promises';
import path from 'node:path';

// Runtime scratch directories created in a project workspace by agent sandboxes
// and per-job renders. They are safe to delete once a job has finished: the
// previews, review versions, source snapshots and approvals live elsewhere.
export const JOB_TEMP_DIRS = ['.studio-tmp', '.studio-home', '.studio-cache', '.studio-render'] as const;

const inside = (root: string, target: string) => {
 const base = path.resolve(root);
 const resolved = path.resolve(target);
 return resolved.startsWith(base + path.sep);
};

export async function dirSize(directory: string): Promise<number> {
 let total = 0;
 let entries: any[] = [];
 try { entries = await readdir(directory, {withFileTypes: true}); } catch { return 0; }
 for (const entry of entries) {
  const full = path.join(directory, entry.name);
  if (entry.isDirectory()) total += await dirSize(full);
  else {
   try {
    const info = await lstat(full);
    if (info.isFile()) total += info.size;
   } catch {}
  }
 }
 return total;
}

export async function cleanupJobTempDirs(cwd: string, {dryRun = false,credentials=false}: {dryRun?: boolean;credentials?:boolean} = {}) {
 const removed: {name: string; bytes: number}[] = [];
 for (const name of JOB_TEMP_DIRS) {
  const target = path.join(cwd, name);
  if (!inside(cwd, target)) continue;
  const bytes = await dirSize(target);
  let exists = false;
  try { await lstat(target); exists = true; } catch {}
  if (!exists) continue;
  if (!dryRun) await rm(target, {recursive: true, force: true});
  removed.push({name, bytes});
 }
 // These are per-run copied authentication/settings, never the session
 // transcripts or the user's real ~/.codex / ~/.claude files. Only do this
 // after the CLI has exited; the next invocation seeds them again.
 if(credentials){
  const root=await realpath(cwd);
  for(const name of ['ai_runtime/codex-state/auth.json','ai_runtime/codex-state/config.toml','ai_runtime/claude-state/settings.json','ai_runtime/claude-state/settings.local.json']){
   const target=path.join(root,name);
   try{
    if(!inside(root,await realpath(path.dirname(target))))continue;
    const info=await lstat(target);if(!info.isFile())continue;
    if(!dryRun)await rm(target,{force:true});
    removed.push({name,bytes:info.size});
   }catch{}
  }
 }
 return removed;
}

export async function directorySize(directory: string): Promise<number> { return dirSize(directory); }

/** Keep only the newest engine bundles; old bundles are reproducible. */
export async function cleanupBundleCache(cacheDir: string, {keep = 2, dryRun = false}: {keep?: number; dryRun?: boolean} = {}) {
 const entries = (await readdir(cacheDir, {withFileTypes: true}).catch(() => [] as any[]))
  .filter((entry: any) => entry.isDirectory() && /^[0-9a-f]{16}$/.test(entry.name))
  .map((entry: any) => ({name: entry.name, path: path.join(cacheDir, entry.name)}));
 const dated = await Promise.all(entries.map(async (entry: any) => ({...entry, mtime: (await stat(entry.path)).mtimeMs, bytes: await dirSize(entry.path)})));
 dated.sort((a, b) => b.mtime - a.mtime);
 const removed = dated.slice(Math.max(0, keep));
 if (!dryRun) for (const item of removed) await rm(item.path, {recursive: true, force: true});
 return removed;
}

export async function cleanupProjectPreviews(projectDir:string,{keep=3,dryRun=false,protectedJobIds}:{keep?:number;dryRun?:boolean;protectedJobIds?:Iterable<string>}={}){
 // An absent reference inventory is not permission to delete approved
 // history. Lifecycle callers supply a verified Store snapshot.
 if(!protectedJobIds)return [];
 const protectedIds=new Set(protectedJobIds);
 const previewDir=path.join(projectDir,'previews');
 const entries=(await readdir(previewDir,{withFileTypes:true}).catch(()=>[] as any[])).filter(entry=>entry.isFile()&&/\.(mp4|webm|mov)$/i.test(entry.name));
 const dated=await Promise.all(entries.map(async entry=>{const file=path.join(previewDir,entry.name),info=await stat(file);return {name:entry.name,path:file,mtime:info.mtimeMs,bytes:info.size,id:path.basename(entry.name,path.extname(entry.name))}}));
 const snapshots=path.join(projectDir,'.studio','live-previews');
 const folders=(await readdir(snapshots,{withFileTypes:true}).catch(()=>[] as any[])).filter(entry=>entry.isDirectory()&&!entry.name.startsWith('.')&&/^[\w-]+$/.test(entry.name)&&!entry.name.includes('.tmp-')&&!entry.name.includes('.previous-'));
 const live=await Promise.all(folders.map(async entry=>{const file=path.join(snapshots,entry.name),info=await stat(file);return {name:'live-previews/'+entry.name,path:file,mtime:info.mtimeMs,bytes:await dirSize(file),id:entry.name}}));
 // Preserve every referenced revision and the newest unreferenced candidates.
 const prune=(items:typeof dated)=>items.filter(item=>!protectedIds.has(item.id)).sort((a,b)=>b.mtime-a.mtime).slice(Math.max(0,keep));
 const removed=[...prune(dated),...prune(live)];
 const archives=path.join(snapshots,'.versions');
 for(const entry of await readdir(archives,{withFileTypes:true}).catch(()=>[] as any[]))if(entry.isDirectory()&&!protectedIds.has(entry.name)&&!live.some(item=>item.id===entry.name&&!removed.includes(item))){
  const file=path.join(archives,entry.name);removed.push({name:'live-previews/.versions/'+entry.name,path:file,mtime:(await stat(file)).mtimeMs,bytes:await dirSize(file),id:entry.name});
 }
 if(!dryRun)for(const item of removed)await rm(item.path,{recursive:true,force:true});
 return removed;
}
