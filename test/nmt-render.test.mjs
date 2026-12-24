import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import puppeteer from 'puppeteer-core';
import {writeHtmlFixture,htmlScene} from './fixtures/html-film.mjs';
import {renderHtml,serveHtmlProject,openHtmlPage,seekHtmlPage,ensureVideoProxy} from '../apps/renderer/src/nmt.ts';
import {browserPath} from '../apps/renderer/src/engine.ts';
import {IndexedArtifactAdapter} from '../apps/server/src/artifacts/collector.ts';
import {RemotionRenderer} from '../apps/server/src/artifacts/renderer.ts';
import {resolveSoundEvents} from '../apps/server/src/skills/sound-events.ts';
import {prepareSoundTools} from '../apps/server/src/skills/sound-tools.ts';

test('HTML 真实渲染：确定性 seek、逐帧字幕、缓存与局部返修无需 Remotion',async t=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'mv-nmt-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const a=await writeHtmlFixture(root);const manifest=await new IndexedArtifactAdapter().collect(root,'production');assert.equal(manifest.engine,'nmt');
 const server=await serveHtmlProject(root);const browser=await puppeteer.launch({executablePath:browserPath(),headless:true,pipe:true});
 try{
  const {page}=await openHtmlPage(browser,server.url+'/s1.html',320,180);
  await seekHtmlPage(page,2/12);assert.equal(await page.$eval('#sub',e=>e.textContent),'BEFORE');const first=await page.screenshot();
  await seekHtmlPage(page,3/12);assert.equal(await page.$eval('#sub',e=>e.textContent),'AFTER');
  await seekHtmlPage(page,2/12);assert.deepEqual(await page.screenshot(),first);
 }finally{await browser.close();await server.close()}
 const renderer=new RemotionRenderer();renderer.native.render=()=>{throw new Error('不得调用 Remotion')};
 const out=path.join(root,'output.mp4');const cold=await renderer.render(root,a,out,'preview',{manifest});
 assert.equal(cold.captures,16);assert.deepEqual(cold.renderedScenes,['s1','s2']);
 assert.deepEqual((await renderer.validateVideo(out,a)).warnings,[]);await new IndexedArtifactAdapter().verify(manifest);
 const warm=await renderHtml({cwd:root,artifact:a,output:out});assert.equal(warm.captures,0);assert.deepEqual(warm.reusedScenes,['s1','s2']);
 await writeFile(path.join(root,'s2.html'),htmlScene('#ff8833'));
 const changed=await renderHtml({cwd:root,artifact:a,output:out});assert.equal(changed.captures,8);assert.deepEqual(changed.reusedScenes,['s1']);assert.deepEqual(changed.renderedScenes,['s2']);
 const one=await renderer.renderScene(root,a,path.join(root,'scene.mp4'),{sceneId:'s2'});assert.equal(one.captures,0);
 assert.deepEqual((await renderer.validateVideo(path.join(root,'scene.mp4'),a,8)).warnings,[]);
});

