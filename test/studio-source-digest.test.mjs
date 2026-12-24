import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm,symlink,unlink} from 'node:fs/promises';
import os from 'node:os';import path from 'node:path';
import {studioSourceDigest,isExcludedFromDigest} from '../packages/shared/src/studio-check.ts';

test('摘要稳定，只随作品源码变化，排除平台目录',async t=>{
 const cwd=await mkdtemp(path.join(os.tmpdir(),'studio-digest-'));t.after(()=>rm(cwd,{recursive:true,force:true}));
 await writeFile(path.join(cwd,'index.html'),'<h1>A</h1>');
 const a=await studioSourceDigest(cwd);
 assert.match(a,/^[0-9a-f]{64}$/);
 assert.equal(await studioSourceDigest(cwd),a,'同内容摘要稳定');
 await mkdir(path.join(cwd,'skills_producer/context'),{recursive:true});
 await writeFile(path.join(cwd,'skills_producer/context/task.json'),'{"id":"j1"}');
 await mkdir(path.join(cwd,'.runtime'),{recursive:true});await writeFile(path.join(cwd,'.runtime/x.log'),'log');
 await mkdir(path.join(cwd,'previews'),{recursive:true});await writeFile(path.join(cwd,'previews/p.mp4'),'x');
 await mkdir(path.join(cwd,'node_modules/a'),{recursive:true});await writeFile(path.join(cwd,'node_modules/a/index.js'),'x');
 assert.equal(await studioSourceDigest(cwd),a,'平台/排除目录不改变摘要');
 await writeFile(path.join(cwd,'index.html'),'<h1>B</h1>');
 assert.notEqual(await studioSourceDigest(cwd),a,'文本源码改变摘要');
 await mkdir(path.join(cwd,'public/assets'),{recursive:true});
 await writeFile(path.join(cwd,'public/assets/a.mp4'),Buffer.alloc(3,1));
 const withMedia=await studioSourceDigest(cwd);
 await writeFile(path.join(cwd,'public/assets/a.mp4'),Buffer.alloc(3,2));
 assert.equal(await studioSourceDigest(cwd),withMedia,'媒体只计路径与大小，不读内容');
 await writeFile(path.join(cwd,'public/assets/b.mp4'),Buffer.alloc(3,1));
 assert.notEqual(await studioSourceDigest(cwd),withMedia,'新增媒体改变摘要');
});

test('排除规则覆盖设计列出的目录与上下文目录',()=>{
 for(const p of ['skills_producer/context/BRIEF.md','.runtime/x','.studio/x','.studio-tmp/x','.studio-home/x','.studio-cache/x','.studio-render/x','node_modules/a','previews/x.mp4','look/sheet.jpg','.tmp/x','audio/mix.wav','review/versions/s1/V001.mp4','output/final.mp4','.git/objects/ab/cdef'])assert.equal(isExcludedFromDigest(p),true,p);
 for(const p of ['index.html','timeline.json','storyboard.json','public/assets/a.mp4','skills_producer/other.txt'])assert.equal(isExcludedFromDigest(p),false,p);
});

test('符号链接只按相对路径与目标大小计入，不读取目标内容',async t=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'studio-digest-link-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const cwd=path.join(root,'ws'),outside=path.join(root,'outside.bin');await mkdir(path.join(cwd,'public/assets'),{recursive:true});
 await writeFile(outside,Buffer.alloc(5,1));await writeFile(path.join(cwd,'index.html'),'x');
 await symlink(outside,path.join(cwd,'public/assets/link.bin'));
 const a=await studioSourceDigest(cwd);
 await writeFile(outside,Buffer.alloc(5,9));
 assert.equal(await studioSourceDigest(cwd),a,'同大小目标内容变化不影响摘要');
 await unlink(path.join(cwd,'public/assets/link.bin'));
 assert.notEqual(await studioSourceDigest(cwd),a,'移除链接改变摘要');
});
