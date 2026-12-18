import path from 'node:path';
import {cleanupBundleCache, cleanupJobTempDirs, cleanupProjectPreviews, directorySize} from './cleanup.ts';

export interface LifecyclePolicy {
  keepBundles: number;
  keepProjectPreviews: number;
}

export const defaultLifecyclePolicy: LifecyclePolicy = {keepBundles: 2, keepProjectPreviews: 3};

/** Dry-run friendly cleanup plan. Callers must opt into apply. */
export async function planLifecycle(root: string, cacheDir: string, policy = defaultLifecyclePolicy) {
 const projectsRoot = path.join(root, 'projects');
 const projects: any[] = [];
 for (const entry of await import('node:fs/promises').then(fs => fs.readdir(projectsRoot, {withFileTypes: true}).catch(() => [] as any[]))) {
  if (!entry.isDirectory()) continue;
  const dir = path.join(projectsRoot, entry.name);
  const temp = await cleanupJobTempDirs(dir, {dryRun: true});
  const previews = await cleanupProjectPreviews(dir, {keep: policy.keepProjectPreviews, dryRun: true});
  projects.push({name: entry.name, temp, previews, bytes: await directorySize(dir)});
 }
 const bundles = await cleanupBundleCache(cacheDir, {keep: policy.keepBundles, dryRun: true});
 return {policy, projects, bundles};
}

export async function applyLifecycle(root: string, cacheDir: string, policy = defaultLifecyclePolicy) {
 const plan = await planLifecycle(root, cacheDir, policy);
 for (const project of plan.projects) {
  const dir = path.join(root, 'projects', project.name);
  await cleanupJobTempDirs(dir);
  await cleanupProjectPreviews(dir, {keep: policy.keepProjectPreviews});
 }
 await cleanupBundleCache(cacheDir, {keep: policy.keepBundles});
 return plan;
}
