import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm,readFile,stat,utimes} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {analyzeAsset,analyzeAssets,mergePlanInferences,missingAssetNotes} from '../apps/server/src/assets/analyzer.ts';
import {AssetProviderRegistry} from '../apps/server/src/assets/providers/registry.ts';
import {LocalAssetProvider,ManualAssetProvider} from '../apps/server/src/assets/providers/local.ts';
import {UploadAssetProvider} from '../apps/server/src/assets/providers/upload.ts';
import {WebAssetProvider,OpenverseAssetProvider,WebpageCaptureProvider} from '../apps/server/src/assets/providers/web.ts';
import {isAllowedDownloadUrl,isPrivateHost,licenseNeedsReview,kindFromMime,sanitizeName} from '../apps/server/src/assets/providers/shared.ts';

async function temp(t){const root=await mkdtemp(path.join(os.tmpdir(),'asset-'));t.after(()=>rm(root,{recursive:true,force:true}));return root}

test('文本、字幕与代码素材分类并提取客观信息',async t=>{
 const root=await temp(t);
 await writeFile(path.join(root,'讲稿.md'),'# 提纲\n第一段');
 await writeFile(path.join(root,'字幕.srt'),'1\n00:00:00,000 --> 00:00:02,500\n第一句\n\n2\n00:00:02,500 --> 00:00:05,000\n第二句\n');
 await writeFile(path.join(root,'main.go'),'package main\nfunc main(){}\n');
 const manifest=await analyzeAssets([
  {name:'讲稿.md',relativePath:'讲稿.md',path:path.join(root,'讲稿.md')},
  {name:'字幕.srt',relativePath:'字幕.srt',path:path.join(root,'字幕.srt')},
  {name:'main.go',relativePath:'src/main.go',path:path.join(root,'main.go')},
 ]);
 assert.deepEqual(manifest.assets.map(asset=>asset.type),['document','subtitle','code']);
 const subtitle=manifest.assets[1];
 assert.equal(subtitle.metadata.subtitleCues,2);
 assert.equal(subtitle.duration,5);
 assert.match(subtitle.metadata.textPreview,/第一句/);
 assert.equal(subtitle.analysisStatus,'probed');
 // Nothing is "analyzed" by inference: descriptions stay empty until backed.
 assert.equal(subtitle.description,'');
 assert.equal(subtitle.inference,null);
 assert.match(manifest.assets[0].metadata.textPreview,/提纲/);
});
test('无法读取的文件明确标记，不伪称已分析',async t=>{
 const root=await temp(t);
 const file=path.join(root,'broken.wav');
 await writeFile(file,'not really audio');
 const record=await analyzeAsset({name:'broken.wav',relativePath:'broken.wav',path:file});
 assert.equal(record.type,'audio');
 assert.equal(record.analysisStatus,'unreadable');
 assert.match(record.analysisError,/无法读取/);
 assert.equal(record.duration,null);
});
test('AI 推断只有在运行记录中出现读取证据时才标记为已验证',async t=>{
 const root=await temp(t);
 const file=path.join(root,'notes.md');
 await writeFile(file,'# 内容');
 const manifest=await analyzeAssets([{name:'notes.md',relativePath:'notes.md',path:file}]);
 const plan={schemaVersion:2,understanding:{summary:'x',assetNotes:[{path:'notes.md',note:'项目的口播提纲'}]},style:{direction:'x'},assets:{existing:[],needs:[]},scenes:[{id:'s1',purpose:'x',narration:'',visual:'x'}],skillSources:['SKILL.md']};
 const unverified=mergePlanInferences(structuredClone(manifest),plan,{transcript:'没有读过任何文件'});
 assert.equal(unverified.assets[0].description,'项目的口播提纲');
 assert.equal(unverified.assets[0].inference.verified,false);
 assert.equal(unverified.assets[0].analysisStatus,'probed');
 const verified=mergePlanInferences(structuredClone(manifest),plan,{transcript:'cat notes.md'});
 assert.equal(verified.assets[0].inference.verified,true);
 assert.equal(verified.assets[0].analysisStatus,'described');
});
test('素材清单提醒遗漏未说明的文件',async t=>{
 const root=await temp(t);
 await writeFile(path.join(root,'a.md'),'a');
 const manifest=await analyzeAssets([{name:'a.md',relativePath:'a.md',path:path.join(root,'a.md')}]);
 const plan={schemaVersion:2,understanding:{summary:'x',assetNotes:[]},style:{direction:'x'},assets:{existing:[],needs:[]},scenes:[{id:'s1',purpose:'x',narration:'',visual:'x'}],skillSources:['SKILL.md']};
 assert.deepEqual(missingAssetNotes(manifest,plan),['a.md']);
});
test('本地来源只在当前项目内检索并复用已分析素材',async t=>{
 const root=await temp(t);
 const uploads=path.join(root,'uploads');
 const projectId='p1';
 await mkdir(path.join(uploads,projectId,'图片'),{recursive:true});
 await writeFile(path.join(uploads,projectId,'图片','架构图.png'),'fake png');
 const project={id:projectId,assetManifest:{assets:[{id:'a1',type:'image',relativePath:'图片/架构图.png',path:path.join(uploads,projectId,'图片','架构图.png'),description:'系统架构图',license:{status:'user_owned'},duration:null}]}};
 const provider=new LocalAssetProvider({uploadsRoot:uploads,getProject:id=>id===projectId?project:null});
 const results=await provider.search({q:'架构',projectId});
 assert.equal(results.length,1);
 assert.equal(results[0].id,'local:a1');
 await assert.rejects(provider.search({q:'',projectId:'other'}).then(async list=>{throw new Error(list.length?'found something':'no project')}),/no project/);
});
test('手动补充文件通过检查后成为已分析素材',async t=>{
 const root=await temp(t);
 const manual=path.join(root,'p1','_manual');
 await mkdir(manual,{recursive:true});
 await writeFile(path.join(manual,'补充图.png'),'png bytes');
 const provider=new ManualAssetProvider({uploadsRoot:root});
 const candidates=await provider.search({q:'补充',projectId:'p1'});
 assert.equal(candidates.length,1);
 const record=await provider.acquire(candidates[0],{projectId:'p1',needId:'n1',uploadsRoot:root});
 assert.equal(record.type,'image');
 assert.equal(record.needId,'n1');
 assert.equal(record.license.status,'pending_review');
 // The original manual staging file stays put; the analyzed copy lives under 补充/.
 assert.ok((await readFile(path.join(root,'p1','_manual','补充图.png'))).length>0);
});
test('补充素材确认后落在所选上传目录的 found/ 下，并保留素材相对路径前缀',async t=>{
 const root=await temp(t);
 const uploads=path.join(root,'uploads');
 const manual=path.join(uploads,'video-001','_manual');
 await mkdir(manual,{recursive:true});
 await writeFile(path.join(manual,'架构图.png'),'png bytes');
 const project={id:'p1',sourceFolder:'video-001'};
 const provider=new ManualAssetProvider({uploadsRoot:uploads,getProject:id=>id==='p1'?project:null});
 const candidates=await provider.search({q:'架构',projectId:'p1'});
 const record=await provider.acquire(candidates[0],{projectId:'p1',project,needId:'n1',uploadsRoot:uploads});
 assert.equal(record.relativePath,'video-001/found/manual/架构图.png');
 assert.equal(record.path,path.join(uploads,'video-001','found','manual','架构图.png'));
 assert.equal(await readFile(path.join(uploads,'video-001','found','manual','架构图.png'),'utf8'),'png bytes');
});

