import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm,lstat,readlink,access} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {prepareTaskWorkspace} from '../apps/server/src/workflow/runtime-workspace.ts';

test('任务工作目录预链接共享 runtime，避免每个 remotion 子目录重复初始化 node_modules',async t=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),'runtime-link-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const runtime=path.join(dir,'runtime-modules');await mkdir(path.join(runtime,'remotion'),{recursive:true});await writeFile(path.join(runtime,'remotion','package.json'),'{}');
 const cwd=path.join(dir,'project');await mkdir(path.join(cwd,'remotion'),{recursive:true});
 await prepareTaskWorkspace(cwd,runtime);
 assert.equal((await lstat(path.join(cwd,'node_modules'))).isSymbolicLink(),true);
 assert.equal(path.resolve(cwd,await readlink(path.join(cwd,'node_modules'))),path.resolve(runtime));
 assert.equal((await lstat(path.join(cwd,'remotion','node_modules'))).isSymbolicLink(),true);
 assert.equal(path.resolve(path.join(cwd,'remotion'),await readlink(path.join(cwd,'remotion','node_modules'))),path.resolve(runtime));
 await access(path.join(cwd,'remotion','node_modules','remotion','package.json'));
 // Idempotent and does not overwrite an existing real directory.
 await prepareTaskWorkspace(cwd,runtime);
 await rm(path.join(cwd,'remotion','node_modules'));
 await mkdir(path.join(cwd,'remotion','node_modules'),{recursive:true});
 await writeFile(path.join(cwd,'remotion','node_modules','keep.txt'),'x');
 await prepareTaskWorkspace(cwd,runtime);
 assert.equal((await lstat(path.join(cwd,'remotion','node_modules'))).isSymbolicLink(),false);
});

test('渲染器禁止 Chrome Crashpad 写用户 Library，并把崩溃目录限制在任务目录',async t=>{
 const {chromiumOptions}=await import('../apps/renderer/src/chromium-options.ts');
 const dir=await mkdtemp(path.join(os.tmpdir(),'chromium-options-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const options=chromiumOptions(dir);
 assert.equal(options.flags['disable-crash-reporter'],true);
 assert.equal(options.flags['disable-breakpad'],true);
 assert.equal(options.flags['crash-dumps-dir'],path.join(dir,'.studio-render','crashpad'));
 await access(path.join(dir,'.studio-render','crashpad'));
});
