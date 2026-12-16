import {access,lstat,readlink,symlink} from 'node:fs/promises';
import path from 'node:path';

async function ensureRuntimeLink(directory:string,runtimeModules:string){
 const target=path.join(directory,'node_modules');
 try{
  const info=await lstat(target);
  if(info.isSymbolicLink()){
   const resolved=path.resolve(path.dirname(target),await readlink(target));
   if(resolved===path.resolve(runtimeModules))return;
  }
  return;
 }catch(error:any){if(error.code!=='ENOENT')throw error}
 try{await symlink(runtimeModules,target,'dir')}catch(error:any){if(error.code!=='EEXIST')throw error}
}

/** Link the shared Remotion runtime once in the project's working directory
 *  instead of making each Agent initialise its own node_modules (and webpack
 *  cache) inside every task snapshot or remotion/ subfolder. Idempotent: the
 *  same working directory is reused across stages. */
export async function prepareTaskWorkspace(cwd:string,runtimeModules:string){
 await ensureRuntimeLink(cwd,runtimeModules);
 // Prior storyboard/production snapshots may already contain a remotion
 // project; linking it prevents a per-package node_modules rebuild by the Agent.
 try{await access(path.join(cwd,'remotion'))}catch{return}
 await ensureRuntimeLink(path.join(cwd,'remotion'),runtimeModules);
}
