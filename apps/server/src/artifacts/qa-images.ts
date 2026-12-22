import {stat} from 'node:fs/promises';
import path from 'node:path';
import {run} from '../agents/process.ts';

const rasterExts=new Set(['.png','.jpg','.jpeg','.webp']);
export async function compressQaImage(file:string,{maxWidth=360,threshold=150*1024,thumb=true}:{maxWidth?:number;threshold?:number;thumb?:boolean}={}){
 const info=await stat(file);
 const ext=path.extname(file).toLowerCase();
 if(!rasterExts.has(ext)||info.size<=threshold)return {compressed:false,thumb:null,thumbSize:0,originalSize:info.size,size:info.size};
 const dir=path.dirname(file);
 const thumbFile=thumb?path.join(dir,path.basename(file,ext)+'.thumb.jpg'):null;
 if(!thumbFile||file.endsWith('.thumb.jpg'))return {compressed:false,thumb:null,thumbSize:0,originalSize:info.size,size:info.size};
 const scale=`scale=${maxWidth}:-2:force_original_aspect_ratio=decrease`;
 await run('ffmpeg',['-y','-loglevel','error','-i',file,'-vf',scale,'-frames:v','1','-q:v','4',thumbFile]);
 return {compressed:true,thumb:thumbFile,thumbSize:(await stat(thumbFile)).size,originalSize:info.size,size:info.size};
}
