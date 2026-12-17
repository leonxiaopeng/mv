import {lstat,unlink} from 'node:fs/promises';
import path from 'node:path';

// Platform-created links from earlier versions pointed project node_modules at
// the shared runtime. There must be no node_modules in a project folder at all
// now: renderers resolve dependencies explicitly from the shared runtime.
async function removeLegacyLink(directory:string){
 const target=path.join(directory,'node_modules');
 try{
  const info=await lstat(target);
  if(info.isSymbolicLink())await unlink(target);
 }catch(error:any){if(error.code!=='ENOENT')throw error}
}

/** Prepare a shared stage work directory without creating or installing any
 *  node_modules. Only removes legacy symlinks (real directories are left
 *  untouched); dependency resolution happens centrally in the renderer
 *  (webpack resolve.modules / esbuild nodePaths against the shared runtime).
 *  Idempotent: the same working directory is reused across stages. */
export async function prepareTaskWorkspace(cwd:string,_runtimeModules?:string){
 await removeLegacyLink(cwd);
 try{await lstat(path.join(cwd,'remotion'))}catch{return}
 await removeLegacyLink(path.join(cwd,'remotion'));
}
