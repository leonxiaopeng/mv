import {createHash} from 'node:crypto';
import {readdir,lstat,stat,readFile} from 'node:fs/promises';
import path from 'node:path';

export const STUDIO_EXCLUDED_DIRS=['.runtime','.studio','.studio-tmp','.studio-home','.studio-cache','.studio-render','node_modules','previews','look','.tmp'];
export const STUDIO_TEXT_EXTENSIONS=new Set(['.html','.css','.js','.mjs','.cjs','.ts','.tsx','.json','.md','.svg']);
const CONTEXT_DIR='skills_producer/context';

export function isExcludedFromDigest(relativePath:string){
 const rel=String(relativePath||'').replace(/\\/g,'/').replace(/^\.\//,'');
 if(rel===CONTEXT_DIR||rel.startsWith(CONTEXT_DIR+'/'))return true;
 return rel.split('/').some(segment=>STUDIO_EXCLUDED_DIRS.includes(segment));
}

type DigestEntry={path:string;kind:string;value:string};
async function walk(root:string,relative:string,out:DigestEntry[]){
 let entries;try{entries=await readdir(path.join(root,relative),{withFileTypes:true})}catch{return}
 for(const entry of entries){
  const rel=relative?`${relative}/${entry.name}`:entry.name;
  if(isExcludedFromDigest(rel))continue;
  const full=path.join(root,rel);
  if(entry.isDirectory()){await walk(root,rel,out);continue}
  if(entry.isSymbolicLink()){
   let size=0;try{size=(await stat(full)).size}catch{}
   out.push({path:rel,kind:'link',value:String(size)});
   continue;
  }
  if(!entry.isFile())continue;
  if(STUDIO_TEXT_EXTENSIONS.has(path.extname(entry.name).toLowerCase())){
   const content=await readFile(full);
   out.push({path:rel,kind:'text',value:createHash('sha256').update(content).digest('hex')});
  }else{
   const info=await lstat(full);
   out.push({path:rel,kind:'bin',value:String(info.size)});
  }
 }
}

/** Digest of authored project sources. Platform context/runtime dirs are
 *  excluded; binary media count by path and size only so large assets stay cheap. */
export async function studioSourceDigest(cwd:string):Promise<string>{
 const entries:DigestEntry[]=[];await walk(cwd,'',entries);
 entries.sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);
 const digest=createHash('sha256');
 for(const entry of entries)digest.update(`${entry.kind}\0${entry.path}\0${entry.value}\n`);
 return digest.digest('hex');
}
