import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, writeFile, access, rm, lstat, readlink} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {cleanupJobTempDirs, cleanupProjectPreviews, dirSize} from '../apps/server/src/workflow/cleanup.ts';
import {runtimeRoot} from '../apps/server/src/workflow/context.ts';
import {auditWorkspace} from '../apps/server/src/workflow/hygiene.ts';
import {ensureNativePublicAssets} from '../apps/server/src/workflow/native-public.ts';

test('任务结束清理运行临时目录，保留源码、素材、预览和审片版本', async t => {
 const cwd = await mkdtemp(path.join(os.tmpdir(), 'cleanup-temps-'));
 t.after(() => rm(cwd, {recursive: true, force: true}));
 for (const name of ['.studio-tmp', '.studio-home', '.studio-cache', '.studio-render']) {
  await mkdir(path.join(cwd, name, 'nested'), {recursive: true});
  await writeFile(path.join(cwd, name, 'nested', 'blob.bin'), Buffer.alloc(2048));
 }
 for (const keep of ['public/assets/a.png', 'remotion/src/video.tsx', 'previews/p.mp4', 'review/versions/s02/V001.mp4', '.studio/storyboard.json']) {
  await mkdir(path.dirname(path.join(cwd, keep)), {recursive: true});
  await writeFile(path.join(cwd, keep), 'keep');
 }
 assert.equal(await dirSize(path.join(cwd, '.studio-tmp')), 2048);
 const dry = await cleanupJobTempDirs(cwd, {dryRun: true});
 assert.equal(dry.length, 4);
 await access(path.join(cwd, '.studio-tmp'));
 const removed = await cleanupJobTempDirs(cwd);
 assert.deepEqual(removed.map(item => item.name).sort(), ['.studio-cache', '.studio-home', '.studio-render', '.studio-tmp']);
 for (const name of ['.studio-tmp', '.studio-home', '.studio-cache', '.studio-render']) {
  await assert.rejects(() => access(path.join(cwd, name)));
 }
 for (const keep of ['public/assets/a.png', 'remotion/src/video.tsx', 'previews/p.mp4', 'review/versions/s02/V001.mp4', '.studio/storyboard.json']) {
  await access(path.join(cwd, keep));
 }
 assert.deepEqual(await cleanupJobTempDirs(cwd), []);
});

test('工作目录审计只报告非约定条目，不删除任何文件', async t => {
 const cwd = await mkdtemp(path.join(os.tmpdir(), 'audit-workspace-'));
 t.after(() => rm(cwd, {recursive: true, force: true}));
 for (const keep of ['creative-plan.json', 'storyboard.json', 'studio-artifacts.json', 'remotion/src/video.tsx', 'skills_producer/DESIGN.md', 'skills_producer/shotbook.md', 'skills_producer/design-keyframes/s01/01.jpg', 'skills_producer/context/asset-manifest.json', 'public/assets/a.png', 'review/versions/s01/V001.mp4', 'out/qa/check.jpg']) {
  await mkdir(path.dirname(path.join(cwd, keep)), {recursive: true});
  await writeFile(path.join(cwd, keep), 'keep');
 }
 for (const stray of ['plates.py', 'preview.cjs', '审图.html', '总览.jpg']) await writeFile(path.join(cwd, stray), 'stray');
 await mkdir(path.join(cwd, '00_本期控制'), {recursive: true});
 await mkdir(path.join(cwd, '03_视觉设计'), {recursive: true});
 const {unexpected} = await auditWorkspace(cwd);
 assert.deepEqual(unexpected, ['preview.cjs', 'plates.py', '审图.html', '总览.jpg'].sort());
 // Audit is read-only.
 for (const stray of ['plates.py', 'preview.cjs', '审图.html', '总览.jpg']) await access(path.join(cwd, stray));
 await access(path.join(cwd, '00_本期控制'));
});

test('原生工程 public/assets 用相对软链镜像平台素材，相同副本迁移到临时目录，不同副本保留', async t => {
 const cwd = await mkdtemp(path.join(os.tmpdir(), 'native-public-'));
 t.after(() => rm(cwd, {recursive: true, force: true}));
 await mkdir(path.join(cwd, 'public/assets/new-002'), {recursive: true});
 await writeFile(path.join(cwd, 'public/assets/new-002/a.png'), 'asset');
 await writeFile(path.join(cwd, 'studio-artifacts.json'), JSON.stringify({storyboard: 'storyboard.json', remotion: {root: 'remotion', entry: 'src/index.tsx'}}));
 assert.equal(await ensureNativePublicAssets(cwd), 'linked');
 const link = path.join(cwd, 'remotion/public/assets');
 assert.ok((await lstat(link)).isSymbolicLink());
 assert.equal(await readlink(link), '../../public/assets');
 assert.equal(await ensureNativePublicAssets(cwd), 'unchanged');

 // Identical copied tree is migrated into .studio-tmp and replaced by the link.
 await rm(link, {force: true});
 await mkdir(path.join(cwd, 'remotion/public/assets/new-002'), {recursive: true});
 await writeFile(path.join(cwd, 'remotion/public/assets/new-002/a.png'), 'asset');
 assert.equal(await ensureNativePublicAssets(cwd), 'migrated');
 assert.ok((await lstat(link)).isSymbolicLink());

 // A differing copy is left untouched (agent might have extra native assets).
 await rm(link, {force: true});
 await mkdir(path.join(cwd, 'remotion/public/assets/new-002'), {recursive: true});
 await writeFile(path.join(cwd, 'remotion/public/assets/new-002/a.png'), 'different');
 assert.equal(await ensureNativePublicAssets(cwd), 'unchanged');
 assert.ok((await lstat(link)).isDirectory());
});


