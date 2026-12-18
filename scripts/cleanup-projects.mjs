#!/usr/bin/env node
// 清理 projects/<id> 下可再生的运行临时目录（.studio-tmp / .studio-home / .studio-cache / .studio-render）。
// 不动素材、源码、previews、review 版本快照、审批 JSON 和 output。
// 用法：node scripts/cleanup-projects.mjs [项目名…] [--all] [--dry-run]
import {readdir, lstat} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {cleanupJobTempDirs, JOB_TEMP_DIRS} from '../apps/server/src/workflow/cleanup.ts';
import {auditWorkspace} from '../apps/server/src/workflow/hygiene.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const projectsRoot = path.join(root, 'projects');
const argv = process.argv.slice(2);
const dryRun = argv.includes('--dry-run');
const all = argv.includes('--all');
const names = argv.filter(arg => !arg.startsWith('--'));
if (!all && !names.length) {
 console.log(`用法：node scripts/cleanup-projects.mjs <项目名…> | --all [--dry-run]\n将清理每个项目下的：${JOB_TEMP_DIRS.join('、')}`);
 process.exit(1);
}
const entries = all ? (await readdir(projectsRoot, {withFileTypes: true})).filter(e => e.isDirectory()).map(e => e.name) : names;
const mb = bytes => `${(bytes / 1024 / 1024).toFixed(1)}MB`;
let total = 0;
for (const name of entries) {
 const dir = path.join(projectsRoot, name);
 try { if (!(await lstat(dir)).isDirectory()) throw new Error('不是目录'); }
 catch (error) { console.error(`跳过 ${name}：${error.message}`); continue; }
 const removed = await cleanupJobTempDirs(dir, {dryRun});
 const bytes = removed.reduce((sum, item) => sum + item.bytes, 0);
 total += bytes;
 const {unexpected} = await auditWorkspace(dir);
 if (!removed.length) console.log(`${name}：没有运行临时目录`);
 else console.log(`${name}：${dryRun ? '将清理' : '已清理'} ${removed.map(item => `${item.name}(${mb(item.bytes)})`).join('、')}，共 ${mb(bytes)}`);
 if (unexpected.length) console.log(`  根目录非约定条目（未删除，需确认）：${unexpected.join('、')}`);
}
console.log(`合计 ${dryRun ? '可释放' : '已释放'} ${mb(total)}`);
