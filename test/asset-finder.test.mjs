import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,writeFile,rm,access} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {assertPublicUrl,saveMedia,main} from '../scripts/asset-finder.mjs';
import {ingestFoundAssets} from '../apps/server/src/workflow/found-assets.ts';

const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Z1f8AAAAASUVORK5CYII=','base64');

test('素材检索工具只允许公开地址，且下载文件落在当前项目上传目录下',async t=>{
 assert.equal(assertPublicUrl('https://api.openverse.org/v1/images/').hostname,'api.openverse.org');
 assert.throws(()=>assertPublicUrl('http://127.0.0.1:5173/x'),/本机或内网/);
 assert.throws(()=>assertPublicUrl('file:///etc/passwd'),/http\/https/);
 assert.throws(()=>assertPublicUrl('https://user:pass@example.com/a.png'),/用户名或密码/);
 const cwd=await mkdtemp(path.join(os.tmpdir(),'asset-finder-'));t.after(()=>rm(cwd,{recursive:true,force:true}));
 await writeFile(path.join(cwd,'.asset-finder.json'),JSON.stringify({prefix:'video-001'}));
 const record=await saveMedia(cwd,{buffer:png,mime:'image/png',url:'https://example.com/cover.png',provider:'openverse',kind:'image',title:'cover',pageUrl:'https://example.com/page',query:'data center',needId:'n1',license:{status:'pending_review',note:'CC0'}});
 assert.match(record.relativePath,/^video-001\/found\/openverse\/cover-[0-9a-f]{8}\.png$/);
 await access(path.join(cwd,'public/assets',...record.relativePath.split('/')));
 const list=JSON.parse(await readFile(path.join(cwd,'found-assets.json'),'utf8'));
 assert.equal(list.length,1);assert.equal(list[0].needId,'n1');assert.equal(list[0].provider,'openverse');
});

test('平台把 Agent 检索到的素材收录进当前项目独立的素材清单和上传目录',async t=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),'found-ingest-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const projectId='p1',projectDir=path.join(dir,'projects',projectId),cwd=path.join(projectDir,'scenes','job1'),uploadsRoot=path.join(dir,'uploads');
 const relative='video-001/found/openverse/cover-abcd1234.png';
 const file=path.join(cwd,'public/assets',...relative.split('/'));
 await mkdir(path.dirname(file),{recursive:true});await writeFile(file,png);
 await writeFile(path.join(cwd,'found-assets.json'),JSON.stringify([{relativePath:relative,title:'Team cover',provider:'openverse',kind:'image',url:'https://img.example.com/cover.png',pageUrl:'https://example.com/photo',query:'team collaboration',needId:'n1',license:{status:'pending_review',note:'CC0 1.0'},width:1200,height:800,acquiredAt:'2026-12-15T00:00:00.000Z'}]));
 const project={id:projectId,sourceFolder:'video-001',assets:[],assetNeeds:[{id:'n1',status:'to_retrieve'}],assetManifest:{schemaVersion:1,assets:[]}};
 const added=await ingestFoundAssets({project,cwd,projectDir,uploadsRoot});
 assert.equal(added.length,1);
 const record=added[0];
 assert.equal(record.relativePath,relative);
 assert.equal(record.needId,'n1');
 assert.equal(record.source.provider,'openverse');
 assert.equal(record.source.query,'team collaboration');
 assert.equal(record.license.status,'pending_review');
 assert.equal(record.metadata.title,'Team cover');
 assert.equal(project.assetManifest.assets.length,1);
 assert.equal(project.assets[0].origin,'agent_found');
 assert.equal(project.assets[0].relativePath,relative);
 assert.equal(project.assetNeeds[0].status,'existing');
 assert.equal(project.assetNeeds[0].matchedAssetId,record.id);
 await access(path.join(uploadsRoot,...relative.split('/')));
 assert.equal(record.path,path.join(uploadsRoot,...relative.split('/')));
 const again=await ingestFoundAssets({project,cwd,projectDir,uploadsRoot});
 assert.equal(again.length,0);
});
