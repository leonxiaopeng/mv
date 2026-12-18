// Opens the timeline Player produced by scripts/smoke-timeline.mjs in real
// Chromium and checks that it renders and seeks by frame. Synthetic fixture:
// this proves the Player wiring, not AI creative output.
import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import {runtimeRequire,browserPath} from '../apps/renderer/src/engine.ts';

const root=path.resolve('.studio/timeline-smoke');
assert.ok(fs.existsSync(path.join(root,'player','app.js')),'请先运行 node scripts/smoke-timeline.mjs 生成 Player');
const mime=file=>file.endsWith('.js')?'application/javascript':file.endsWith('.html')?'text/html':file.endsWith('.png')?'image/png':'application/octet-stream';
const server=http.createServer((req,res)=>{
 try{
  const url=new URL(String(req.url),'http://127.0.0.1');
  const file=url.pathname.startsWith('/public/')
   ?path.join(root,'public',decodeURIComponent(url.pathname.slice('/public/'.length)))
   :path.join(root,'player',decodeURIComponent(url.pathname==='/'?'/index.html':url.pathname));
  if(!fs.existsSync(file)||fs.statSync(file).isDirectory()){res.writeHead(404);res.end();return}
  res.writeHead(200,{'Content-Type':mime(file)});fs.createReadStream(file).pipe(res);
 }catch(error){res.writeHead(500);res.end(String(error))}
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const {openBrowser}=runtimeRequire('@remotion/renderer');
const browser=await openBrowser('chrome',{browserExecutable:browserPath()});
try{
 const page=await browser.newPage({context:null,logLevel:'error',indent:false,pageIndex:0,onBrowserLog:null,onLog:()=>{}});
 await page.goto({url:`http://127.0.0.1:${server.address().port}/`,timeout:60000});
 await new Promise(resolve=>setTimeout(resolve,2500));
 const before=await page.evaluate(()=>document.body.innerText);
 assert.match(before,/共享渲染引擎/,'第一镜标题没有渲染出来');
 const controls=await page.evaluate(()=>({video:Boolean(document.querySelector('video')),buttons:[...document.querySelectorAll('button')].map(button=>button.getAttribute('aria-label')||button.textContent).filter(Boolean)}));
 assert.ok(controls.video,'Player 没有挂载 video 元素');
 await page.evaluate(()=>{window.postMessage({type:'seek',frame:40},'*');return new Promise(resolve=>setTimeout(resolve,600))});
 const after=await page.evaluate(()=>document.body.innerText);
 assert.notEqual(before,after,'定位到第 40 帧后画面没有变化');
 const seekState=await page.evaluate(()=>({currentTime:document.querySelector('video')?.currentTime||0,duration:document.querySelector('video')?.duration||0}));
 assert.ok(seekState.duration>0,'Player 没有可播放时长');
 await page.evaluate(()=>document.querySelector('video')?.pause());
 assert.equal(await page.evaluate(()=>document.querySelector('video')?.paused),true,'Player 暂停控件未生效');
 console.log('PASS: 共享引擎 Player 在真实 Chromium 中渲染两镜时间轴，并能按帧定位');
}finally{await browser.close({silent:true});server.close()}