test('用户上传补充素材不会声称由平台截图',async t=>{
 const root=await temp(t);
 await mkdir(path.join(root,'p1','_manual'),{recursive:true});
 await writeFile(path.join(root,'p1','_manual','登录页.png'),'png');
 const provider=new UploadAssetProvider();
 const candidate={id:'upload:1',provider:'upload',kind:'image',title:'登录页.png',url:'',metadata:{relativePath:'_manual/登录页.png'}};
 assert.equal((await provider.validate(candidate)).ok,true);
 const record=await provider.acquire(candidate,{projectId:'p1',uploadsRoot:root});
 assert.equal(record.source.kind,'user_upload');
 assert.equal(record.license.status,'user_owned');
});
test('网页来源拒绝本机/内网地址与非 http 协议',async()=>{
 const provider=new WebAssetProvider();
 const validate=async url=>(await provider.validate({id:'x',provider:'web',kind:'document',title:'x',url})).ok;
 assert.equal(await validate('file:///etc/passwd'),false);
 assert.equal(await validate('http://127.0.0.1:5173/admin'),false);
 assert.equal(await validate('http://192.168.1.5/x.png'),false);
 assert.equal(await validate('http://localhost/x.png'),false);
 assert.equal(isAllowedDownloadUrl('https://example.com/a.png'),true);
 assert.equal(isPrivateHost('10.0.0.2'),true);
});
test('网页下载把 HTML 当正文采集，不伪装成图片',async t=>{
 const provider=new WebAssetProvider();
 const original=globalThis.fetch;
 const calls=[];
 globalThis.fetch=async(url,options)=>{
  calls.push({url:String(url),method:options?.method||'GET'});
  if(options?.method==='HEAD')return new Response('',{status:200,headers:{'content-type':'text/html'}});
  return new Response('<html><head><title>T</title><script>x()</script></head><body><p>正文内容</p></body></html>',{status:200,headers:{'content-type':'text/html; charset=utf-8'}});
 };
 try{
  const root=await temp(t);
  const candidate={id:'web:1',provider:'web',kind:'document',title:'doc',url:'https://example.com/doc'};
  const record=await provider.acquire(candidate,{projectId:'p1',needId:'n1',uploadsRoot:root});
  assert.equal(record.type,'document');
  assert.ok(record.relativePath.endsWith('.txt'));
  assert.match(record.metadata.textPreview,/正文内容/);
  assert.doesNotMatch(record.metadata.textPreview,/x\(\)/);
 }finally{globalThis.fetch=original}
});
test('网页截图来源没有浏览器时明确失败，不生成假图',async t=>{
 const provider=new WebpageCaptureProvider();
 const originalTool=provider.tool;
 provider.tool=async()=>null;
 try{
  const available=await provider.available();
  assert.equal(available.ok,false);
  assert.match(available.detail,/puppeteer|playwright/);
  await assert.rejects(provider.acquire({id:'p',provider:'page-capture',kind:'image',title:'p',url:'https://example.com'},{projectId:'p1',uploadsRoot:await temp(t)}),/不能生成真实页面截图/);
 }finally{provider.tool=originalTool}
});
test('Openverse 含非商业限制的授权不能直接获取',async()=>{
 const provider=new OpenverseAssetProvider();
 const blocked=await provider.validate({id:'o:1',provider:'openverse',kind:'image',title:'t',url:'https://example.com/a.jpg',license:{status:'pending_review',note:'CC BY-NC 4.0'}});
 assert.equal(blocked.ok,false);
 assert.match(blocked.detail,/非商业/);
 const allowed=await provider.validate({id:'o:2',provider:'openverse',kind:'image',title:'t',url:'https://example.com/a.jpg',license:{status:'pending_review',note:'CC0 1.0'}});
 assert.equal(allowed.ok,true);
});
test('素材来源注册表统一执行校验与检索',async t=>{
 const root=await temp(t);
 const providers=new AssetProviderRegistry([new ManualAssetProvider({uploadsRoot:root})]);
 await mkdir(path.join(root,'p1','_manual'),{recursive:true});
 await writeFile(path.join(root,'p1','_manual','a.md'),'# 说明');
 const found=await providers.search({provider:'manual',q:'a',projectId:'p1'});
 assert.equal(found.length,1);
 assert.equal(found[0].validation.ok,true);
 const record=await providers.acquire({provider:'manual',candidate:found[0],projectId:'p1',needId:'n1',uploadsRoot:root});
 assert.equal(record.analysisStatus,'probed');
 const summaries=await providers.describe();
 assert.equal(summaries.length,1);
 assert.equal(summaries[0].capabilities.includes('search'),true);
});
test('素材路径与文件类型工具函数',()=>{
 assert.equal(kindFromMime('image/png','https://x/a'),'image');
 assert.equal(kindFromMime('application/octet-stream','https://x/a.csv'),'document');
 assert.equal(licenseNeedsReview('pending_review'),true);
 assert.equal(licenseNeedsReview('clear'),false);
 assert.equal(sanitizeName('a b/c.png'),'a-b-c.png');
});

