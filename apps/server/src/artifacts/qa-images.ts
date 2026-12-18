import {watch} from 'node:fs';
import {mkdir,readdir,rename,rm,stat} from 'node:fs/promises';
import path from 'node:path';
import {run} from '../agents/process.ts';

const rasterExts=new Set(['.png','.jpg','.jpeg','.webp']);
const skippedDirs=new Set(['node_modules','.git','public','keyframes','design-keyframes','skills_producer','ai_runtime','.studio-render','.studio-thumbs','player']);

/** QA stills are verification images, not deliverable assets. Only compress
 *  images in QA/stills directories so user material and final design frames
 *  keep their original quality. */
export function isQaImagePath(relative:string){
 const normalized=relative.replace(/\\/g,'/').replace(/^\.?\//,'');
 if(!rasterExts.has(path.extname(normalized).toLowerCase()))return false;
 const segments=normalized.split('/').slice(0,-1).map(part=>part.toLowerCase());
 if(segments.some(part=>['public','assets','keyframes','design-keyframes','node_modules','skills_producer','ai_runtime'].includes(part)))return false;
 return segments.some(part=>part==='qa'||part==='stills'||part==='.qa');
}

export async function compressQaImage(file:string,{maxWidth=360,threshold=150*1024,thumb=true}:{maxWidth?:number;threshold?:number;thumb?:boolean}={}){
 const info=await stat(file);
 const ext=path.extname(file).toLowerCase();
 if(!rasterExts.has(ext)||info.size<=threshold)return {compressed:false,thumb:null,thumbSize:0,originalSize:info.size,size:info.size};
 const dir=path.dirname(file);
 const thumbFile=thumb?path.join(dir,path.basename(file,ext)+'.thumb.jpg'):null;
 const scale=`scale=${maxWidth}:-2:force_original_aspect_ratio=decrease`;
 if(thumbFile)await run('ffmpeg',['-y','-loglevel','error','-i',file,'-vf',scale,'-frames:v','1','-q:v','4',thumbFile]);
 const temp=path.join(dir,`.studio-shrink-${process.pid}-${Date.now()}${ext}`);
 try{
  const encode=ext==='.png'?['-compression_level','9']:ext==='.webp'?['-quality','60']:['-q:v','5'];
  await run('ffmpeg',['-y','-loglevel','error','-i',file,'-vf',scale,'-frames:v','1',...encode,temp]);
  await rename(temp,file);
 }catch(error){await rm(temp,{force:true});throw error}
 const [after,thumbInfo]=await Promise.all([stat(file),thumbFile?stat(thumbFile).catch(()=>({size:0})):{size:0}]);
 return {compressed:true,thumb:thumbFile,thumbSize:thumbInfo.size,originalSize:info.size,size:after.size};
}

/** Watch the task working directory for QA stills as the agent renders or
 *  inspects them. Large frames are shrunk in place (same path and format) and
 *  a tiny sibling .thumb.jpg is written; close() waits for every pending job
 *  and does one final pass so artifact collection only sees small images. */
export function watchQaImages(root:string,{onLog=(text:string)=>{},maxWidth=360,threshold=150*1024}={}){
 let closed=false,chain:Promise<void>=Promise.resolve();
 const seen=new Map<string,string>(),queued=new Set<string>();
 const queue=(file:string)=>{
  if(closed||queued.has(file))return;queued.add(file);
  chain=chain.then(async()=>{
   queued.delete(file);
   try{
    const info=await stat(file).catch(()=>null);if(!info?.isFile())return;
    const relative=path.relative(root,file);
    if(!isQaImagePath(relative))return;
    const key=`${info.size}:${info.mtimeMs}`;
    if(seen.get(file)===key)return;
    seen.set(file,key);
    if(info.size<=threshold)return;
    const result=await compressQaImage(file,{maxWidth,threshold});
    if(result.compressed){
     const after=await stat(file).catch(()=>null);
     if(after)seen.set(file,`${after.size}:${after.mtimeMs}`);
     onLog(`\n[QA 图片] 已自动压缩 ${relative}：${Math.round(result.originalSize/1024)}KB → ${Math.round(result.size/1024)}KB${result.thumb?`，缩略图 ${path.relative(root,result.thumb)}（${Math.round(result.thumbSize/1024)}KB）`:''}\n`);
    }
   }catch(error:any){onLog(`\n[QA 图片] 压缩失败（不阻断任务）${path.relative(root,file)}：${error.message}\n`)}
  }).catch(()=>{});
 };
 const walk=async(dir:string)=>{
  let items;try{items=await readdir(dir,{withFileTypes:true})}catch{return}
  for(const item of items){
   if(item.isSymbolicLink())continue;
   const full=path.join(dir,item.name);
   if(item.isDirectory()){if(!skippedDirs.has(item.name))await walk(full)}
   else if(item.isFile()&&isQaImagePath(path.relative(root,full)))queue(full);
  }
 };
 const scan=async()=>{if(closed)return;await walk(root)};
 let watcher:any=null;
 try{watcher=watch(root,{recursive:true},(event,filename)=>{if(typeof filename==='string'&&isQaImagePath(filename))queue(path.join(root,filename))});watcher.on?.('error',()=>{})}catch{}
 const timer=setInterval(()=>{scan().catch(()=>{})},1500);timer.unref?.();
 scan().catch(()=>{});
 return {
  async close(){
   if(closed)return chain;
   closed=true;clearInterval(timer);try{watcher?.close()}catch{}
   await chain;
   const files:string[]=[];
   const collect=async(dir:string)=>{
    let items;try{items=await readdir(dir,{withFileTypes:true})}catch{return}
    for(const item of items){if(item.isSymbolicLink())continue;const full=path.join(dir,item.name);if(item.isDirectory()){if(!skippedDirs.has(item.name))await collect(full)}else if(item.isFile()&&isQaImagePath(path.relative(root,full)))files.push(full)}
   };
   await collect(root);
   closed=false;for(const file of files)queue(file);closed=true;
   await chain;
  },
 };
}
