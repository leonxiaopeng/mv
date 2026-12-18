import {rm, readdir, lstat} from 'node:fs/promises';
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
