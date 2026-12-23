import {readdir,stat,realpath} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {execFile} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {includeAsset} from '../../../../packages/shared/src/assets.ts';

// Native folder selection. The browser's <input webkitdirectory> exposes file
// bytes but never the absolute path, so the local controller asks macOS for the
// folder itself. The user's folder becomes the project workspace: material is
// read in place and nothing is copied.

const MAX_DEPTH = 8;
const MAX_SCAN_FILES = 5000;

export type PickedFolder = {cancelled:true} | {cancelled:false;path:string};

/** Ask the user for a folder with the macOS system dialog. Returns
 *  `{cancelled:true}` when the dialog is dismissed (osascript exit code 1). */
export function pickFolder({prompt = '选择素材文件夹（将作为项目工作目录）', timeoutMs = 300000}:{prompt?:string;timeoutMs?:number} = {}): Promise<PickedFolder> {
 return new Promise(resolve => {
  if (process.platform !== 'darwin') {
   resolve({cancelled:true});
   return;
  }
  // POSIX file → POSIX path, and guard against a path containing ':'
  // (AppleScript's path item delimiter is a colon).
  const script = `set chosen to choose folder with prompt "${prompt.replace(/["\\]/g, '')}"\nPOSIX path of chosen`;
  execFile('/usr/bin/osascript', ['-e', script], {timeout:timeoutMs, encoding: 'utf8'}, (error, stdout) => {
   const value = String(stdout || '').trim();
   if (error || !value) {
    resolve({cancelled: true});
    return;
   }
   resolve({cancelled: false, path: path.resolve(value.replace(/\/+$/, ''))});
  });
 });
}

export type FolderScan = {path:string;name:string;files:number;byKind:Record<string,string[]>;truncated:boolean};

const KIND_BY_EXT: Record<string,string> = {
 '.wav':'audio','.mp3':'audio','.m4a':'audio','.aac':'audio','.flac':'audio','.ogg':'audio','.aif':'audio','.aiff':'audio',
 '.mp4':'video','.mov':'video','.mkv':'video','.webm':'video','.m4v':'video','.avi':'video',
 '.png':'image','.jpg':'image','.jpeg':'image','.webp':'image','.gif':'image','.svg':'image','.heic':'image','.bmp':'image','.tiff':'image','.tif':'image',
 '.ttf':'font','.otf':'font','.woff':'font','.woff2':'font','.eot':'font',
 '.srt':'subtitle','.vtt':'subtitle','.ass':'subtitle','.ssa':'subtitle',
 '.ts':'code','.tsx':'code','.js':'code','.jsx':'code','.mjs':'code','.cjs':'code','.go':'code','.py':'code','.rs':'code','.java':'code','.kt':'code','.swift':'code','.c':'code','.cc':'code','.cpp':'code','.h':'code','.hpp':'code','.rb':'code','.php':'code','.sh':'code','.bash':'code','.zsh':'code','.sql':'code','.css':'code','.scss':'code','.less':'code','.html':'code','.htm':'code','.vue':'code','.svelte':'code',
 '.md':'document','.markdown':'document','.txt':'document','.json':'document','.jsonc':'document','.csv':'document','.tsv':'document','.yaml':'document','.yml':'document','.toml':'document','.ini':'document','.xml':'document','.log':'document','.pdf':'document','.doc':'document','.docx':'document','.xls':'document','.xlsx':'document','.ppt':'document','.pptx':'document',
};

export function assetKindOf(file:string):string {
 return KIND_BY_EXT[path.extname(file).toLowerCase()] || 'other';
}

/** Directories that are never user material even when they appear next to it. */
const SKIP_DIRS = new Set(['node_modules','__MACOSX','.git','.studio','.studio-tmp','.studio-home','.studio-cache','.studio-render','.runtime','.codex','.claude']);

/** List material files relative to the chosen folder. Hidden files and
 *  dependency folders are ignored; exceeding the scan budget is an explicit
 *  error instead of silently producing a partial project. */
export async function scanFolder(folder: string, {maxDepth = MAX_DEPTH, maxFiles = MAX_SCAN_FILES}:{maxDepth?:number;maxFiles?:number} = {}): Promise<FolderScan> {
 const resolved = await realpath(folder);
 const info = await stat(resolved);
 if (!info.isDirectory()) throw new Error('所选路径不是文件夹：' + folder);
 const byKind: Record<string, string[]> = {};
 let count = 0;
 const walk = async (dir: string, depth: number) => {
  if (depth > maxDepth) return;
  const entries = await readdir(dir, {withFileTypes: true});
  for (const entry of entries) {
   if (entry.name.startsWith('.')) continue;
   const full = path.join(dir, entry.name);
   if (entry.isDirectory()) {
    if (SKIP_DIRS.has(entry.name)) continue;
    await walk(full, depth + 1);
    continue;
   }
   if (!entry.isFile()) continue;
   const relative = path.relative(resolved, full).split(path.sep).join('/');
   if (!includeAsset(relative)) continue;
   count += 1;
   if (count > maxFiles) throw new Error(`所选文件夹包含超过 ${maxFiles} 个素材文件，请选择更具体的目录`);
   const kind = assetKindOf(relative);
   (byKind[kind] ||= []).push(relative);
  }
 };
 await walk(resolved, 0);
 return {path: resolved, name: path.basename(resolved) || resolved, files: count, byKind, truncated: false};
}

/** Folders the platform must never treat as a project workspace: the
 *  filesystem root, the home directory, the repository itself, the platform's
 *  data/projects dirs, or any ancestor of those. */
export function assertUsableWorkspace(folder: string) {
 const resolved = path.resolve(folder);
 const home = path.resolve(os.homedir());
 const repoRoot = path.resolve(fileURLToPath(new URL('../../../../', import.meta.url)));
 const roots = [home, repoRoot, path.join(repoRoot, 'data'), path.join(repoRoot, 'projects'), '/tmp', '/private/tmp', '/private/var', '/Users', '/System', '/Library'];
 if (resolved === path.parse(resolved).root) throw new Error('不能把系统根目录作为项目工作目录');
 for (const root of roots) {
  if (resolved === path.resolve(root)) throw new Error('该文件夹被工作台或系统占用，不能作为项目工作目录：' + resolved);
  if (path.resolve(root).startsWith(resolved + path.sep)) throw new Error('所选文件夹包含工作台或系统目录，请选择更具体的素材文件夹：' + resolved);
 }
 return resolved;
}
