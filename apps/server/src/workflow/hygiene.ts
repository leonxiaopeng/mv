import {readdir} from 'node:fs/promises';
import path from 'node:path';

// Top-level items the platform or the selected Skill contracts actually use.
// Anything else in a project root is agent scratch / a Skill standalone layout
// leftover and is reported by the post-job workspace audit (read-only).
export const EXPECTED_ROOT_FILES = new Set([
 'creative-plan.json', 'creative-script.json', 'storyboard.json', 'studio-artifacts.json', 'final.mp4',
]);
export const EXPECTED_ROOT_DIRS = new Set([
 'public', 'remotion', 'skills_producer', 'ai_runtime', 'out', 'output', 'review', 'previews', 'player',
 '.studio', '.studio-tmp', '.studio-home', '.studio-render', '.studio-cache', '.runtime',
 // Skill-native directories are allowed: the Skill owns its own layout.
 '00_本期控制', '01_稿件', '02_配音', '03_视觉设计', '04_素材', '05_制作工程', '06_审片与QA', '07_交付', 'film', 'reference',
 // Legacy / Skill native standalone layouts that are still valid read-only inputs
 // when a project is migrated from older workspaces.
 'assets', 'audio', 'scripts', 'qa',
]);

export const LEGACY_ROOT_FILES = new Set([
 // Skill native metadata files (including state files the Skill owns).
 'SHOTBOOK.md', 'script.json', 'semantics.json', 'sources.md', 'HANDOFF.md', 'state.json',
]);
// Skill-native control trees and common scratch names are reported explicitly
// so they are visible in the job log instead of silently accumulating.
export const STRAY_ROOT_EXTS = new Set(['.py', '.cjs', '.mjs', '.js', '.html', '.htm', '.jpg', '.jpeg', '.png', '.webp', '.gif', '.svg', '.csv', '.txt', '.log']);

export async function auditWorkspace(cwd: string) {
 const unexpected: string[] = [];
 let entries: any[] = [];
 try { entries = await readdir(cwd, {withFileTypes: true}); } catch { return {unexpected}; }
 for (const entry of entries) {
  if (entry.isDirectory()) {
   if (!EXPECTED_ROOT_DIRS.has(entry.name)) unexpected.push(entry.name + '/');
   continue;
  }
  if (!entry.isFile()) continue;
  if (EXPECTED_ROOT_FILES.has(entry.name) || LEGACY_ROOT_FILES.has(entry.name)) continue;
  if (/\.(bak-N\d+|bak)$/.test(entry.name)) continue; // review-repair backups
  if (STRAY_ROOT_EXTS.has(path.extname(entry.name).toLowerCase())) unexpected.push(entry.name);
  else unexpected.push(entry.name);
 }
 return {unexpected: unexpected.sort()};
}
