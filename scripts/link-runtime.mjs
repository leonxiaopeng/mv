import {readdir,mkdir,lstat,symlink} from 'node:fs/promises';
import path from 'node:path';
import {runtimeModules} from '../packages/remotion/src/runtime.ts';
export async function linkRuntime(){const target=path.resolve('node_modules');await mkdir(target,{recursive:true});for(const name of await readdir(runtimeModules)){if(name.startsWith('.'))continue;try{await lstat(path.join(target,name))}catch(e){if(e.code!=='ENOENT')throw e;await symlink(path.join(runtimeModules,name),path.join(target,name))}}}
await linkRuntime();
