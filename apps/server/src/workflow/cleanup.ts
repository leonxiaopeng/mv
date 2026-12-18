import {rm, readdir, lstat, stat} from 'node:fs/promises';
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

export async function cleanupJobTempDirs(cwd: string, {dryRun = false}: {dryRun?: boolean} = {}) {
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

export async function cleanupProjectPreviews(projectDir: string, {keep = 3, dryRun = false}: {keep?: number; dryRun?: boolean} = {}) {
 const previewDir = path.join(projectDir, 'previews');
 const entries = (await readdir(previewDir, {withFileTypes: true}).catch(() => [] as any[]))
  .filter((entry: any) => entry.isFile() && /\.(mp4|webm|mov)$/i.test(entry.name));
 const dated = await Promise.all(entries.map(async (entry: any) => {
  const file = path.join(previewDir, entry.name); const info = await stat(file);
  return {name: entry.name, path: file, mtime: info.mtimeMs, bytes: info.size};
 }));
 dated.sort((a, b) => b.mtime - a.mtime);
 const removed = dated.slice(Math.max(0, keep));
 if (!dryRun) for (const item of removed) await rm(item.path, {force: true});
 return removed;
}
