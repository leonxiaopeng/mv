#!/usr/bin/env node
import {compressQaImage} from '../apps/server/src/artifacts/qa-images.ts';

const files=process.argv.slice(2);
if(!files.length){
 console.error('用法: node scripts/qa-image-thumb.mjs <图片...>');
 process.exit(1);
}
for(const file of files){
 try{
  const result=await compressQaImage(file,{maxWidth:360,threshold:0});
  const target=result.thumb||file;
  console.log(`${file} -> ${target} (${Math.round(result.originalSize/1024)}KB → ${Math.round((result.thumbSize||result.size)/1024)}KB)`);
 }catch(error){
  console.error(`${file}: ${error.message}`);
  process.exitCode=1;
 }
}
