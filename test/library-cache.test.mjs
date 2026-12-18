import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,writeFile,rm,access} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Store} from '../apps/server/src/database/store.ts';
import {LibraryManager,classifyLibraryKind,fontFamilyOf,isFoundationArtifact} from '../apps/server/src/library/manager.ts';
import {absorbStageIntoLibrary,finalizeSvgAsset,makePngPrimary,prepareFontAsset,writeLibraryIndex,libraryIndexPath} from '../apps/server/src/library/cache.ts';
import {libraryRoutes} from '../apps/server/src/routes/library.ts';

const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Z1f8AAAAASUVORK5CYII=','base64');
const hasRsvg=()=>{try{return existsSync('/opt/homebrew/bin/rsvg-convert')||existsSync('/usr/local/bin/rsvg-convert')||existsSync('/usr/bin/rsvg-convert')}catch{return false}};

async function setup(t){
 const dir=await mkdtemp(path.join(os.tmpdir(),'library-cache-test-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const store=new Store(path.join(dir,'data'));t.after(()=>store.db.close());
 const root=path.join(dir,'data/library');
 const library=new LibraryManager({store,root});
 return {dir,store,library,root};
}

test('字体按字体类型入库，带字体族、权重与 @font-face，不靠 ffprobe',()=>{
 assert.equal(classifyLibraryKind('public/fonts/MaShanZheng-Regular.ttf'),'font');
 assert.equal(classifyLibraryKind('fonts/Bold.woff2'),'font');
 assert.equal(fontFamilyOf('MaShanZheng-Regular.ttf'),'MaShanZheng');
 assert.equal(fontFamilyOf('NotoSansSC-VF.otf'),'NotoSansSC');
});

test('字体入库后可生成 @font-face 与缓存副本，并通过索引提供给后续任务',async t=>{
 const {dir,store,library,root}=await setup(t);
 const input=path.join(dir,'in');await mkdir(input,{recursive:true});
 const font=path.join(input,'DemoSans-Bold.ttf');await writeFile(font,Buffer.concat([Buffer.from([0,1,0,0]),Buffer.alloc(64,3)]));
 const {asset}=await library.ingestFile({file:font,origin:'upload',projectId:'p1',projectTitle:'演示',source:{relativePath:'public/fonts/DemoSans-Bold.ttf',store:'library'}});
 assert.equal(asset.kind,'font');
 assert.equal(asset.metadata.family,'DemoSans');
 assert.equal(asset.metadata.weight,'700');
 assert.match(asset.css,/@font-face\{font-family:"DemoSans".+format\("truetype"\)/);
 await prepareFontAsset({library,asset});
 assert.ok(existsSync(path.join(root,asset.metadata.cache.file)));
 const index=await writeLibraryIndex({library,root});
 assert.equal(index.fonts.length,1);
 assert.equal(index.fonts[0].family,'DemoSans');
 assert.equal(index.fonts[0].weight,'700');
 const onDisk=JSON.parse(await readFile(libraryIndexPath(root),'utf8'));
 assert.equal(onDisk.fonts[0].file,'cache/fonts/DemoSans.ttf');
 await access(path.join(dir,'data/library/cache/fonts/DemoSans.ttf'));
 assert.equal(store.libraryAssets().length,1);
});

test('路径里的用户内容(输入副本/QA/关键帧底稿)与可复用素材区分',async t=>{
 assert.ok(isFoundationArtifact('design-keyframes/s01/01-入场.png'));
 assert.ok(isFoundationArtifact('out/qa/s01_f0.png'));
 assert.ok(isFoundationArtifact('layout/s02.png'));
 assert.ok(!isFoundationArtifact('public/assets/images/logo.png'));
 assert.ok(!isFoundationArtifact('public/fonts/Demo.ttf'));
 const {library}=await setup(t);
 const dir=await mkdtemp(path.join(os.tmpdir(),'found-dir-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const uploads=path.join(dir,'uploads');
 const found=path.join(uploads,'video-001/found/iconify');
 await mkdir(found,{recursive:true});
 await writeFile(path.join(found,'logos-x-1234abcd.png'),png);
 await mkdir(path.join(uploads,'video-001/found/openverse'),{recursive:true});
 await writeFile(path.join(uploads,'video-001/found/openverse/photo-1.png'),Buffer.concat([png,Buffer.from('x')]));
 const result=await library.ingestDirectory({dir:uploads,allowedRoot:uploads,origin:'provider',projectId:'p1',projectTitle:'演示',store:'library'});
 assert.equal(result.added.length,2);
 assert.ok(result.added.every(asset=>asset.kind==='image'));
 assert.ok(result.added.every(asset=>asset.sources[0].store==='library'&&asset.sources[0].origin==='provider'));
});

test('含 Logo 的检索结果再次命中时合并来源信息，并排出更高质量副本',async t=>{
 const {dir,store,library}=await setup(t);
 const input=path.join(dir,'in');await mkdir(input,{recursive:true});
 const thumb=path.join(input,'logo-thumb.png');await writeFile(thumb,png);
 const provenance={provider:'iconify',iconify:'logos:openai',sourceUrl:'https://api.iconify.design/logos/openai.svg',pageUrl:'https://icon-sets.iconify.design/logos/openai/',query:'openai logo',license:{status:'pending_review',note:'logos: CC0'}};
 const first=await library.ingestFile({file:thumb,origin:'provider',license:{status:'pending_review',note:'待核实'},source:{store:'project',provider:'iconify',url:provenance.pageUrl,relativePath:'found/iconify/openai.png'}});
 assert.equal(first.asset.provenance,undefined);
 const second=await library.ingestFile({file:thumb,origin:'provider',license:{status:'pending_review',note:'logos: CC0'},provenance,source:{store:'library',provider:'iconify',url:provenance.sourceUrl,licenseNote:'logos: CC0'}});
 assert.equal(second.deduplicated,true);
 assert.equal(second.asset.provenance.iconify,'logos:openai');
 assert.equal(second.asset.license.note,'logos: CC0');
 assert.equal(second.asset.sources[0].store,'library');
 const entries=library.indexEntries({}).entries;
 assert.equal(entries.length,1);
 assert.equal(entries[0].source.sourceUrl,'https://api.iconify.design/logos/openai.svg');
 assert.equal(entries[0].source.query,'openai logo');
 assert.equal(store.libraryAssets().length,1);
});

test('矢量 SVG 原图与栅格缩略图指向同一素材，矢量预览排在前面',async t=>{
 const {dir,store,library,root}=await setup(t);
 const provenance={provider:'iconify',iconify:'logos:openai',sourceUrl:'https://api.iconify.design/logos/openai.svg',pageUrl:'https://icon-sets.iconify.design/logos/openai/',width:64,height:64,license:{status:'pending_review',note:'logos: CC0'}};
 const svgRec=await finalizeSvgAsset({library,svg:'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10" fill="#000"/></svg>',title:'logos:openai',provenance,license:provenance.license,width:64,height:64});
 assert.equal(svgRec.mime,'image/svg+xml');
 assert.equal(svgRec.provenance.iconify,'logos:openai');
 if(hasRsvg()){
  assert.ok(svgRec.metadata.rasters.png);
  const primary=makePngPrimary({library,svgRecord:svgRec});
  assert.equal(primary.mime,'image/png');
  assert.equal(primary.metadata.sourcedSvg.id,svgRec.id);
  assert.equal(primary.quality.vector,true);
  // The SVG companion is not listed twice in the index.
  const entries=library.indexEntries({}).entries;
  assert.equal(entries.length,1);
  assert.equal(entries[0].id,primary.id);
  // Removing the primary removes its SVG companion too.
  const svgFile=path.join(root,svgRec.file);
  await library.remove(primary.id);
  assert.ok(!existsSync(svgFile));
 }else{
  assert.equal(library.indexEntries({}).entries.length,1);
 }
 assert.equal(store.libraryAssets().filter(a=>a.kind==='image').length,hasRsvg()?0:1);
});

test('阶段结束收录：上传目录 found、项目字体与音频进入公共库，底稿不进入索引',async t=>{
 const {dir,store,library,root}=await setup(t);
 const projectDir=path.join(dir,'projects/video-009'),cwd=path.join(projectDir,'scenes/job1'),uploadsRoot=path.join(dir,'uploads');
 await mkdir(cwd,{recursive:true});
 // Agent workspace: a downloaded sfx (curl) and a keyframe sheet.
 await mkdir(path.join(cwd,'remotion/public/sfx'),{recursive:true});
 await writeFile(path.join(cwd,'remotion/public/sfx/pop.mp3'),'fake-mp3-pop');
 await mkdir(path.join(cwd,'design-keyframes/s01'),{recursive:true});
 await writeFile(path.join(cwd,'design-keyframes/s01/01.png'),Buffer.concat([png,Buffer.from('kf')]));
 // Upload folder: found icon with metadata + a font.
 const rel='video-009/found/iconify/openai-abcd1234.png';
 const file=path.join(cwd,'public/assets',...rel.split('/'));
 await mkdir(path.dirname(file),{recursive:true});await writeFile(file,png);
 await writeFile(path.join(cwd,'found-assets.json'),JSON.stringify([{relativePath:rel,title:'logos:openai',provider:'iconify',iconify:'logos:openai',kind:'image',url:'https://api.iconify.design/logos/openai.svg',pageUrl:'https://icon-sets.iconify.design/logos/openai/',query:'openai logo',license:{status:'pending_review',note:'logos: CC0'},width:64,height:64,acquiredAt:'2026-12-17T00:00:00.000Z'}]));
 await mkdir(path.join(uploadsRoot,'video-009/fonts'),{recursive:true});
 await writeFile(path.join(uploadsRoot,'video-009/fonts/DemoSans-Bold.ttf'),Buffer.concat([Buffer.from([0,1,0,0]),Buffer.alloc(64,3)]));
 const project={id:'p9',title:'演示',sourceFolder:'video-009',assets:[],assetNeeds:[{id:'n1',status:'to_retrieve'}],assetManifest:{schemaVersion:1,assets:[]},config:{storyboard:{agent:'codex',skill:'video-table'}}};
 const summary=await absorbStageIntoLibrary({library,project,cwd,projectDir,uploadsRoot,job:{id:'j1',stage:'storyboard'},onLog:()=>{}});
 assert.ok(summary.found>=1,JSON.stringify(summary));
 const all=store.libraryAssets();
 const icon=all.find(asset=>asset.provenance?.iconify==='logos:openai');
 assert.ok(icon,JSON.stringify(all.map(a=>[a.kind,a.mime,a.title,a.provenance])));
 assert.equal(icon.sources[0].provider,'iconify');
 assert.match(icon.license.note,/logos: CC0/);
 assert.ok(all.some(asset=>asset.kind==='font'&&asset.metadata?.family==='DemoSans'));
 assert.ok(all.some(asset=>asset.kind==='sfx'&&asset.title==='pop.mp3'),JSON.stringify(all.map(a=>[a.kind,a.title,JSON.stringify(a.sources?.[0]?.relativePath)])));
 const keyframe=all.find(asset=>asset.title==='01.png');
 assert.ok(keyframe&&keyframe.status==='rejected'&&keyframe.tags.includes('工作底稿'));
 await writeLibraryIndex({library,root});
 const index=JSON.parse(await readFile(libraryIndexPath(root),'utf8'));
 assert.ok(!index.entries.some(entry=>entry.title==='01.png'));
 assert.ok(index.entries.some(entry=>entry.kind==='image'&&entry.source?.iconify==='logos:openai'));
 assert.ok(index.fonts.some(font=>font.family==='DemoSans'));
 // The workspace copy carries a sourceFile for later reuse.
 const sfx=all.find(asset=>asset.title==='pop.mp3');
 assert.ok(sfx.sources.some(source=>source.sourceFile&&existsSync(source.sourceFile)));
 // A rejected index entry is never listed.
 assert.ok(index.entries.every(entry=>entry.status!=='rejected'));
});

test('素材库条目可一键复用到另一个项目的上传目录并写入素材清单',async t=>{
 const {dir,store,library}=await setup(t);
 const uploadsRoot=path.join(dir,'uploads');
 await mkdir(path.join(uploadsRoot,'f1/fonts'),{recursive:true});
 const font=path.join(uploadsRoot,'f1/fonts/Demo-Bold.ttf');await writeFile(font,Buffer.concat([Buffer.from([0,1,0,0]),Buffer.alloc(64,3)]));
 const {asset}=await library.ingestFile({file:font,kind:'font',title:'Demo',origin:'upload',projectId:'u',source:{relativePath:'f1/fonts/Demo-Bold.ttf',store:'library'}});
 await prepareFontAsset({library,asset});
 const project={id:'p2',title:'复用',sourceFolder:'f1',assets:[],assetManifest:{schemaVersion:1,assets:[]},config:{}};store.save(project);
 const workflow={root:path.join(dir,'projects'),projectDirFor:p=>path.join(dir,'projects',p.id),refreshAssetManifestFile:async()=>{}};
 let out=null;
 const handled=await libraryRoutes({req:{method:'POST'},res:{},url:new URL('http://x/api/library/'+asset.id+'/export'),parts:['api','library',asset.id,'export'],library,json:(_r,_s,payload)=>{out=payload},body:async()=>Buffer.from(JSON.stringify({projectId:'p2'})),store,workflow,uploadsRoot});
 assert.equal(handled,true);
 assert.equal(out.asset.type,'font');
 assert.equal(out.asset.analysisStatus,'probed');
 assert.equal(out.asset.relativePath,'f1/found/library/fonts/Demo/'+path.basename(asset.metadata.cache.file));
 await access(out.asset.path);
 assert.equal(store.get('p2').assets.length,1);
 assert.equal(store.get('p2').assetManifest.assets.length,1);
 assert.equal(library.get(asset.id).usageCount,1);
});
