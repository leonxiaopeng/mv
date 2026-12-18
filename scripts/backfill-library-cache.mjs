#!/usr/bin/env node
// 把已有项目的检索素材(found/)、字体、音频与公开素材目录补录进公共素材库缓存 data/library/cache，
// 并重新生成给后续任务使用的索引 data/library/cache/index.json。
// 只新增/合并素材库记录，不修改项目、任务或审批记录；同一文件按内容哈希去重。
// 用法：node scripts/backfill-library-cache.mjs [--dry-run]
import {existsSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {Store} from '../apps/server/src/database/store.ts';
import {LibraryManager} from '../apps/server/src/library/manager.ts';
import {ingestProjectIntoLibraries,libraryIndexPath,refreshLibraryDerived,writeLibraryIndex} from '../apps/server/src/library/cache.ts';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const dryRun=process.argv.includes('--dry-run');
if(!existsSync(path.join(root,'data/studio.db'))){console.error('未找到 data/studio.db');process.exit(1)}
const store=new Store(path.join(root,'data'));
const library=new LibraryManager({store,root:path.join(root,'data/library')});
if(dryRun){
 const projects=store.list();
 let candidates=0;
 for(const project of projects){
  const folder=project.sourceFolder||project.id;
  for(const dir of [path.join(root,'data/uploads',folder,'found'),path.join(root,'projects',folder,'assets'),path.join(root,'projects',folder,'audio')])if(existsSync(dir))candidates++;
 }
 console.log(`试运行：${projects.length} 个项目，${candidates} 个目录待补录；现有素材库 ${store.libraryAssets().length} 条`);
 process.exit(0);
}
let added=0,deduplicated=0;
for(const project of store.list()){
 const folder=project.sourceFolder||project.id;
 const projectDir=path.join(root,'projects',folder);
 if(!existsSync(projectDir))continue;
 try{
  const result=await ingestProjectIntoLibraries({library,project,projectDir,uploadsRoot:path.join(root,'data/uploads'),onLog:()=>{}});
  added+=result.added;deduplicated+=result.deduplicated;
  console.log(`${project.title||project.id}（${folder}）：新增 ${result.added}，去重合并 ${result.deduplicated}`);
 }catch(error){console.log(`${project.title||project.id}：跳过（${error.message}）`)}
}
await refreshLibraryDerived({library});
const index=await writeLibraryIndex({library,root:library.root});
console.log(`完成：新增 ${added}，合并 ${deduplicated}；素材库共 ${store.libraryAssets().length} 条，索引 ${index.entries.length} 条，字体 ${index.fonts.length} 个 → ${path.relative(root,libraryIndexPath(library.root))}`);
store.db.close();
