import {mkdir} from 'node:fs/promises';

// The native Skill owns its dependency layout. Runtime paths are supplied
// through the execution environment, including for projects that use ESM.
export async function prepareTaskWorkspace(cwd:string,_runtimeModules?:string){
 await mkdir(cwd,{recursive:true});
}
