import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import {renderHtml} from '../apps/renderer/src/nmt.ts';
import {browserPath} from '../apps/renderer/src/engine.ts';
import {sceneContentHashes,changedMaterialScenes} from '../apps/server/src/artifacts/nmt-cache.ts';

const htmlScene=(color='#3388ff')=>`<!doctype html><meta charset="utf-8"><style>html,body{margin:0;width:320px;height:180px;background:#111;overflow:hidden}#box{position:absolute;top:30px;width:40px;height:40px;background:${color}}</style><div id="box"></div><script>window.ready=Promise.resolve(true);window.CUES=[{id:'land',localFrame:3}];window.renderAt=t=>{const f=Math.round(t*12);document.querySelector('#box').style.left=(20+f*8)+'px'};window.renderAt(0)</script>`;
const brokenScene=()=>`<!doctype html><meta charset="utf-8"><script>window.ready=Promise.resolve(true);throw new Error('boom')</script>`;
const artifact=()=>({schemaVersion:1,fps:12,width:320,height:180,renderEngine:'nmt',scenes:[{id:'s1',startFrame:0,durationFrames:8,narration:'',design:'一',assets:[]},{id:'s2',startFrame:8,durationFrames:8,narration:'',design:'二',assets:[]}],nmt:{entry:'s1.html',scenes:{s1:{entry:'s1.html'},s2:{entry:'s2.html'}},audioTracks:[]}});

test('NMT 局部预览：单个镜头失败时其余镜头仍出片并报告失败镜头',async t=>{
 if(!existsSync(browserPath())){t.skip('缺少浏览器');return}
 const root=await mkdtemp(path.join(os.tmpdir(),'mv-nmt-partial-'));t.after(()=>rm(root,{recursive:true,force:true}));
 await writeFile(path.join(root,'s1.html'),htmlScene());await writeFile(path.join(root,'s2.html'),brokenScene());
 const out=path.join(root,'partial.mp4');
 const result=await renderHtml({cwd:root,artifact:artifact(),output:out,quality:'final',partial:true,forceSingleSample:true});
 assert.equal(result.partial,true);
 assert.deepEqual(result.failedScenes,['s2']);
 assert.deepEqual(result.renderedScenes,['s1']);
 assert.deepEqual(result.reusedScenes,[]);
 assert.equal(result.captures,8);
 assert.ok(existsSync(out));
 const duration=Number(execFileSync('ffprobe',['-v','error','-show_entries','format=duration','-of','json',out],{encoding:'utf8'}).match(/"duration":\s*"([\d.]+)"/)[1]);
 assert.ok(Math.abs(duration-8/12)<0.05,`duration=${duration}`);
 // 修复失败镜头后再次渲染：已成功的 s1 命中缓存，只截图 s2。
 await writeFile(path.join(root,'s2.html'),htmlScene('#ff8833'));
 const fixed=await renderHtml({cwd:root,artifact:artifact(),output:out,quality:'final',partial:true,forceSingleSample:true});
 assert.deepEqual(fixed.reusedScenes,['s1']);
 assert.deepEqual(fixed.renderedScenes,['s2']);
 assert.equal(fixed.captures,8);
});

test('NMT 强制每帧只截图一次：忽略产物的运动模糊多采样声明',async t=>{
 if(!existsSync(browserPath())){t.skip('缺少浏览器');return}
 const root=await mkdtemp(path.join(os.tmpdir(),'mv-nmt-single-'));t.after(()=>rm(root,{recursive:true,force:true}));
 await writeFile(path.join(root,'s1.html'),htmlScene());await writeFile(path.join(root,'s2.html'),htmlScene());
 const a=artifact();a.nmt.motionBlurSamples=4;
 const result=await renderHtml({cwd:root,artifact:a,output:path.join(root,'single.mp4'),quality:'final',forceSingleSample:true});
 assert.equal(result.captures,16);
});

test('镜头内容哈希：只改第二镜只变第二镜，增加依赖只变所属镜头',async t=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'mv-nmt-hash-'));t.after(()=>rm(root,{recursive:true,force:true}));
 await writeFile(path.join(root,'s1.html'),htmlScene());await writeFile(path.join(root,'s2.html'),htmlScene());await writeFile(path.join(root,'shared.css'),'a{}');
 const a=artifact();
 const first=await sceneContentHashes(root,a);
 assert.deepEqual(Object.keys(first).sort(),['s1','s2']);
 await writeFile(path.join(root,'s2.html'),htmlScene('#ff8833'));
 const second=await sceneContentHashes(root,a);
 assert.deepEqual(changedMaterialScenes(first,second),['s2']);
 a.nmt.scenes.s2.dependencies=['shared.css'];
 const third=await sceneContentHashes(root,a);
 assert.deepEqual(changedMaterialScenes(second,third),['s2']);
});
