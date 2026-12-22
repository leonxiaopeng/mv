import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,rm,stat} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {compressQaImage} from '../apps/server/src/artifacts/qa-images.ts';
import {run} from '../apps/server/src/agents/process.ts';

async function bigPng(dir){
 const file=path.join(dir,'s01_f0.png');
 await run('ffmpeg',['-y','-loglevel','error','-f','lavfi','-i','testsrc2=size=1080x1920:rate=1','-frames:v','1',file]);
 return file;
}

test('大尺寸 QA 图片只生成小缩略图，原图保留',async t=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),'qa-img-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 await mkdir(path.join(dir,'remotion/out/qa'),{recursive:true});
 const file=await bigPng(path.join(dir,'remotion/out/qa'));
 const bytes=await readFile(file);const before=bytes.length;
 assert.ok(before>150*1024,`fixture should be large: ${before}`);
 const result=await compressQaImage(file,{maxWidth:360,threshold:150*1024});
 assert.equal(result.compressed,true);
 assert.equal(result.size,before);assert.deepEqual(await readFile(file),bytes);
 assert.ok(result.thumb&&result.thumb.endsWith('.thumb.jpg'));
 const thumbInfo=await stat(result.thumb);
 assert.ok(thumbInfo.size<80*1024,`thumb ${thumbInfo.size}`);
 const probe=JSON.parse(await run('ffprobe',['-v','error','-select_streams','v:0','-show_entries','stream=width','-of','json',result.thumb]));
 assert.ok(probe.streams[0].width<=360);
});
