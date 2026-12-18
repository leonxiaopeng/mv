import {access, lstat, mkdir, readdir, rename, symlink} from 'node:fs/promises';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import path from 'node:path';

const inside = (root: string, target: string) => {
 const base = path.resolve(root);
 const resolved = path.resolve(target);
 return resolved === base || resolved.startsWith(base + path.sep);
};

function readNativeIndex(cwd: string) {
 try {
  const index = JSON.parse(readFileSync(path.join(cwd, 'studio-artifacts.json'), 'utf8'));
  const root = typeof index?.remotion?.root === 'string' ? index.remotion.root : null;
  return {index, root};
 } catch { return {index: null, root: null}; }
}

async function fileMap(dir: string, prefix = '', out = new Map<string, string>()) {
 let entries: any[] = [];
 try { entries = await readdir(dir, {withFileTypes: true}); } catch { return out; }
 for (const entry of entries) {
  const full = path.join(dir, entry.name);
  const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
  if (entry.isDirectory()) await fileMap(full, relative, out);
  else if (entry.isFile()) {
   try { out.set(relative, createHash('sha256').update(readFileSync(full)).digest('hex')); } catch {}
  }
 }
 return out;
}

async function sameTree(a: string, b: string) {
 const left = await fileMap(a), right = await fileMap(b);
 if (left.size !== right.size) return false;
 for (const [name, digest] of left) if (right.get(name) !== digest) return false;
 return true;
}

/** Ensure a native Remotion project under <cwd>/<index.remotion.root> can see
 *  the platform assets at <cwd>/public/assets without keeping a second 40MB
 *  copy. Creates a relative symlink (allowed inside the workspace and ignored
 *  as a duplicate by the artifact collector). If an existing real copy is
 *  byte-identical to the platform assets, it is moved to .studio-tmp (cleaned
 *  at job end) and replaced with the link. Non-identical copies are left alone. */
export async function ensureNativePublicAssets(cwd: string): Promise<'noop' | 'unchanged' | 'linked' | 'migrated'> {
 const {root} = readNativeIndex(cwd);
 if (!root) return 'noop';
 const nativeRoot = path.resolve(cwd, root);
 if (!inside(cwd, nativeRoot) || nativeRoot === path.resolve(cwd)) return 'noop';
 const src = path.join(cwd, 'public', 'assets');
 try { await access(src); } catch { return 'noop'; }
 const dest = path.join(nativeRoot, 'public', 'assets');
 const targetRel = path.relative(path.dirname(dest), src);
 try {
  const info = await lstat(dest);
  if (info.isSymbolicLink()) {
   try {
    const target = await import('node:fs/promises').then(m => m.realpath(dest));
    if (path.resolve(target) === path.resolve(src)) return 'unchanged';
   } catch {}
   return 'unchanged';
  }
  if (!info.isDirectory()) return 'unchanged';
  if (!await sameTree(src, dest)) return 'unchanged';
  const trash = path.join(cwd, '.studio-tmp', `native-public-assets-${Date.now()}`);
  await mkdir(path.dirname(trash), {recursive: true});
  await rename(dest, trash);
  await symlink(targetRel, dest, 'dir');
  return 'migrated';
 } catch (error: any) {
  if (error?.code !== 'ENOENT') return 'unchanged';
  await mkdir(path.dirname(dest), {recursive: true});
  await symlink(targetRel, dest, 'dir');
  return 'linked';
 }
}