import {assetManifestFor} from '../apps/server/src/assets/manifest.ts';
test('创作素材清单使用真实内容指纹，保留已缓存分析且识别同大小恢复 mtime 的修改',async t=>{
 const root=await temp(t),file=path.join(root,'notes.md');await writeFile(file,'abc');
 const project={assets:[{name:'notes.md',relativePath:'notes.md',path:file}]};
 const first=await assetManifestFor(project);assert.match(first.assets[0]._fingerprint,/^sha256:[a-f0-9]{64}$/);assert.equal(first.assets[0].metadata.textPreview,'abc');assert.equal(project.analysis,first);await assert.rejects(()=>stat(path.join(root,'skills_producer')));
 first.assets[0].description='已认可说明';
 const same=await assetManifestFor(project);assert.equal(same._fingerprint,first._fingerprint);assert.equal(same.assets[0].description,'已认可说明');
 const info=await stat(file);await writeFile(file,'xyz');await utimes(file,info.atime,info.mtime);
 const next=await assetManifestFor(project);assert.notEqual(next._fingerprint,first._fingerprint);assert.notEqual(next.assets[0]._fingerprint,first.assets[0]._fingerprint);assert.equal(next.assets[0].metadata.textPreview,'xyz');assert.equal(next.assets[0].description,'');
 project.assets=[];const empty=await assetManifestFor(project);assert.equal(empty.assets.length,0);assert.notEqual(empty._fingerprint,next._fingerprint);
});
