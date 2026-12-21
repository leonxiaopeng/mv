import './link-runtime.mjs';
import {watch} from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {hasActiveStudioJobs} from './dev-reload.mjs';
const {build}=await import('vite');
await build({root:'apps/web',build:{outDir:'dist',emptyOutDir:true}});
const root=path.resolve(fileURLToPath(new URL('..',import.meta.url)));
const serverRoot=path.join(root,'apps/server/src');
const restartDelay=300;
let child=null,timer=null,stopping=false,restarting=false;
function start(){
 child=spawn(process.execPath,['apps/server/src/index.ts'],{stdio:'inherit'});
 child.on('exit',code=>{if(!stopping&&!restarting)process.exit(code||0)});
}
function restart(reason,waiting=false){
 if(stopping||restarting)return;
 if(timer)clearTimeout(timer);
 timer=setTimeout(()=>{
  timer=null;
  if(stopping)return;
  if(hasActiveStudioJobs(path.join(root,'data','studio.db'))){
   if(!waiting)console.log(`\n[dev] ${reason}，当前有任务运行或排队，暂缓重启后端…`);
   timer=setTimeout(()=>restart(reason,true),2000);
   return;
  }
  restarting=true;
  console.log(`\n[dev] ${reason}，当前无活动任务，正在重启后端…`);
  const previous=child;
  const launch=()=>{restarting=false;if(!stopping)start()};
  if(previous&&previous.exitCode===null&&previous.signalCode===null){
   previous.once('exit',()=>setTimeout(launch,120));
   previous.kill('SIGTERM');
  }else launch();
 },restartDelay);
}
const watcher=watch(serverRoot,{recursive:true},(event,filename)=>{
 if(!filename)return;
 const name=String(filename);
 if(/\.(ts|tsx|mts|cts|js|mjs|cjs|json)$/.test(name))restart(`检测到 ${name} 变化`);
});
for(const signal of ['SIGINT','SIGTERM']){process.on(signal,()=>{stopping=true;if(timer)clearTimeout(timer);try{watcher.close()}catch{};if(child&&!child.killed)child.kill(signal);else process.exit(0)})}
process.on('exit',()=>{try{watcher.close()}catch{}});
start();
