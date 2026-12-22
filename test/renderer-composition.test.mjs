import {test} from 'node:test';
import assert from 'node:assert/strict';
import {compositionMismatchWarnings,fullDurationCompositionSource,shouldUseFullDurationComposition} from '../apps/renderer/src/legacy/renderer.ts';

const storyboard={fps:30,width:1920,height:1080,scenes:[{id:'s01',durationFrames:604},{id:'s02',durationFrames:1196}]};
const composition=(over={})=>({fps:30,width:1920,height:1080,durationInFrames:1800,...over});

test('首镜 pilot 接受只渲染首镜时长的 Composition，也接受完整时长',()=>{
 assert.deepEqual(compositionMismatchWarnings(composition({durationInFrames:604}),storyboard,'pilot'),[]);
 assert.deepEqual(compositionMismatchWarnings(composition({durationInFrames:1800}),storyboard,'pilot'),[]);
});

test('整片预览与高清导出的时长偏差作为提示返回，不中断渲染',()=>{
 const warnings=compositionMismatchWarnings(composition({durationInFrames:604}),storyboard,'preview');
 assert.equal(warnings.length,1);
 assert.match(warnings[0],/不一致/);
 assert.deepEqual(compositionMismatchWarnings(composition(),storyboard,'preview'),[]);
 assert.deepEqual(compositionMismatchWarnings(composition(),storyboard,'final'),[]);
});

test('画幅与帧率偏差同样作为提示记录',()=>{
 assert.match(compositionMismatchWarnings(composition({fps:25}),storyboard,'pilot')[0],/帧率/);
 assert.match(compositionMismatchWarnings(composition({width:1080,height:1920}),storyboard,'pilot')[0],/画幅/);
});


test('原生首镜 pilot Composition 在返修后续镜头或整片时自动扩展为已批准总时长入口',()=>{
 assert.equal(shouldUseFullDurationComposition({durationInFrames:604},959),true);
 assert.equal(shouldUseFullDurationComposition({durationInFrames:1800},959),false);
 assert.equal(shouldUseFullDurationComposition({durationInFrames:604},604),false);
 const source=fullDurationCompositionSource({componentImport:'../remotion/src/video.tsx',componentExport:'Video',compositionId:'S01',durationInFrames:1800,fps:30,width:1920,height:1080});
 assert.match(source,/import \{ Video as Target \} from "\.\.\/remotion\/src\/video\.tsx"/);
 assert.match(source,/durationInFrames=\{1800\}/);
 assert.match(source,/compositionId:id|id="S01"/);
 assert.match(source,/registerRoot/);
 assert.throws(()=>fullDurationCompositionSource({componentImport:'x',componentExport:'bad-name',compositionId:'S01',durationInFrames:10,fps:30,width:1920,height:1080}),/组件导出名无效/);
});

import {mkdtemp,mkdir,writeFile,access,rm} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import {RemotionRenderer} from '../apps/renderer/src/legacy/renderer.ts';

async function nativeFixture(t,source){
 const root=await mkdtemp(path.join(os.tmpdir(),'mv-native-sandbox-')),cwd=path.join(root,'source');
 t.after(()=>rm(root,{recursive:true,force:true}));await mkdir(path.join(cwd,'src'),{recursive:true});await mkdir(path.join(cwd,'public'),{recursive:true});
 const artifact={fps:12,width:320,height:180,entry:'src/index.tsx',compositionId:'Video',scenes:[{id:'s',startFrame:0,durationFrames:6}],source:{root:'.',entry:'src/index.tsx',compositionId:'Video'}};
 const put=async content=>writeFile(path.join(cwd,'src/index.tsx'),content);
 await put(source||`import React from 'react';import {Composition,registerRoot,AbsoluteFill,useCurrentFrame} from 'remotion';const Video=()=> <AbsoluteFill style={{background:'orange'}}>{useCurrentFrame()}</AbsoluteFill>;registerRoot(()=> <Composition id="Video" component={Video} fps={12} width={320} height={180} durationInFrames={6}/>);`);
 await writeFile(path.join(cwd,'studio-artifacts.json'),JSON.stringify({fps:12,width:320,height:180,durationSeconds:.5,remotion:artifact.source}));
 return {root,cwd,artifact,put,output:path.join(root,'out.mp4')};
}
test('真实登记 Remotion Composition 在任务级沙箱完整导出，无 componentModule',async t=>{
 if(process.platform!=='darwin')return t.skip('非 macOS 不执行未隔离渲染');
 const {cwd,artifact,output}=await nativeFixture(t);
 const renderer=new RemotionRenderer();const result=await renderer.render(cwd,artifact,output,'final',{onLog:chunk=>process.stderr.write(chunk)});
 const info=JSON.parse(execFileSync('ffprobe',['-v','error','-show_entries','format=duration:stream=width,height','-of','json',output],{encoding:'utf8'}));
 assert.equal(info.streams[0].width,320);assert.equal(info.streams[0].height,180);assert.equal(Number(info.format.duration),.5);assert.deepEqual(result.warnings,[]);
});

test('真实 Remotion webpack 任务不能导入工作区外的合成私有资料',async t=>{
 if(process.platform!=='darwin')return t.skip('非 macOS 不执行未隔离渲染');
 const {root,cwd,artifact,put,output}=await nativeFixture(t);
 const outside=path.join(root,'synthetic-private.json');await writeFile(outside,JSON.stringify({message:'SYNTHETIC_ONLY_NOT_PUBLIC'}));
 await put(`import React from 'react';import {Composition,registerRoot} from 'remotion';import payload from ${JSON.stringify(outside)};const Video=()=> <div>{payload.message}</div>;registerRoot(()=> <Composition id="Video" component={Video} fps={12} width={320} height={180} durationInFrames={6}/>);`);
 const renderer=new RemotionRenderer();
 await assert.rejects(renderer.render(cwd,artifact,output,'final'),/synthetic-private|Operation not permitted|Module not found|EACCES|EPERM/i);
 await assert.rejects(access(output));
});
test('取消真实原生导出会使工作进程停止且不发布媒体',async t=>{
 if(process.platform!=='darwin')return t.skip('非 macOS 不执行未隔离渲染');
 const {cwd,artifact,output}=await nativeFixture(t);
 const controller=new AbortController();let started=false;
 const renderer=new RemotionRenderer();
 await assert.rejects(renderer.render(cwd,artifact,output,'final',{signal:controller.signal,onLog:chunk=>{if(chunk.includes('[原生渲染] 0%')){started=true;controller.abort()}}}),/取消/);
 assert.equal(started,true,'任务必须已经进入真实 renderMedia');
 await assert.rejects(access(output));
});
