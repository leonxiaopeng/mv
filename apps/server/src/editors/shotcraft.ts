import {spawn,type ChildProcess} from 'node:child_process';
import {access,readFile,realpath,stat,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {randomBytes} from 'node:crypto';
import {run} from '../agents/process.ts';

const pause=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));
const fileExists=async(file:string)=>{try{await access(file);return true}catch{return false}};

// The Shotcraft Workbench is a per-project browser timeline owned by the Skill.
// Its Vite dev server binds @proj to exactly one finished Remotion project
// (workbench/proj symlink) and rebuilds the card index on start, so the
// platform starts/restarts it through the Skill's own scripts/open.mjs instead
// of re-implementing linking. The Skill directory stays untouched: open.mjs
// writes only its own local link/index/pid files.
type Session={projectId:string;projectRoot:string;token:string;url:string;sourceHash?:string};
export class ShotcraftWorkbenchAdapter {
 id='shotcraft-workbench';forSkills=['video-shotcraft'];label='Shotcraft 动效工作台';applyMode='agent-override';root:string;port:number;session:Session|null=null;linkedSourcePath:string|null=null;
 constructor(options:any={}){this.root=path.resolve(options.root||process.env.SHOTCRAFT_PATH||path.join(process.env.HOME||'', '.agents/skills/video-shotcraft'));this.port=Number(options.port||process.env.SHOTCRAFT_WORKBENCH_PORT||5198)}
 get workbenchDir(){return path.join(this.root,'workbench')}
 origin(){return `http://127.0.0.1:${this.port}`}
 async check(){await access(path.join(this.workbenchDir,'scripts/open.mjs'));await access(path.join(this.workbenchDir,'scripts/link.mjs'));return {id:this.id,path:this.workbenchDir,port:this.port}}
 // A finished Remotion project: src/ or remotion/src with an entry, plus the
 // optional src/workbench.ts manifest that enables the timeline import.
 async projectRoot(projectDir:string){
  for(const rel of ['', 'remotion']){
   const base=path.join(projectDir,rel);
   const src=path.join(base,'src');
   if(!await fileExists(src))continue;
   for(const entry of ['index.tsx','index.ts'])if(await fileExists(path.join(src,entry)))return {projectRoot:base,src,manifest:await fileExists(path.join(src,'workbench.ts'))||await fileExists(path.join(src,'workbench.tsx'))};
  }
  return null;
 }
 async checkCompatibility(projectDir:string){
  const found=await this.projectRoot(projectDir);
  if(!found)return {compatible:false,report:'未找到 Shotcraft 可导入的 Remotion 工程（需要 src 或 remotion/src 下的 index.tsx）'};
  // The workbench links public/* of the project into its own public/. The
  // platform keeps user material at the workspace root public/assets, while
  // the native project usually sits in a subdirectory; mirror it in so the
  // timeline preview and export find the same files the film uses.
  const linkReport=await this.ensureNativeAssets(found.projectRoot,projectDir);
  return {compatible:true,manifest:found.manifest,report:(found.manifest?'检测到 src/workbench.ts 清单，可拆解导入为多轨':'工程没有 src/workbench.ts 清单：可打开手动调参，但不能按镜头拆解导入')+'；'+linkReport};
 }
 async ensureNativeAssets(projectRoot:string,projectDir:string){
  const root=path.resolve(projectDir),target=path.join(projectRoot,'public/assets'),source=path.join(root,'public/assets');
  if(path.resolve(target)===path.resolve(source))return '素材目录即工作目录 public/assets';
  if(!await fileExists(source))return '工作目录没有 public/assets 素材';
  if(await fileExists(target))return '工程自带 public/assets';
  const fs=await import('node:fs/promises');
  await fs.mkdir(path.dirname(target),{recursive:true});
  const rel=path.relative(path.dirname(target),source);
  await fs.symlink(rel,target,'dir').catch(()=>fs.cp(source,target,{recursive:true}));
  return '已把 public/assets 链接到工程';
 }
 // The platform bridge (save button + postMessage) is a local patch against
 // the Skill's workbench sources; applied once if not already present.
 async applyBridgePatch(){
  const main=path.join(this.workbenchDir,'src/main.tsx');
  const content=await readFile(main,'utf8').catch(()=>null);
  if(content===null||content.includes('studio-request-project'))return;
  const patch=path.resolve(path.dirname(new URL(import.meta.url).pathname),'../../../../integrations/shotcraft-workbench-bridge.patch');
  await run('patch',['-p1','-N','-d',this.workbenchDir,'-i',patch],{timeout:15000});
 }
 async live(){try{const response=await fetch(`${this.origin()}/`,{signal:AbortSignal.timeout(1200)});return response.ok}catch{return false}}
 async linkedSource(){try{return await realpath(path.join(this.workbenchDir,'proj'))}catch{return null}}
 async stop(){
  // open.mjs starts its own vite with --port N and records .dev.pid.
  try{const pid=Number((await readFile(path.join(this.workbenchDir,'.dev.pid'),'utf8')).trim());if(Number.isInteger(pid)&&pid>1)process.kill(pid,'SIGTERM')}catch{}
  for(let i=0;i<25&&await this.live();i++)await pause(200);
  this.linkedSourcePath=null;
 }
 async open(projectId:string,cwd?:string){
  await this.check();
  const compatibility=await this.checkCompatibility(cwd!);
  if(!compatibility.compatible)throw new Error('Shotcraft 工作台不可用：'+compatibility.report);
  const found=await this.projectRoot(cwd!);
  const source=await realpath(found!.src);
  // Vite fixes the @proj alias when the dev server starts; a different project
  // needs a restart. open.mjs restarts only the server it started itself.
  const reusable=Boolean(this.session&&this.linkedSourcePath===source&&await this.live());
  if(!reusable){
   await this.applyBridgePatch();
   await run(process.execPath,[path.join(this.workbenchDir,'scripts/open.mjs'),found!.projectRoot,'--port',String(this.port),'--no-open'],{cwd:this.workbenchDir,timeout:120000});
   this.linkedSourcePath=source;
  }
  const actual=await this.linkedSource();
  if(actual!==source)throw new Error('Shotcraft 工作台工程链接异常：期望 '+source+'，实际 '+(actual||'未链接'));
  const token=randomBytes(24).toString('hex');
  // The Skill workbench stores edits in localStorage only. ?studio=1 tells
  // the platform-opened page to expose its saved project to the studio tab
  // (postMessage), where the user saves it back and the Agent applies it.
  const url=`${this.origin()}/?import=project&studio=1&studioProject=${encodeURIComponent(projectId)}&studioToken=${encodeURIComponent(token)}`;
  this.session={projectId,projectRoot:found!.projectRoot,token,url};
  return {url,token,editorId:this.id};
 }
 verify(projectId:string,token:string,project:any){
  if(!this.session||this.session.projectId!==projectId||this.session.token!==token)throw new Error('编辑器会话已失效，请重新打开');
  if(!project||!Array.isArray(project.tracks))throw new Error('工作台工程数据无效');
  if(!Number.isInteger(project.fps)||!Number.isInteger(project.width)||!Number.isInteger(project.height))throw new Error('工作台工程缺少帧率/画幅信息');
  for(const track of project.tracks){if(!Array.isArray(track.clips))throw new Error('工作台工程轨道格式无效')}
  return this.session;
 }
 // Applied edits live in the platform project record (project.workbenchOverrides),
 // not in the Skill directory; list the workspace files they correspond to.
 // The Skill workbench has no render endpoint and no save-back: edits live in
 // its localStorage autosave. The platform therefore does not drive a preview
 // render; an Agent applies the saved project to the Remotion source instead.
 async renderPreview(_project:any){throw new Error('Shotcraft 动效工作台没有平台可调用的渲染接口；修改会以覆盖文件交给 Agent 应用到工程源码后由平台渲染')}
 async collectChanges(projectDir:string){const files=[];for(const rel of ['src/workbench.ts','src/workbench.tsx','remotion/src/workbench.ts']){try{const file=path.join(projectDir,rel);files.push({path:rel,size:(await stat(file)).size})}catch{}}return files}
 async close(projectId:string){if(this.session?.projectId!==projectId)return;await this.stop();this.session=null}
}
export const __test={};
