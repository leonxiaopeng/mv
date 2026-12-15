import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm,stat,copyFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {compressQaImage,isQaImagePath,watchQaImages} from '../apps/server/src/artifacts/qa-images.ts';
import {run} from '../apps/server/src/agents/process.ts';

async function bigPng(dir){
 const file=path.join(dir,'s01_f0.png');
 await run('ffmpeg',['-y','-loglevel','error','-f','lavfi','-i','testsrc2=size=1080x1920:rate=1','-frames:v','1',file]);
 return file;
}

test('只压缩 QA/stills 目录图片，不动用户素材与关键帧设计',()=>{
 assert.equal(isQaImagePath('remotion/out/qa/s01_f0.png'),true);
 assert.equal(isQaImagePath('out/stills/s02.jpg'),true);
 assert.equal(isQaImagePath('public/assets/cover.png'),false);
 assert.equal(isQaImagePath('design-keyframes/s01/01.svg'),false);
 assert.equal(isQaImagePath('remotion/out/qa/notes.txt'),false);
});

test('大尺寸 QA 图片被自动压缩并生成小缩略图',async t=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),'qa-img-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 await mkdir(path.join(dir,'remotion/out/qa'),{recursive:true});
 const file=await bigPng(path.join(dir,'remotion/out/qa'));
 const before=(await stat(file)).size;
 assert.ok(before>150*1024,`fixture should be large: ${before}`);
 const result=await compressQaImage(file,{maxWidth:360,threshold:150*1024});
 assert.equal(result.compressed,true);
 assert.ok(result.size<before/2,`${before} -> ${result.size}`);
 assert.ok(result.thumb&&result.thumb.endsWith('.thumb.jpg'));
 const thumbInfo=await stat(result.thumb);
 assert.ok(thumbInfo.size<80*1024,`thumb ${thumbInfo.size}`);
 const probe=JSON.parse(await run('ffprobe',['-v','error','-select_streams','v:0','-show_entries','stream=width','-of','json',result.thumb]));
 assert.ok(probe.streams[0].width<=360);
});

test('任务期间监听 QA 目录并自动压缩新渲染的大图',async t=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),'qa-watch-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const qaDir=path.join(dir,'remotion/out/qa');await mkdir(qaDir,{recursive:true});
 const source=await bigPng(dir);
 const target=path.join(qaDir,'s01_f12.png');
 const logs=[];
 const watcher=watchQaImages(dir,{threshold:150*1024,maxWidth:360,onLog:text=>logs.push(text)});
 await copyFile(source,target);
 await watcher.close();
 const size=(await stat(target)).size;
 assert.ok(size<300*1024,`watcher should shrink ${size}`);
 await stat(path.join(qaDir,'s01_f12.thumb.jpg'));
 assert.match(logs.join(''),/QA 图片.*自动压缩/);
});
