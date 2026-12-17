import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm,lstat,access,symlink} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {prepareTaskWorkspace} from '../apps/server/src/workflow/runtime-workspace.ts';

test('任务工作目录不创建 node_modules，只清理旧版共享 runtime 链接',async t=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),'runtime-link-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const runtime=path.join(dir,'runtime-modules');await mkdir(path.join(runtime,'remotion'),{recursive:true});await writeFile(path.join(runtime,'remotion','package.json'),'{}');
 const cwd=path.join(dir,'project');await mkdir(path.join(cwd,'remotion'),{recursive:true});
 // Legacy version created symlinks in the project work directory; remove them.
 await symlink(runtime,path.join(cwd,'node_modules'),'dir');
 await symlink(runtime,path.join(cwd,'remotion','node_modules'),'dir');
 await prepareTaskWorkspace(cwd,runtime);
 await assert.rejects(()=>access(path.join(cwd,'node_modules')));
 await assert.rejects(()=>access(path.join(cwd,'remotion','node_modules')));
 await assert.rejects(()=>lstat(path.join(cwd,'node_modules')));
 // Fresh directories stay free of node_modules; calling again is idempotent.
 const fresh=path.join(dir,'fresh');await mkdir(fresh);
 await prepareTaskWorkspace(fresh,runtime);
 await prepareTaskWorkspace(fresh,runtime);
 await assert.rejects(()=>access(path.join(fresh,'node_modules')));
 // A real directory is never deleted.
 await mkdir(path.join(fresh,'remotion','node_modules'),{recursive:true});
 await writeFile(path.join(fresh,'remotion','node_modules','keep.txt'),'x');
 await prepareTaskWorkspace(fresh,runtime);
 assert.equal(await readFile(path.join(fresh,'remotion','node_modules','keep.txt'),'utf8'),'x');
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
