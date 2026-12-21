// Synthetic comparison, never presented as a real AI-made film.
import {mkdir,writeFile,symlink,readFile} from 'node:fs/promises';
import path from 'node:path';
import {spawn,execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {writeHtmlFixture,htmlScene} from '../test/fixtures/html-film.mjs';
import {RemotionRenderer} from '../apps/server/src/artifacts/renderer.ts';
import {runtimeModules} from '../apps/renderer/src/engine.ts';
const root=path.resolve(process.argv[2]||'.runtime/render-comparison');
const mode=process.argv[3];
if(mode){
 const a=JSON.parse(await readFile(path.join(root,'artifact.json'),'utf8'));
 const renderer=new RemotionRenderer();
 if(mode.startsWith('native')){a.renderEngine='native';delete a.nmt;a.entry='native.jsx';a.compositionId='Video';a.source={root:'.',entry:'native.jsx',compositionId:'Video'}}
 const result=mode.endsWith('scene')?await renderer.renderScene(root,a,path.join(root,mode+'.mp4'),{sceneId:'s2',quality:'final'}):await renderer.render(root,a,path.join(root,mode+'.mp4'),'final');
 console.log(JSON.stringify(result));
}else{
 await mkdir(root,{recursive:true});const a=await writeHtmlFixture(root);await writeFile(path.join(root,'artifact.json'),JSON.stringify(a));
 await symlink(runtimeModules,path.join(root,'node_modules'),'dir').catch(()=>{});
 await writeFile(path.join(root,'native.jsx'),`import React from 'react';import {registerRoot,Composition,useCurrentFrame} from 'remotion';const Film=()=>{const f=useCurrentFrame()%8;return <div style={{position:'absolute',inset:0,background:'#111',overflow:'hidden'}}><div style={{position:'absolute',top:30,left:20+f*8,width:40,height:40,background:'#3388ff'}}/><div style={{position:'absolute',left:20,top:120,color:'white',font:'20px sans-serif'}}>{f<3?'BEFORE':'AFTER'}</div></div>};registerRoot(()=> <Composition id="Video" component={Film} durationInFrames={16} fps={12} width={320} height={180}/>);`);
 const results={synthetic:true,dimensions:'320x180',fps:12,frames:16,metrics:'CPU-seconds estimate and peak sum RSS sampled for process tree every 100 ms; not OS accounting',runs:{}};
 async function measure(name){
  const start=Date.now(),child=spawn(process.execPath,[fileURLToPath(import.meta.url),root,name],{stdio:['ignore','pipe','pipe']});let out='',err='',peak=0,cpuSeconds=0;
  child.stdout.on('data',x=>out+=x);child.stderr.on('data',x=>err+=x);
  const timer=setInterval(()=>{try{const rows=execFileSync('ps',['-axo','pid,ppid,%cpu,rss'],{encoding:'utf8'}).trim().split('\n').slice(1).map(x=>x.trim().split(/\s+/).map(Number));const ids=new Set([child.pid]);for(let i=0;i<6;i++)for(const r of rows)if(ids.has(r[1]))ids.add(r[0]);const own=rows.filter(r=>ids.has(r[0]));peak=Math.max(peak,own.reduce((n,r)=>n+r[3],0));cpuSeconds+=own.reduce((n,r)=>n+r[2],0)/100*.1}catch{}},100);
  const code=await new Promise(resolve=>child.on('exit',resolve));clearInterval(timer);
  return {exitCode:code,wallMs:Date.now()-start,peakTreeRssMiB:Math.round(peak/1024),estimatedCpuSeconds:+cpuSeconds.toFixed(2),output:out.trim(),error:code?err.slice(-1500):undefined};
 }
 for(const name of ['nmt-cold','native-cold','nmt-warm','native-warm','nmt-scene','native-scene']){
  if(name==='nmt-scene')await writeFile(path.join(root,'s2.html'),htmlScene()+'<!-- local revision -->');
  if(name==='native-scene')await writeFile(path.join(root,'native.jsx'),await readFile(path.join(root,'native.jsx'),'utf8')+'\n// local revision');
  results.runs[name]=await measure(name);
 }
 for(const engine of ['nmt','native']){
  const file=path.join(root,engine+'-cold.mp4');
  try{results[engine]=JSON.parse(execFileSync('ffprobe',['-v','error','-count_frames','-show_entries','stream=width,height,r_frame_rate,nb_read_frames:format=duration','-of','json',file],{encoding:'utf8'}))}catch{}
 }
 try{
  const p=spawn('ffmpeg',['-v','info','-i',path.join(root,'nmt-cold.mp4'),'-i',path.join(root,'native-cold.mp4'),'-lavfi','psnr','-f','null','-']);let log='';p.stderr.on('data',x=>log+=x);await new Promise(r=>p.on('exit',r));results.pixelComparison=log.match(/PSNR[^\n]+/g)?.at(-1);
 }catch{}
 await writeFile(path.join(root,'results.json'),JSON.stringify(results,null,2));console.log(JSON.stringify(results,null,2));
}
