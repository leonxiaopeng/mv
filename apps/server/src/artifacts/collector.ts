import {readdir,lstat,readFile,realpath} from 'node:fs/promises';
import {createReadStream} from 'node:fs';
import {createHash} from 'node:crypto';
import path from 'node:path';
import {assert,validateArtifact,hash} from '../../../../packages/shared/src/contracts.ts';
const excluded=new Set(['node_modules','.git','player','.studio-render']);
export async function fileHash(filename:string){const sum=createHash('sha256');for await(const chunk of createReadStream(filename))sum.update(chunk);return sum.digest('hex')}
export async function safeFile(root:string,relative:string){assert(typeof relative==='string'&&relative.length&&!path.isAbsolute(relative),'产物路径必须为相对路径');const file=path.resolve(root,relative);assert(file.startsWith(path.resolve(root)+path.sep),'产物路径越界');const resolved=await realpath(file);assert(resolved.startsWith(await realpath(root)+path.sep),'产物符号链接越界');assert((await lstat(file)).isFile(),'产物必须是普通文件');return file}
export class IndexedArtifactAdapter {
 id='talkcraft-artifacts';
 async check(){return {id:this.id,formats:['studio-artifacts.json','artifact.json']}}
 async discover(workDir:string){const artifacts=[];const walk=async(dir:string)=>{for(const item of await readdir(path.join(workDir,dir),{withFileTypes:true})){if(excluded.has(item.name))continue;const relative=path.join(dir,item.name);assert(!item.isSymbolicLink(),'产物中禁止符号链接：'+relative);if(item.isDirectory())await walk(relative);else if(item.isFile()){const ext=path.extname(relative).toLowerCase();artifacts.push({path:relative,type:/\.(tsx?|jsx?)$/.test(ext)?'source':/\.(wav|mp3|m4a)$/.test(ext)?'audio':ext==='.srt'?'subtitle':ext==='.mp4'?'video':ext==='.json'?'metadata':'asset',sha256:await fileHash(path.join(workDir,relative))})}}};await walk('');return artifacts}
 async normalize(artifacts:any[],context:any){
 const {workDir,stage}=context;const has=(p:string)=>artifacts.some(a=>a.path===p);
 let index:any;if(has('studio-artifacts.json'))index=JSON.parse(await readFile(await safeFile(workDir,'studio-artifacts.json'),'utf8'));else {assert(has('artifact.json'),'未找到产物索引 studio-artifacts.json 或标准分镜 artifact.json；不能猜测原生分镜格式');index={storyboard:'artifact.json',remotion:{root:'.',entry:'src/index.tsx',componentModule:has('src/video.tsx')?'src/video.tsx':undefined,componentExport:'Video',compositionId:'Video'}}}
 const storyboard=validateArtifact(JSON.parse(await readFile(await safeFile(workDir,index.storyboard),'utf8')),stage);
 let source:any=null;if(index.remotion){const root=path.resolve(workDir,index.remotion.root||'.');assert(root===path.resolve(workDir)||root.startsWith(path.resolve(workDir)+path.sep),'Remotion 根目录越界');await safeFile(root,index.remotion.entry);if(index.remotion.componentModule)await safeFile(root,index.remotion.componentModule);source={...index.remotion,root:path.relative(workDir,root)||'.'};storyboard.entry=source.entry;storyboard.compositionId=source.compositionId}
 if(index.preview)await safeFile(workDir,index.preview);
 assert(index.preview||source,'没有可播放预览或可构建的 Remotion 工程');
 return {schemaVersion:1,artifacts,storyboard,source,preview:index.preview||null,workDir,stage};
 }
 async validate(manifest:any){validateArtifact(manifest.storyboard,manifest.stage);for(const item of manifest.artifacts)await safeFile(manifest.workDir,item.path);return manifest}
 async collect(workDir:string,stage:string){return this.validate(await this.normalize(await this.discover(workDir),{workDir,stage}))}
 async verify(manifest:any){for(const item of manifest.artifacts)assert(await fileHash(await safeFile(manifest.workDir,item.path))===item.sha256,'批准后的产物文件发生变化：'+item.path);return true}
}
