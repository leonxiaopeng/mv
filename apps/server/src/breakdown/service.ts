import {randomUUID} from 'node:crypto';
import {mkdir,readdir,readFile,rename,rm,stat,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {run as runProcess} from '../agents/process.ts';
import {probeMedia} from '../assets/analyzer.ts';
import {aspectFromSize} from '../../../../packages/shared/src/assets.ts';

const VIDEO_EXTENSIONS=new Set(['.mp4','.mov','.webm','.mkv','.m4v']);
const SUBTITLE_EXTENSIONS=new Set(['.srt']);
const TEXT_EXTENSIONS=new Set(['.md','.txt','.json']);
const IMAGE_EXTENSIONS=new Set(['.jpg','.jpeg','.png','.webp']);

const safeName=(value:any,fallback='file')=>{
 const clean=String(value||'').replace(/[\\/:*?"<>|\x00-\x1f]/g,'_').replace(/^\.+/,'').trim();
 return clean||fallback;
};
const extOf=(name:string)=>path.extname(String(name||'')).toLowerCase();
const validKindAndExt=(kind:'video'|'subtitle',originalName:string)=>{
 const ext=extOf(originalName);
 if(kind==='video'){
  if(!VIDEO_EXTENSIONS.has(ext))throw new Error('原片只支持 mp4、mov、webm、mkv、m4v');
  return {ext,filename:'原片'+ext};
 }
 if(!SUBTITLE_EXTENSIONS.has(ext))throw new Error('字幕只支持 srt 文件');
 return {ext,filename:'原字幕.srt'};
};

/** A single breakdown record lives under data/breakdowns/<id>/next to the
 *  reference video it studies. Source video frames stay local; only files
 *  inside that directory are exposed through the workbench. */
export class BreakdownService{
 root:string;
 skillRoot:string;
 agents:Record<string,any>;
 defaultAgent:string|null;
 runCommand:any;
 probeVideo:any;
 running:Set<string>;
 records:Map<string,any>;
 writes:Map<string,Promise<void>>;
 constructor({root,skillRoot,agents={},defaultAgent=null,runCommand=runProcess,probeVideo=probeMedia}:{root:string;skillRoot:string;agents?:Record<string,any>;defaultAgent?:string|null;runCommand?:any;probeVideo?:any}){
  this.root=root;this.skillRoot=skillRoot;this.agents=agents;
  this.defaultAgent=defaultAgent||process.env.BREAKDOWN_AGENT||(agents.codex?'codex':Object.keys(agents)[0]||null);
  this.runCommand=runCommand;this.probeVideo=probeVideo;this.running=new Set();this.records=new Map();this.writes=new Map();
 }
 async probeVideoInfo(file:string){
  try{
   const probe=await this.probeVideo(file),width=Number(probe?.width),height=Number(probe?.height);
   if(width>0&&height>0)return {width,height,aspect:aspectFromSize(width,height)};
  }catch{}
  return null;
 }
 dirFor(id:string){return path.join(this.root,id)}
 recordFile(id:string){return path.join(this.dirFor(id),'breakdown.json')}
 async save(record:any){
  record.updatedAt=new Date().toISOString();
  await mkdir(this.dirFor(record.id),{recursive:true});
  const file=this.recordFile(record.id),tmp=`${file}.${process.pid}.${randomUUID()}.tmp`;
  // Serialize writes per record: log callbacks fire `save` without awaiting,
  // and a later rename must not be overwritten by an older snapshot.
  const previous=this.writes.get(record.id)||Promise.resolve();
  const snapshot=JSON.stringify(record,null,2);
  const write=previous.catch(()=>{}).then(async()=>{
   await writeFile(tmp,snapshot);
   await rename(tmp,file);
  });
  this.writes.set(record.id,write);
  try{await write}finally{if(this.writes.get(record.id)===write)this.writes.delete(record.id)}
  this.records.set(record.id,record);
  return record;
 }
 async read(id:string){
  if(!/^[\w-]{8,80}$/.test(String(id||'')))throw new Error('拆片记录 ID 无效');
  if(this.records.has(id))return this.records.get(id);
  try{
   const record=JSON.parse(await readFile(this.recordFile(id),'utf8'));
   // Older records (uploaded before dimensions were captured on upload) get
   // their real video size probed once so remake defaults can match them.
   if(record.videoFile&&!record.videoInfo&&!record.videoInfoProbed&&!this.running.has(id)){
    const info=await this.probeVideoInfo(path.join(this.dirFor(id),record.videoFile));
    if(info)record.videoInfo=info;else record.videoInfoProbed=true;
    await this.save(record).catch(()=>{});
   }
   this.records.set(id,record);return record;
  }
  catch(e:any){if(e.code==='ENOENT')throw new Error('拆片记录不存在');throw e}
 }
 async list(){
  let names:string[]=[];try{names=await readdir(this.root)}catch{}
  const records=[];
  for(const name of names){
   if(!/^[\w-]{8,80}$/.test(name))continue;
   try{const record=await this.read(name);records.push(record)}catch{}
  }
  return records.sort((a,b)=>String(b.createdAt).localeCompare(String(a.createdAt)));
 }
 async create({title}:{title:string}){
  const name=String(title||'').trim();
  if(!name)throw new Error('请填写拆片标题');
  const record={
   id:randomUUID(),title:name.slice(0,120),stage:'uploaded',status:'等待上传原片',
   createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),
   videoFile:null,subtitleFile:null,warnings:[],log:'',error:null,outputs:null,
  };
  return this.save(record);
 }
 async saveFile(id:string,kind:'video'|'subtitle',buffer:Buffer,originalName:string){
  const record=await this.read(id);
  if(this.running.has(id))throw new Error('拆片任务正在运行，请等待完成后再替换文件');
  if(!buffer?.length)throw new Error('文件为空');
  const {filename}=validKindAndExt(kind,originalName);
  await mkdir(this.dirFor(id),{recursive:true});
  await writeFile(path.join(this.dirFor(id),filename),buffer);
  return this.commitFile(record,kind,filename,originalName);
 }
 /** Same as saveFile, but the bytes already sit in a temp file on disk (used
  *  by the HTTP upload route so large videos are never buffered in memory). */
 async saveFileFromPath(id:string,kind:'video'|'subtitle',sourcePath:string,originalName:string){
  const record=await this.read(id);
  if(this.running.has(id))throw new Error('拆片任务正在运行，请等待完成后再替换文件');
  const {filename}=validKindAndExt(kind,originalName);
  await mkdir(this.dirFor(id),{recursive:true});
  await rename(sourcePath,path.join(this.dirFor(id),filename));
  return this.commitFile(record,kind,filename,originalName);
 }
 async commitFile(record:any,kind:'video'|'subtitle',filename:string,originalName:string){
  if(kind==='video'){
   record.videoFile=filename;record.originalName=safeName(originalName);
   const info=await this.probeVideoInfo(path.join(this.dirFor(record.id),filename));
   if(info){record.videoInfo=info;delete record.videoInfoProbed}else{delete record.videoInfo;record.videoInfoProbed=true}
   record.stage='uploaded';record.status='原片已上传，可开始拆片';
   if(!record.subtitleFile)record.status=record.videoFile?'原片已上传，可开始拆片':'等待上传原片';
  }else{
   record.subtitleFile='原字幕.srt';
   if(record.videoFile)record.status='原片与字幕已上传，可开始拆片';
  }
  record.outputs=null;record.error=null;
  return this.save(record);
 }
 async remove(id:string){
  const record=await this.read(id);
  if(this.running.has(id))throw new Error('拆片任务正在运行，不能删除');
  await rm(this.dirFor(record.id),{recursive:true,force:true});
  this.records.delete(id);
  return {ok:true,id};
 }
 start(id:string){
  const record=this.read(id);
  if(this.running.has(id))return record;
  // Route handlers call start without awaiting the long-running agent task.
  void this.run(id).catch(()=>{});
  return record;
 }
 async step(record:any,log:any,script:string,args:string[],{optional=false}:{optional?:boolean}={}){
  const scriptPath=path.join(this.skillRoot,'scripts',script);
  try{
   await this.runCommand('python3',[scriptPath,...args],{cwd:this.dirFor(record.id),timeout:600000,onLog:log});
  }catch(error:any){
   if(optional){record.warnings.push(error.message);log(`\n[跳过] ${error.message}\n`);return false}
   throw error;
  }
  return true;
 }
 async run(id:string){
  if(this.running.has(id))return this.read(id);
  this.running.add(id);
  const record=await this.read(id).catch((error:any)=>{this.running.delete(id);throw error});
  if(!record.videoFile){this.running.delete(id);throw new Error('请先上传原片')}
  let log='';
  const onLog=(text:string)=>{log=(log+text).slice(-30000);record.log=log;void this.save(record).catch(()=>{})};
  record.stage='running';record.error=null;record.warnings=[];record.log='';record.outputs=null;
  record.status='正在拆片：转写 → 切点 → 截帧 → AI 填表';
  await this.save(record);
  try{
   const dir=this.dirFor(id);
   const video=record.videoFile;
   const hasTranscript=await this.exists(path.join(dir,'逐字稿.json'));
   if(!hasTranscript){
    if(record.subtitleFile){
     onLog('[1/5] 读取字幕生成逐字稿…\n');
     await this.step(record,onLog,'transcribe.py',['--srt',record.subtitleFile,'-o','逐字稿.json']);
    }else{
     onLog('[1/5] 尝试本地 Whisper 转写…\n');
     const ok=await this.step(record,onLog,'transcribe.py',[video,'-o','逐字稿.json'],{optional:true});
     if(!ok){
      record.warnings.push('没有字幕且本地 Whisper 不可用：已生成空逐字稿，镜头口播列为空，可在安装 Whisper 后重试或补充字幕。');
      await writeFile(path.join(dir,'逐字稿.json'),'[]\n');
     }
    }
   }
   onLog('[2/5] 找切点候选…\n');
   await this.step(record,onLog,'cuts.py',[video]);
   onLog('[3/5] 按切点截帧并建立镜头表骨架…\n');
   const tableExists=await this.exists(path.join(dir,'镜头表.json'));
   await this.step(record,onLog,'frames.py',[video,...(tableExists?['--replace']:[])]);
   onLog('[4/5] 生成总览图…\n');
   await this.step(record,onLog,'sheet.py',['镜头表.json']);
   onLog('[5/5] 让本地 Agent 查看截帧并填写镜头表…\n');
   const agentResult=await this.runAgent(record,onLog);
   if(agentResult.skipped)record.warnings.push(agentResult.reason);
   else if(agentResult.error)record.warnings.push('Agent 填表未完成：'+agentResult.error);
   // Validate and compute stats with the copied scripts as a safety net even if
   // the agent forgot to run them.
   if(await this.exists(path.join(dir,'镜头表.json'))){
    const validated=await this.step(record,onLog,'validate.py',['--markdown','镜头表.md'],{optional:true});
    if(validated)await this.step(record,onLog,'stats.py',['镜头表.json']);
   }
   record.outputs=await this.collectOutputs(record);
   record.stage='ready';
   record.status=agentResult.error||agentResult.skipped?'拆片脚本完成（AI 填表未完全成功）':'拆片完成';
  }catch(error:any){
   record.stage='failed';record.error=error.message;record.status='拆片失败';
   onLog(`\n[错误] ${error.message}\n`);
   record.outputs=await this.collectOutputs(record).catch(()=>null);
  }finally{
   this.running.delete(id);
   await this.save(record);
  }
  return record;
 }
 async runAgent(record:any,onLog:(text:string)=>void){
  const adapter=this.defaultAgent?this.agents[this.defaultAgent]:null;
  if(!adapter)return {skipped:true,reason:'未配置可用的本地 Agent（如 Codex CLI），只完成了脚本拆片。'};
  try{await adapter.check()}
  catch(error:any){return {skipped:true,reason:`本地 Agent 不可用（${error.message}），只完成了脚本拆片。`}}
  const dir=this.dirFor(record.id);
  const prompt=`你是拆片执行器。应用目录：${dir}；Skill 目录：${this.skillRoot}；脚本目录：${this.skillRoot}/scripts。
请先读取 ${this.skillRoot}/SKILL.md，按第 5-7 步完成工作：必须实际打开 frames/ 下每镜的 a/b 截帧（必要时用 python3 ${this.skillRoot}/scripts/look.py shots ${record.videoFile} --only <镜号> 生成连续帧）后再填写镜头表.json；不要把总览图或逐字稿猜测当成看过截帧。
当前目录已有原片 ${record.videoFile}、逐字稿.json、切点.txt、切点-疑似.txt、frames/ 和 镜头表.json 骨架。
要求：
1. 只读写当前目录 ${dir} 内的文件；不要修改 ${this.skillRoot} 或其他目录。
2. 在 镜头表.json 逐镜填完整字段（kind/role/point/relation/impact/carriers/ground/texts/motion/metaphor/note/frames），字段枚举和口径以 SKILL.md 与 templates/ 为准；随后运行：
   python3 ${this.skillRoot}/scripts/validate.py --markdown 镜头表.md
   python3 ${this.skillRoot}/scripts/stats.py 镜头表.json
   校验不通过就修正后再运行。
3. 按 templates/总结.example.md 的结构写出 总结.md（原片信息、比喻怎么画、新做法、候选配方、跨期对照）。
4. 如果没有字幕且逐字稿为空，line 可以留空但不要编造口播；画面字段仍必须来自截帧。
最终只回复两三句中文摘要：镜数、统计结果和未完成项。`;
  const task={id:record.id,stage:'breakdown',title:record.title,videoFile:record.videoFile,brief:`拆解参考视频 ${record.title}`};
  try{
   const result=await adapter.execute(task,{cwd:dir,prompt,onLog,readDirs:[this.skillRoot]});
   if(result?.summary)onLog(`\n[Agent] ${result.summary}\n`);
   return {ok:true,summary:result?.summary||''};
  }catch(error:any){
   onLog(`\n[Agent 失败] ${error.message}\n`);
   return {error:error.message};
  }
 }
 async exists(file:string){try{await stat(file);return true}catch{return false}}
 async collectOutputs(record:any){
  const dir=this.dirFor(record.id),files:any[]=[],images:any[]=[],markdown:Record<string,string>={},cuts:Record<string,number[]>={};
  const walk=async(relative:string)=>{
   const folder=path.join(dir,relative);
   let entries:any[]=[];try{entries=await readdir(folder,{withFileTypes:true})}catch{return}
   entries=entries.sort((a:any,b:any)=>a.name.localeCompare(b.name));
   for(const entry of entries){
    // Record files are written through temporary `.tmp` siblings during save();
    // the onLog callback can fire while `save` is mid-rename, so never stat
    // those temp files as outputs.
    if(entry.name.startsWith('.')||entry.name==='breakdown.json'||entry.name.endsWith('.tmp'))continue;
    const child=path.posix.join(relative,entry.name),full=path.join(folder,entry.name);
    if(entry.isDirectory()){await walk(child);continue}
    if(!entry.isFile())continue;
    const info=await stat(full),ext=extOf(entry.name);
    const item={path:child,size:info.size,type:IMAGE_EXTENSIONS.has(ext)?'image':ext==='.mp4'||ext==='.mov'||ext==='.webm'?'video':TEXT_EXTENSIONS.has(ext)?'text':'other'};
    files.push(item);
    if(IMAGE_EXTENSIONS.has(ext))images.push({path:child,group:child.startsWith('frames/')?'frames':child.startsWith('核对/')?'checks':child.startsWith('总览')?'overview':'other'});
    if(entry.name==='切点.txt'||entry.name==='切点-疑似.txt'){
     const text=await readFile(full,'utf8');
     cuts[entry.name]=text.split(/\r?\n/).map(line=>line.trim()).filter(Boolean).map(Number).filter(value=>Number.isFinite(value)&&value>=0);
    }
    if(ext==='.md'){
     const text=await readFile(full,'utf8');
     markdown[entry.name]=text.slice(0,60000);
    }
   }
  };
  await walk('');
  let scenes=null;
  try{const rows=JSON.parse(await readFile(path.join(dir,'镜头表.json'),'utf8'));if(Array.isArray(rows))scenes=rows}catch{}
  return {files,images,markdown,cuts,scenes,generatedAt:new Date().toISOString()};
 }
 pathFor(id:string,relative:string){
  const dir=path.resolve(this.dirFor(id));
  // URL segments come decoded from the router; normalize and stay inside the
  // breakdown directory.
  const clean=path.posix.normalize(String(relative||'').replace(/\\/g,'/')).replace(/^\/+/,'');
  if(!clean||clean.startsWith('..')||clean.includes('../'))throw new Error('无效的文件路径');
  const file=path.resolve(dir,clean);
  if(file!==dir&&!file.startsWith(dir+path.sep))throw new Error('文件路径越界');
  return file;
 }
}