test('根目录按用途分区：旧散落产物被审计点名，新分区不报异常', async t => {
 const cwd = await mkdtemp(path.join(os.tmpdir(), 'audit-layout-'));
 t.after(() => rm(cwd, {recursive: true, force: true}));
 for (const keep of ['creative-plan.json', 'creative-script.json', 'storyboard.json', 'studio-artifacts.json', 'skills_producer/DESIGN.md', 'skills_producer/shotbook.md', 'skills_producer/design-keyframes/s01/01.jpg', 'skills_producer/context/asset-manifest.json', 'skills_producer/context/asset-finder.json', 'public/assets/a.png', 'remotion/src/video.tsx']) {
  await mkdir(path.dirname(path.join(cwd, keep)), {recursive: true});
  await writeFile(path.join(cwd, keep), 'ok');
 }
 for (const legacy of ['DESIGN.md', 'plan.json', 'approved-plan.json', 'asset-manifest.json', 'asset-finder.mjs', 'agent-transcript.log']) await writeFile(path.join(cwd, legacy), 'legacy');
 await mkdir(path.join(cwd, 'design-keyframes/s01'), {recursive: true});
 await writeFile(path.join(cwd, 'design-keyframes/s01/01.jpg'), 'legacy');
 const {unexpected} = await auditWorkspace(cwd);
 assert.deepEqual(unexpected, ['DESIGN.md', 'agent-transcript.log', 'approved-plan.json', 'asset-finder.mjs', 'asset-manifest.json', 'design-keyframes/', 'plan.json'].sort());
});

test('旧项目常见 Skill 原生目录与元数据不再被误报为散落文件', async t => {
 const cwd = await mkdtemp(path.join(os.tmpdir(), 'audit-legacy-'));
 t.after(() => rm(cwd, {recursive: true, force: true}));
 for (const keep of ['SHOTBOOK.md', 'script.json', 'semantics.json', 'sources.md', 'assets/a.png', 'audio/a.wav', 'qa/a.jpg', 'scripts/check.cjs']) {
  await mkdir(path.dirname(path.join(cwd, keep)), {recursive: true});
  await writeFile(path.join(cwd, keep), 'legacy');
 }
 const {unexpected} = await auditWorkspace(cwd);
 assert.deepEqual(unexpected, []);
 await writeFile(path.join(cwd, 'plates.py'), 'stray');
 assert.deepEqual((await auditWorkspace(cwd)).unexpected, ['plates.py']);
});

test('生命周期保留全部批准历史与最新候选，仅回收无引用预览和临时凭据副本',async t=>{
 const cwd=await mkdtemp(path.join(os.tmpdir(),'mv-cleanup-protected-'));t.after(()=>rm(cwd,{recursive:true,force:true}));
 const runtime=runtimeRoot(cwd);t.after(()=>rm(runtime,{recursive:true,force:true}));
 for(const relative of ['previews/approved.mp4','previews/old.mp4','previews/latest.mp4','.studio/live-previews/approved/player/index.html','.studio/live-previews/old/player/index.html','.studio/live-previews/latest/player/index.html']){
  const file=path.join(cwd,relative);await mkdir(path.dirname(file),{recursive:true});await writeFile(file,'synthetic fixture');await new Promise(r=>setTimeout(r,10));
 }
 for(const relative of ['codex-state/auth.json','codex-state/config.toml','codex-state/sessions/keep.jsonl']){
  const file=path.join(runtime,relative);await mkdir(path.dirname(file),{recursive:true});await writeFile(file,'synthetic fixture');
 }
 assert.deepEqual(await cleanupProjectPreviews(cwd,{keep:0}),[],'未知引用清单不得删除');
 await cleanupProjectPreviews(cwd,{keep:1,protectedJobIds:['approved']});
 await access(path.join(cwd,'previews/approved.mp4'));await access(path.join(cwd,'.studio/live-previews/approved/player/index.html'));
 await access(path.join(cwd,'previews/latest.mp4'));await assert.rejects(access(path.join(cwd,'previews/old.mp4')));
 await cleanupJobTempDirs(cwd,{credentials:true});
 await assert.rejects(access(path.join(runtime,'codex-state/auth.json')));await assert.rejects(access(path.join(runtime,'codex-state/config.toml')));
 await access(path.join(runtime,'codex-state/sessions/keep.jsonl'));
});
