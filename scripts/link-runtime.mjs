import {readdir,mkdir,lstat,symlink,rm,readlink} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import path from 'node:path';
import {runtimeModules} from '../apps/renderer/src/engine.ts';
// A local runtime lives at ~/.agents/skills/video-talkcraft/runtime; older
// installs linked node_modules to ~/.codex/skills/..., which breaks once that
// copy is removed. Repoint links whose target no longer exists.
export async function linkRuntime(){const target=path.resolve('node_modules');await mkdir(target,{recursive:true});for(const name of await readdir(runtimeModules)){if(name.startsWith('.'))continue;const link=path.join(target,name),source=path.join(runtimeModules,name);try{const info=await lstat(link);if(info.isSymbolicLink()){const current=await readlink(link).catch(()=>'');const targetFile=path.join(source,'package.json');const stale=!existsSync(targetFile)||(current!==source&&!existsSync(path.join(target,current)==link?current:path.resolve(path.dirname(link),current)));if(current!==source&&(!existsSync(link)||!existsSync(path.join(path.resolve(path.dirname(link),current),'package.json')))){await rm(link,{force:true});await symlink(source,link)}}}catch(e){if(e.code!=='ENOENT')throw e;await symlink(source,link)}}}
await linkRuntime();
