import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import {createRequire} from 'node:module';

// One resolution point for everything the platform shares with Agents and
// Skills: the Remotion runtime, Skill install directories, the browser, and the
// Node module search path. Callers must not hardcode ~/.codex or ~/.agents
// copies: the two copies drift (one may lack @remotion/bundler) and a task then
// fails with "Cannot find module" after running for hours.

export const homeDir = process.env.HOME || os.homedir();
export const repoRoot = path.resolve(import.meta.dirname, '../../../..');
export const repoNodeModules = path.join(repoRoot, 'node_modules');

export function runtimeModuleCandidates(): string[] {
 return [
  process.env.REMOTION_RUNTIME_PATH,
  path.join(homeDir, '.agents/skills/video-talkcraft/runtime/node_modules'),
  repoNodeModules,
  path.join(homeDir, '.codex/skills/video-talkcraft/runtime/node_modules'),
 ].filter(Boolean) as string[];
}

const isCompleteRuntime = (dir: string) =>
 fs.existsSync(path.join(dir, 'remotion/package.json')) &&
 fs.existsSync(path.join(dir, '@remotion/bundler/package.json')) &&
 fs.existsSync(path.join(dir, '@remotion/renderer/package.json'));

const candidates = runtimeModuleCandidates();
// A complete runtime wins even if an incomplete copy comes earlier in the list.
export const runtimeModules: string =
 candidates.find(isCompleteRuntime) ||
 candidates.find(dir => fs.existsSync(path.join(dir, 'remotion/package.json'))) ||
 candidates[0];
export const runtimeRequire = createRequire(path.join(runtimeModules, '../package.json'));

export function chromeCandidates(runtime: string = runtimeModules): string[] {
 return [
  process.env.CHROME_PATH,
  process.env.REMOTION_CHROME_EXECUTABLE,
  process.env.ASSET_CAPTURE_CHROME,
  path.join(runtime, '.remotion/chrome-headless-shell/158.0.8127.2-remotion-v3/mac-arm64/chrome-headless-shell-mac-arm64/chrome-headless-shell'),
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
 ].filter(Boolean) as string[];
}

export function browserPath(runtime: string = runtimeModules): string {
 const found = chromeCandidates(runtime).find(file => fs.existsSync(file));
 if (found) return found;
 throw new Error(`未找到 Chromium；请设置 CHROME_PATH 或检查共享 runtime：${runtime}`);
}

export function skillCandidateDirs(id: string): string[] {
 const envName = id === 'video-talkcraft' ? 'TALKCRAFT_PATH'
  : id === 'video-shotcraft' ? 'SHOTCRAFT_PATH'
  : id === 'table-video' ? 'TABLE_VIDEO_PATH'
  : id === 'onetake' ? 'ONETAKE_PATH' : '';
 const override = envName ? process.env[envName] : undefined;
 return [
  ...(override ? [path.resolve(override)] : []),
  path.join(homeDir, '.agents/skills', id),
  path.join(homeDir, '.codex/skills', id),
  path.join(homeDir, '.claude/skills', id),
 ];
}

// The first existing install wins; ~/.agents is preferred because it is the
// runtime that receives Skill updates (and the complete runtime dependencies).
export function resolveSkillRoot(id: string): string {
 const dirs = skillCandidateDirs(id);
 return dirs.find(dir => fs.existsSync(path.join(dir, 'SKILL.md'))) || dirs[0];
}

export function toolModulePaths(): string[] {
 const dirs: string[] = [runtimeModules, repoNodeModules];
 for (const base of ['.agents/skills', '.codex/skills', '.claude/skills']) {
  for (const name of ['video-talkcraft', 'video-shotcraft', 'table-video', 'onetake']) {
   dirs.push(path.join(homeDir, base, name, 'runtime/node_modules'));
   dirs.push(path.join(homeDir, base, name, 'node_modules'));
  }
 }
 return [...new Set(dirs.filter(dir => fs.existsSync(dir)))];
}

export function nodePathValue(existing: string | undefined = process.env.NODE_PATH): string {
 return [...new Set([existing, ...toolModulePaths()].flatMap(value => String(value || '').split(path.delimiter)).filter(Boolean))].join(path.delimiter);
}

export function runtimeReport() {
 const checks = [
  ['remotion', path.join(runtimeModules, 'remotion/package.json')],
  ['@remotion/bundler', path.join(runtimeModules, '@remotion/bundler/package.json')],
  ['@remotion/renderer', path.join(runtimeModules, '@remotion/renderer/package.json')],
  ['esbuild', path.join(runtimeModules, 'esbuild/package.json')],
 ].map(([name, file]) => ({name, file, ok: fs.existsSync(file)}));
 return {
  runtimeModules,
  complete: checks.every(check => check.ok),
  checks,
  chrome: chromeCandidates().find(file => fs.existsSync(file)) || null,
  nodePath: nodePathValue(),
  nodeModules: toolModulePaths(),
 };
}
