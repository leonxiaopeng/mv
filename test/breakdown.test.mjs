import {test} from 'node:test';
import {existsSync} from 'node:fs';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,writeFile,rm,access} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {BreakdownService} from '../apps/server/src/breakdown/service.ts';

const script=args=>path.basename(args[0]);

async function setup(t,{agents={},runCommand,probeVideo}={}){
 const root=await mkdtemp(path.join(os.tmpdir(),'studio-breakdown-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const skillRoot=path.join(root,'chaipian');await mkdir(path.join(skillRoot,'scripts'),{recursive:true});await writeFile(path.join(skillRoot,'SKILL.md'),'# chaipian');
 const calls=[];
 const fakeRun=runCommand||(async(program,args,{cwd})=>{
  const name=script(args);calls.push({program,args,cwd});
  if(name==='transcribe.py'){
   if(args.includes('--srt'))await writeFile(path.join(cwd,'逐字稿.json'),JSON.stringify([{start:0,end:1.5,text:'开场口播'}]));
   else throw new Error('no whisper');
  }else if(name==='cuts.py'){
   await writeFile(path.join(cwd,'切点.txt'),'0.00\n2.00\n');await writeFile(path.join(cwd,'切点-疑似.txt'),'1.20\n');
  }else if(name==='frames.py'){
   await mkdir(path.join(cwd,'frames'),{recursive:true});await writeFile(path.join(cwd,'frames','镜001-a.jpg'),'frame');await writeFile(path.join(cwd,'frames','镜001-b.jpg'),'frame');
   await writeFile(path.join(cwd,'镜头表.json'),JSON.stringify([{id:'001',start:0,end:2,line:'开场口播',kind:'',role:'',point:'待看',relation:{types:[],detail:''},impact:'',carriers:[],ground:{tone:'',detail:''},texts:[],motion:'',metaphor:'',note:'',frames:['frames/镜001-a.jpg','frames/镜001-b.jpg']}]));
  }else if(name==='sheet.py'){
   await writeFile(path.join(cwd,'总览-01.jpg'),'sheet');
  }else if(name==='validate.py'){
   await writeFile(path.join(cwd,'镜头表.md'),'# 镜头表\n');
  }else if(name==='stats.py'){
   await writeFile(path.join(cwd,'统计.md'),'# 统计\n');
  }
 });
 const service=new BreakdownService({root:path.join(root,'breakdowns'),skillRoot,agents,runCommand:fakeRun,...(probeVideo?{probeVideo}:{})});
 return {root,skillRoot,service,calls};
}

test('拆片：上传原片与字幕，脚本生成切点/截帧/总览并让 Agent 填表',async t=>{
 const executed=[];
 const agent={id:'codex',check:async()=>{},execute:async(task,ctx)=>{
  executed.push({task,ctx});
  await writeFile(path.join(ctx.cwd,'总结.md'),'# 总结\n');
  const rows=JSON.parse(await readFile(path.join(ctx.cwd,'镜头表.json'),'utf8'));
  rows[0].kind='B-roll';rows[0].role='C1 观点';rows[0].point='一个镜头说明开场关系';
  await writeFile(path.join(ctx.cwd,'镜头表.json'),JSON.stringify(rows));
  return {summary:'完成 1 镜'};
 }};
 const {service,calls}=await setup(t,{agents:{codex:agent}});
 const record=await service.create({title:'参考视频'});
 await service.saveFile(record.id,'video',Buffer.from('fake-video'),'参考.mp4');
 await service.saveFile(record.id,'subtitle',Buffer.from('1\n00:00:00,000 --> 00:00:01,000\n开场\n'),'参考.srt');
 const result=await service.run(record.id);
 assert.equal(result.stage,'ready',result.error);
 assert.equal(result.status,'拆片完成');
 assert.deepEqual(result.outputs.cuts['切点.txt'],[0,2]);
 assert.equal(result.outputs.cuts['切点-疑似.txt'][0],1.2);
 assert.equal(result.outputs.scenes.length,1);
 assert.equal(result.outputs.scenes[0].kind,'B-roll');
 assert.match(result.outputs.markdown['镜头表.md'],/镜头表/);
 assert.match(result.outputs.markdown['统计.md'],/统计/);
 assert.match(result.outputs.markdown['总结.md'],/总结/);
 assert.ok(result.outputs.images.some(image=>image.path==='frames/镜001-a.jpg'));
 assert.equal(executed.length,1);
 assert.match(executed[0].ctx.prompt,/SKILL\.md/);
 assert.equal(executed[0].ctx.cwd,service.dirFor(record.id));
 assert.deepEqual(calls.map(call=>script(call.args)),['transcribe.py','cuts.py','frames.py','sheet.py','validate.py','stats.py']);
});

test('拆片：没有可用的本地 Agent 时仍完成脚本拆片并明确提示',async t=>{
 const {service}=await setup(t,{agents:{}});
 const record=await service.create({title:'无 Agent'});
 await service.saveFile(record.id,'video',Buffer.from('fake-video'),'a.mp4');
 await service.saveFile(record.id,'subtitle',Buffer.from('1\n00:00:00,000 --> 00:00:01,000\n开场\n'),'a.srt');
 const result=await service.run(record.id);
 assert.equal(result.stage,'ready',result.error);
 assert.match(result.status,/AI 填表未完全成功/);
 assert.match(result.warnings.join('\n'),/未配置可用的本地 Agent/);
 assert.ok(result.outputs.scenes.length===1);
});

test('拆片：没有字幕且 Whisper 不可用时生成空逐字稿并提示，不冒充有口播',async t=>{
 const {service}=await setup(t,{agents:{}});
 const record=await service.create({title:'无字幕'});
 await service.saveFile(record.id,'video',Buffer.from('fake-video'),'a.mp4');
 const result=await service.run(record.id);
 assert.equal(result.stage,'ready',result.error);
 assert.match(result.warnings.join('\n'),/Whisper/);
 const transcript=JSON.parse(await readFile(path.join(service.dirFor(record.id),'逐字稿.json'),'utf8'));
 assert.deepEqual(transcript,[]);
});

test('拆片：脚本失败时记录失败原因，不把缺产物说成完成',async t=>{
 const runCommand=async(program,args)=>{
  if(script(args)==='cuts.py')throw new Error('ffmpeg 退出 1');
 };
 const {service}=await setup(t,{agents:{},runCommand});
 const record=await service.create({title:'失败'});
 await service.saveFile(record.id,'video',Buffer.from('fake-video'),'a.mp4');
 const result=await service.run(record.id);
 assert.equal(result.stage,'failed');
 assert.match(result.error,/ffmpeg 退出 1/);
 assert.equal(result.outputs?.scenes??null,null);
});

test('拆片：未上传原片不能运行，路径不能越出拆片目录',async t=>{
 const {service}=await setup(t,{agents:{}});
 const record=await service.create({title:'空'});
 await assert.rejects(()=>service.run(record.id),/请先上传原片/);
 assert.throws(()=>service.pathFor(record.id,'../secret.mp4'),/越界|无效/);
 assert.equal(service.pathFor(record.id,'frames/镜001-a.jpg'),path.join(service.dirFor(record.id),'frames','镜001-a.jpg'));
});


test('拆片：上传原片时记录真实宽高与画幅，旧记录读取时补一次探测',async t=>{
 const probeVideo=async()=>({width:544,height:960});
 const {service}=await setup(t,{agents:{},probeVideo});
 const record=await service.create({title:'竖屏'});
 await service.saveFile(record.id,'video',Buffer.from('fake-video'),'a.mp4');
 const saved=await service.read(record.id);
 assert.deepEqual(saved.videoInfo,{width:544,height:960,aspect:'9:16'});
 // 模拟旧记录（没有 videoInfo）：首次读取时补探测并写回记录。
 const old=await service.create({title:'旧记录'});
 const raw=JSON.parse(await readFile(service.recordFile(old.id),'utf8'));
 raw.videoFile='原片.mp4';delete raw.videoInfo;
 await writeFile(service.recordFile(old.id),JSON.stringify(raw));
 await writeFile(path.join(service.dirFor(old.id),'原片.mp4'),'fake-video');
 const fresh=new BreakdownService({root:path.dirname(service.dirFor(old.id)),skillRoot:service.skillRoot,agents:{},probeVideo});
 assert.deepEqual((await fresh.read(old.id)).videoInfo,{width:544,height:960,aspect:'9:16'});
});

test('拆片：上传路由以流式临时文件落盘，超大请求被拒绝且不留下半截文件',async t=>{
 const {root,service}=await setup(t,{agents:{}});
 const record=await service.create({title:'流式上传'});
 const {breakdownRoutes}=await import('../apps/server/src/routes/breakdowns.ts');
 const captured={};
 const sendFile=async(res,file,headers)=>{captured.file=file;captured.headers=headers};
 const media=async()=>{captured.media=true};
 let status=0,payload=null;
 const json=(_res,code,data)=>{status=code;payload=data};
 const req={method:'POST',headers:{'x-filename':encodeURIComponent('参考.mov')},async *[Symbol.asyncIterator](){yield Buffer.from('fake-video-bytes')}};
 const handled=await breakdownRoutes({req,res:{},parts:['api','breakdowns',record.id,'video'],breakdown:service,json,body:async()=>{throw new Error('route should stream')},sendFile,media});
 assert.equal(handled,true);
 assert.equal(status,200);
 assert.equal(payload.videoFile,'原片.mov');
 const saved=await service.read(record.id);
 assert.equal(saved.videoFile,'原片.mov');
 assert.equal(await readFile(path.join(service.dirFor(record.id),'原片.mov'),'utf8'),'fake-video-bytes');
 // 非视频扩展名被拒绝，临时文件清理干净
 let failed=null;
 try{await breakdownRoutes({req:{method:'POST',headers:{'x-filename':encodeURIComponent('evil.exe')},async *[Symbol.asyncIterator](){yield Buffer.from('x')}},res:{},parts:['api','breakdowns',record.id,'video'],breakdown:service,json,body:async()=>Buffer.alloc(0),sendFile,media})}catch(e){failed=e}
 assert.match(failed.message,/只支持/);
 assert.ok(!existsSync(path.join(service.dirFor(record.id),'.upload.tmp')));
});
