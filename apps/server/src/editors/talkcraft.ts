import {spawn,type ChildProcess} from 'node:child_process';
import {access,readFile,realpath,stat} from 'node:fs/promises';
import {randomBytes} from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import {run} from '../agents/process.ts';

const pause=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));

// The Workbench adapter checks compatibility, starts the native workspace and
// links it to exactly one project. It never re-implements the timeline, the
// 108 motion cards or the property panels.
export class TalkcraftWorkbenchAdapter {
 id='talkcraft-workbench';forSkills=['video-talkcraft'];label='Talkcraft 原生工作台';root:string;process:ChildProcess|null=null;session:{projectId:string;projectRoot:string;token:string;sourceHash?:string}|null=null;
 constructor(options:any={}){this.root=path.resolve(options.root||process.env.TALKCRAFT_PATH||path.join(os.homedir(),'.codex/skills/video-talkcraft'))}
 async check(){await access(path.join(this.root,'workbench/scripts/link-project.sh'));await access(path.join(this.root,'scripts/workbench_contract_lint.py'));return {id:this.id,path:path.join(this.root,'workbench'),port:5199}}
 async checkCompatibility(projectDir:string){
  await this.check();
  try{const report=await run('python3',[path.join(this.root,'scripts/workbench_contract_lint.py'),projectDir,'--allow-placeholder'],{timeout:15000});return {compatible:true,report}}
  catch(e:any){return {compatible:false,report:e.message}}
 }
 async live(){try{const response=await fetch('http://127.0.0.1:5199/api/pipeline',{signal:AbortSignal.timeout(1200)});return response.ok}catch{return false}}
 async linkedSource(){try{return await realpath(path.join(this.root,'workbench/kbsrc'))}catch{return null}}
 async linkedProjectRoot(){const meta=await readFile(path.join(this.root,'workbench/src/kbMeta.ts'),'utf8');const value=meta.match(/KB_PROJECT_ROOT = "([^"]+)"/)?.[1];if(!value)throw new Error('Workbench 未生成工程来源标记');return value}
 async targetOrigin(projectId:string){if(!this.session||this.session.projectId!==projectId)throw new Error('编辑器会话已失效');return `http://127.0.0.1:${Number(process.env.PORT||5173)}`}
 async open(projectId:string,projectDir:string){
  const compatibility=await this.checkCompatibility(projectDir);
  if(!compatibility.compatible)throw new Error('Talkcraft 工程未通过 Workbench 契约检查：'+compatibility.report);
  const source=await realpath(path.join(projectDir,(await stat(path.join(projectDir,'remotion/src')).catch(()=>null))?'remotion/src':'src'));
  const live=await this.live();
  if(this.session&&this.session.projectId!==projectId)throw new Error('另一个项目正在占用 Talkcraft Workbench，请先关闭它');
  if(live&&(await this.linkedSource())!==source)throw new Error('Talkcraft Workbench 正在编辑另一个工程，请先在原工程关闭服务');
  if(!live){
   await run('bash',['scripts/link-project.sh',projectDir],{cwd:path.join(this.root,'workbench'),timeout:30000});
   this.process=spawn('npm',['run','dev','--','--host','127.0.0.1','--port','5199'],{cwd:path.join(this.root,'workbench'),stdio:'ignore',detached:true});
   for(let i=0;i<30&&!await this.live();i++)await pause(500);
   if(!await this.live())throw new Error('Talkcraft Workbench 未能启动');
  }
  const token=randomBytes(24).toString('hex');
  this.session={projectId,projectRoot:await this.linkedProjectRoot(),token};
  return {url:'http://127.0.0.1:5199/?tracks&studioProject='+encodeURIComponent(projectId)+'&studioToken='+token,token};
 }
 verify(projectId:string,token:string,project:any){
  if(!this.session||this.session.projectId!==projectId||this.session.token!==token)throw new Error('编辑器会话已失效，请重新打开');
  if(!project||!Array.isArray(project.tracks)||project.kbProjectRoot!==this.session.projectRoot)throw new Error('Workbench 工程来源与当前项目不一致');
  return this.session;
 }
 async renderPreview(project:any){
  if(!await this.live())throw new Error('Talkcraft Workbench 服务未运行');
  const started=await fetch('http://127.0.0.1:5199/api/export',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({project})});
  if(!started.ok)throw new Error('Workbench 预览渲染启动失败：'+await started.text());
  const {id}=await started.json();
  for(let i=0;i<1800;i++){
   await pause(1000);
   const response=await fetch('http://127.0.0.1:5199/api/export/'+id);
   if(!response.ok)throw new Error('Workbench 导出任务丢失');
   const job=await response.json();
   if(job.status==='error')throw new Error('Workbench 渲染失败：'+job.lastLine);
   if(job.status==='done'){
    const file=path.resolve(this.root,'workbench',job.output),exportsRoot=path.resolve(this.root,'workbench/exports');
    if(!file.startsWith(exportsRoot+path.sep))throw new Error('Workbench 导出路径无效');
    await access(file);return file;
   }
  }
  throw new Error('Workbench 渲染超时');
 }
 async collectChanges(projectDir:string){const files=[];for(const rel of ['remotion/overrides.json','editor/workbench-project.json']){try{const file=path.join(projectDir,rel);files.push({path:rel,size:(await stat(file)).size})}catch{}}return files}
 async close(projectId:string){if(this.session?.projectId!==projectId)return;if(this.process?.pid)try{process.kill(-this.process.pid,'SIGTERM')}catch{}this.process=null;this.session=null}
}