test('视频素材以全帧关键帧代理参与 HTML 渲染，避免每帧从稀疏关键帧重新解码',async t=>{
 const {execFileSync}=await import('node:child_process');
 const root=await mkdtemp(path.join(os.tmpdir(),'mv-nmt-video-proxy-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const source=path.join(root,'source.mp4');
 execFileSync('ffmpeg',['-y','-v','error','-f','lavfi','-i','testsrc=size=64x48:rate=12:duration=1','-frames:v','12','-g','999','-pix_fmt','yuv420p',source]);
 const proxy=await ensureVideoProxy(root,source);
 assert.notEqual(proxy,source);
 const keyframes=execFileSync('ffprobe',['-v','error','-select_streams','v:0','-skip_frame','nokey','-show_entries','frame=pts_time','-of','csv=p=0',proxy],{encoding:'utf8'}).trim().split('\n').filter(Boolean);
 assert.equal(keyframes.length,12,'代理必须每帧都是关键帧，任意时间点都能立即解码');
 const served=await (async()=>{const server=await serveHtmlProject(root,{videoProxy:true});try{return Buffer.from(await (await fetch(server.url+'/source.mp4')).arrayBuffer())}finally{await server.close()}})();
 assert.deepEqual(served,await readFile(proxy),'渲染服务应直接返回代理，而不是原始稀疏关键帧视频');
});

test('声音校准按实际事件帧，保留未改镜头和来源，未实现动作不冒充同步',()=>{
 const scenes=[{id:'a',startFrame:0,durationFrames:30},{id:'b',startFrame:30,durationFrames:30}];
 const old={id:'b-hit',sceneId:'b',frame:42,file:'old.wav',status:'resolved',source:{kind:'library',id:'kept'}};
 const planned=[{id:'a-hit',sceneId:'a',eventId:'hit',plannedFrame:5,file:'new.wav',source:{kind:'generated',tool:'custom',parameters:{seed:1}}},{id:'b-hit',sceneId:'b',file:'changed.wav'}];
 const result=resolveSoundEvents(planned,[{id:'hit',sceneId:'a',localFrame:9}],scenes,[old],['a']);
 assert.equal(result.events[0].frame,9);assert.equal(result.events[0].source.parameters.seed,1);assert.deepEqual(result.events[1],old);
 const missing=resolveSoundEvents(planned,[],scenes);assert.equal(missing.events[0].status,'planned');assert.ok(missing.warnings.length);
});

test('音效注册表缺失或自定义角色不阻断制作',async t=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'mv-sound-fallback-'));t.after(()=>rm(root,{recursive:true,force:true}));
 assert.deepEqual(await prepareSoundTools(root,path.join(root,'absent.json')),[]);
 const result=JSON.parse(await readFile(path.join(root,'skills_producer/context/sound-tools.json'),'utf8'));assert.ok(result.warnings.length);assert.ok(result.fallback.includes('omit-optional-sfx'));
});

test('HTML 音效按实际动作帧合轨，破损音效降级为问题提示',async t=>{
 const {execFileSync}=await import('node:child_process');
 const root=await mkdtemp(path.join(os.tmpdir(),'mv-nmt-audio-'));t.after(()=>rm(root,{recursive:true,force:true}));const a=await writeHtmlFixture(root);
 execFileSync('ffmpeg',['-y','-v','error','-f','lavfi','-i','sine=frequency=1000:duration=0.08',path.join(root,'click.wav')]);
 await writeFile(path.join(root,'sound-plan.json'),JSON.stringify({events:[{id:'cue',sceneId:'s1',eventId:'land',plannedFrame:1,file:'click.wav',durationFrames:1,source:{kind:'library',id:'test-click',license:'synthetic test'}}]}));
 const output=path.join(root,'with-audio.mp4');const result=await renderHtml({cwd:root,artifact:a,output});assert.equal(result.soundEvents[0].frame,3);
 const info=JSON.parse(execFileSync('ffprobe',['-v','error','-show_entries','stream=codec_type','-of','json',output],{encoding:'utf8'}));assert.ok(info.streams.some(s=>s.codec_type==='audio'));
 await writeFile(path.join(root,'click.wav'),'broken');const degraded=await renderHtml({cwd:root,artifact:a,output});assert.equal(degraded.captures,0);assert.ok(degraded.warnings.some(w=>w.includes('混音失败')));
});

test('失败镜头重跑复用已完成镜头，并记录真实解码帧数',async t=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'mv-failed-shot-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const a=await writeHtmlFixture(root);
 const original=await readFile(path.join(root,'s2.html'),'utf8');
 await writeFile(path.join(root,'s2.html'),original.replace('window.renderAt=t=>{','window.renderAt=t=>{throw new Error("failed shot");'));
 await assert.rejects(()=>renderHtml({cwd:root,artifact:a,output:path.join(root,'failed.mp4')}),error=>{
  assert.deepEqual(error.failedScenes,['s2']);
  assert.equal(error.sceneResults.find(item=>item.sceneId==='s1').frames,8);
  return true;
 });
 await writeFile(path.join(root,'s2.html'),original);
 const result=await renderHtml({cwd:root,artifact:a,output:path.join(root,'retry.mp4')});
 assert.deepEqual(result.reusedScenes,['s1']);
 assert.deepEqual(result.renderedScenes,['s2']);
 assert.equal(result.sceneResults.every(item=>item.verified&&item.frames===8),true);
});
