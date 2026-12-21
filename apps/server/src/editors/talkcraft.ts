import {spawn,type ChildProcess} from 'node:child_process';
import {access,readFile,readdir,realpath,stat,writeFile} from 'node:fs/promises';
import {randomBytes} from 'node:crypto';
import {createRequire} from 'node:module';
import path from 'node:path';
import os from 'node:os';
import {run} from '../agents/process.ts';
import {resolveSkillRoot} from '../runtime/paths.ts';

const pause=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));
const EXTS=['.tsx','.ts','.jsx','.js','.mjs'];
const fileExists=async(file:string)=>{try{await access(file);return true}catch{return false}};
const hasModule=async(src:string,stem:string)=>{
 for(const ext of EXTS)if(await fileExists(path.join(src,stem+ext)))return true;
 for(const ext of EXTS)if(await fileExists(path.join(src,stem,'index'+ext)))return true;
 return false;
};
const voiceFile=/^(narration|full|voice|vo)\.(wav|mp3|m4a|aac|flac)$/i;

// The Workbench adapter checks compatibility, starts the native workspace and
// links it to exactly one project. It never re-implements the timeline, the
// 108 motion cards or the property panels. The platform owns the workbench
// process/link lifecycle because agent sandboxes may only write the task dir.
export class TalkcraftWorkbenchAdapter {
 id='talkcraft-workbench';forSkills=['video-talkcraft'];label='Talkcraft 原生工作台';root:string;port:number;process:ChildProcess|null=null;session:{projectId:string;projectRoot:string;token:string;sourceHash?:string}|null=null;linkedSourcePath:string|null=null;
 constructor(options:any={}){this.root=path.resolve(options.root||resolveSkillRoot('video-talkcraft'));this.port=Number(options.port||process.env.TALKCRAFT_WORKBENCH_PORT||5199)}
 origin(){return `http://127.0.0.1:${this.port}`}
 async check(){await access(path.join(this.root,'workbench/scripts/link-project.sh'));await access(path.join(this.root,'scripts/workbench_contract_lint.py'));return {id:this.id,path:path.join(this.root,'workbench'),port:this.port}}
 async checkCompatibility(projectDir:string){
  await this.check();
  let report='';
  try{report=await run('python3',[path.join(this.root,'scripts/workbench_contract_lint.py'),projectDir,'--allow-placeholder'],{timeout:15000})}
  catch(e:any){return {compatible:false,report:e.message}}
  const syntax=await this.syntaxReport(projectDir);
  if(syntax)return {compatible:false,report:`${report}\n${syntax}`};
  return {compatible:true,report};
 }
 async syntaxReport(projectDir:string){
  const nativeBase=(await fileExists(path.join(projectDir,'remotion/src')))?path.join(projectDir,'remotion'):projectDir;
  const src=path.join(nativeBase,'src');
  let files:string[]=[];
  try{files=await readdir(src,{recursive:true} as any) as string[]}catch{return ''}
  let esbuild:any;
  try{esbuild=createRequire(path.join(this.root,'runtime/package.json'))('esbuild')}catch{return ''}
  const errors:string[]=[];
  for(const relative of files){
   const ext=path.extname(relative).toLowerCase();
   if(!['.ts','.tsx','.js','.jsx'].includes(ext))continue;
   const file=path.join(src,relative);
   const loader=ext==='.tsx'?'tsx':ext==='.jsx'?'jsx':ext==='.js'?'js':'ts';
   try{await esbuild.transform(await readFile(file,'utf8'),{loader,jsx:'automatic',sourcefile:relative})}
   catch(error:any){
    const first=String(error?.errors?.[0]?.text||error?.message||error).split('\n')[0];
    const line=error?.errors?.[0]?.location?.line;
    errors.push(`${relative}${line?':'+line:''} 语法错误：${first}`);
   }
  }
  return errors.length?'工程源码无法通过语法检查：\n'+errors.join('\n'):'';
 }
 // The Skill Workbench treats a source tree as linked to a project only when
 // its nearest parent with package.json / remotion.config.* is found. Platform
 // projects intentionally have no node_modules and may live under a repo that
 // has its own package.json, so write a marker config in the native project
 // root when the Agent did not provide one; otherwise Workbench binds to the
 // monorepo and shows an empty timeline.
 async ensureWorkbenchMarker(nativeBase:string){
  if(await fileExists(path.join(nativeBase,'package.json')))return;
  for(const ext of ['ts','js','mjs','cjs'])if(await fileExists(path.join(nativeBase,'remotion.config.'+ext)))return;
  const marker=path.join(nativeBase,'remotion.config.ts');
  const content=`import {Config} from '@remotion/cli/config';\nConfig.setVideoImageFormat('jpeg');\nConfig.setJpegQuality(95);\nConfig.setChromiumOpenGlRenderer('angle');\nConfig.setOverwriteOutput(true);\n`;
  try{await writeFile(marker,content,{flag:'wx'})}catch(error:any){if(error.code!=='EEXIST')throw error}
 }
 // Cheap filesystem check used while an agent is still writing the skeleton;
 // the full lint runs once this passes.
 async workbenchReady(projectDir:string){
  for(const base of [path.join(projectDir,'remotion'),projectDir]){
   const src=path.join(base,'src');
   const main=(await hasModule(src,'Main'))||(await hasModule(src,'MainVideo'));
   if(!main)continue;
   const shotsJson=(await fileExists(path.join(base,'shots.json')))||(await fileExists(path.join(projectDir,'shots.json')));
   const modules=await Promise.all(['shots','scenes/index','Subtitles','sfx','timing','camera'].map(stem=>hasModule(src,stem)));
   if(!shotsJson||modules.some(ok=>!ok))continue;
   try{const names=await readdir(path.join(base,'public'));if(names.some(name=>voiceFile.test(name)))return true}catch{}
  }
  return false;
 }
 async live(){try{const response=await fetch(`${this.origin()}/api/pipeline`,{signal:AbortSignal.timeout(1200)});return response.ok}catch{return false}}
 async linkedSource(){try{return await realpath(path.join(this.root,'workbench/kbsrc'))}catch{return null}}
 async linkedProjectRoot(){const meta=await readFile(path.join(this.root,'workbench/src/kbMeta.ts'),'utf8');const value=meta.match(/KB_PROJECT_ROOT = "([^"]+)"/)?.[1];if(!value)throw new Error('Workbench 未生成工程来源标记');return value}
 async targetOrigin(projectId:string){if(!this.session||this.session.projectId!==projectId)throw new Error('编辑器会话已失效');return `http://127.0.0.1:${Number(process.env.PORT||5173)}`}
 async openBrowser(url:string){
  if(process.env.STUDIO_OPEN_WORKBENCH==='0'||process.platform!=='darwin')return false;
  try{await run('open',[url],{timeout:15000});return true}catch{return false}
 }
 async stop(){
  if(this.process?.pid){try{process.kill(-this.process.pid,'SIGTERM')}catch{};this.process=null}
  for(let i=0;i<10&&await this.live();i++)await pause(200);
  const signalAll=async(signal:NodeJS.Signals)=>{
   try{
    // Only stop the process listening on the Workbench port. `lsof -i tcp:PORT`
    // also matches clients with an open connection to that port (including
    // this controller's own fetch health check), which would kill the server
    // and the user's browser tab.
    const out=await run('lsof',['-nP','-ti',`tcp:${this.port}`,'-sTCP:LISTEN'],{timeout:5000});
    for(const line of out.split(/\s+/).filter(Boolean)){
     const pid=Number(line);
     if(Number.isInteger(pid)&&pid>0&&pid!==process.pid){try{process.kill(pid,signal)}catch{}}
    }
   }catch{}
  };
  if(await this.live()){await signalAll('SIGTERM');for(let i=0;i<20&&await this.live();i++)await pause(200)}
  if(await this.live()){await signalAll('SIGKILL');for(let i=0;i<10&&await this.live();i++)await pause(200)}
  this.linkedSourcePath=null;
 }
 async startServer(){
  try{await access(path.join(this.root,'workbench/node_modules'))}catch{throw new Error(`Talkcraft Workbench 依赖未安装：请先运行 bash ${path.join(this.root,'runtime/check-runtime.sh')}`)}
  this.process=spawn('npm',['run','dev','--','--host','127.0.0.1','--port',String(this.port)],{cwd:path.join(this.root,'workbench'),stdio:'ignore',detached:true});
  for(let i=0;i<40&&!await this.live();i++)await pause(500);
  if(!await this.live()){
   try{if(this.process.pid)process.kill(-this.process.pid,'SIGTERM')}catch{}
   this.process=null;
   throw new Error('Talkcraft Workbench 未能启动');
  }
 }
 async open(projectId:string,projectDir:string){
  const compatibility=await this.checkCompatibility(projectDir);
  if(!compatibility.compatible)throw new Error('Talkcraft 工程未通过 Workbench 契约检查：'+compatibility.report);
  const nativeRoot=await fileExists(path.join(projectDir,'remotion/src'))?path.join(projectDir,'remotion/src'):path.join(projectDir,'src');
  await this.ensureWorkbenchMarker(path.dirname(nativeRoot));
  const source=await realpath(nativeRoot);
  const live=await this.live();
  const linked=live?await this.linkedSource().catch(()=>null):null;
  // Reuse only a server this adapter started for the same source; an external
  // server or another project needs a restart because Vite bakes the kbsrc
  // alias map at dev-server startup (SKILL.md ⑤-2).
  const reusable=Boolean(live&&this.process?.pid&&this.linkedSourcePath===source&&linked===source);
  if(!reusable){
   if(live||linked)await this.stop();
   await run('bash',['scripts/link-project.sh',projectDir],{cwd:path.join(this.root,'workbench'),timeout:30000});
   await this.startServer();
   this.linkedSourcePath=source;
  }
  const actual=await this.linkedSource();
  if(actual!==source)throw new Error('Talkcraft Workbench 工程链接异常：期望 '+source+'，实际 '+(actual||'未链接'));
  const token=randomBytes(24).toString('hex');
  this.session={projectId,projectRoot:await this.linkedProjectRoot(),token};
  return {url:`${this.origin()}/?tracks&studioProject=${encodeURIComponent(projectId)}&studioToken=${token}`,token};
 }
 verify(projectId:string,token:string,project:any){
  if(!this.session||this.session.projectId!==projectId||this.session.token!==token)throw new Error('编辑器会话已失效，请重新打开');
  if(!project||!Array.isArray(project.tracks)||project.kbProjectRoot!==this.session.projectRoot)throw new Error('Workbench 工程来源与当前项目不一致');
  return this.session;
 }
 async renderPreview(project:any){
  if(!await this.live())throw new Error('Talkcraft Workbench 服务未运行');
  const started=await fetch(`${this.origin()}/api/export`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({project})});
  if(!started.ok)throw new Error('Workbench 预览渲染启动失败：'+await started.text());
  const {id}=await started.json();
  for(let i=0;i<1800;i++){
   await pause(1000);
   const response=await fetch(`${this.origin()}/api/export/${id}`);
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
 async close(projectId:string){if(this.session?.projectId!==projectId)return;await this.stop();this.session=null}
}
