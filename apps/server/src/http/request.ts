import {createWriteStream} from 'node:fs';
import {mkdir,rm} from 'node:fs/promises';
import {createHash,randomBytes} from 'node:crypto';
import {Transform} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import path from 'node:path';

// Small request-body helpers shared by the server entry and route modules.

export async function readBody(req:any,max=1024*1024):Promise<Buffer>{
 const chunks:Buffer[]=[];let size=0;
 for await(const chunk of req){size+=chunk.length;if(size>max)throw new Error('上传超出大小限制');chunks.push(chunk)}
 return Buffer.concat(chunks);
}

/** Stream a request body to a temporary file next to `target`. The caller
 *  moves the temp file into place (rename/link) so a failed or oversized
 *  upload never leaves a partial file at the destination. */
export async function receiveToFile(req:any,target:string,max:number):Promise<{temp:string,size:number,sha256:string}>{
 await mkdir(path.dirname(target),{recursive:true});
 const temp=`${target}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
 const digest=createHash('sha256');let size=0;
 const meter=new Transform({
  transform(chunk:Buffer,_encoding,callback){
   size+=chunk.length;
   if(size>max){callback(new Error('上传超出大小限制'));return}
   digest.update(chunk);callback(null,chunk);
  },
 });
 try{
  await pipeline(req,meter,createWriteStream(temp,{flags:'wx'}));
 }catch(error){
  await rm(temp,{force:true}).catch(()=>{});
  throw error;
 }
 return {temp,size,sha256:digest.digest('hex')};
}
