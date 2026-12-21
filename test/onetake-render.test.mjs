import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm,access} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import {IndexedArtifactAdapter} from '../apps/server/src/artifacts/collector.ts';
import {RemotionRenderer} from '../apps/server/src/artifacts/renderer.ts';
import {resolveSkillRoot} from '../apps/server/src/runtime/paths.ts';

const renderer=resolveSkillRoot('onetake');
let hasRenderer=false;
try{execFileSync('python3',['-c','import playwright, numpy, PIL'],{timeout:8000});hasRenderer=existsSync(path.join(renderer,'scripts/render.py'))}catch{}

test('真实 onetake render.py 通过平台渲染器出片，并在日志中给出可解析进度',{skip:hasRenderer?false:'本机缺少 onetake/Playwright，跳过真实渲染回归'},async t=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'onetake-real-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const storyboard={schemaVersion:1,fps:30,width:320,height:180,scenes:[{id:'b1',startFrame:0,durationFrames:15,narration:'',design:'方块移动',assets:[]}]};
 const comp='<!doctype html><html><head><style>html,body{margin:0;width:320px;height:180px;background:#123;overflow:hidden}#b{width:40px;height:40px;background:#6cf;position:absolute;left:0;top:60px}</style></head><body><div id="b"></div><script>window.__meta={dur:0.5,fps:10,w:320,h:180};window.__ready=true;window.__seek=function(t){document.getElementById("b").style.left=(40+t*400)+"px"};window.__motion=function(t0,t1){return Math.abs(t1-t0)*400};window.__seek(0);</script></body></html>';
 await writeFile(path.join(root,'storyboard.json'),JSON.stringify(storyboard));
 await writeFile(path.join(root,'comp.html'),comp);
 await writeFile(path.join(root,'studio-artifacts.json'),JSON.stringify({engine:'comp',storyboard:'storyboard.json',comp:'comp.html'}));
 const manifest=await new IndexedArtifactAdapter().collect(root,'production');
 const artifact=manifest.storyboard;
 artifact.renderEngine='comp';artifact.compPath=manifest.comp;artifact.compAudio=null;artifact.compRenderer={python:'python3',script:path.join(renderer,'scripts/render.py')};
 const logs=[];
 const realRenderer=new RemotionRenderer();
 await realRenderer.render(root,artifact,path.join(root,'.studio-render/preview.mp4'),'preview',{manifest,onLog:line=>logs.push(line),signal:new AbortController().signal});
 await access(path.join(root,'.studio-render/preview.mp4'));
 const text=logs.join('');
 assert.match(text,/frames on \d+ workers?/);
 assert.match(text,/15 frames, \d+ captures/);
 const {parseRenderProgress}=await import('../apps/web/src/components/render-progress.ts');
 const progress=parseRenderProgress(text);
 assert.ok(progress);
 assert.equal(progress.total,15);
 assert.equal(progress.done,15);
});

test('Skill 本轮原生预览可直接交审，源文件更新后回到原生渲染',async t=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'onetake-preview-'));
 t.after(()=>rm(root,{recursive:true,force:true}));
 await mkdir(path.join(root,'output'));
 const started=Date.now();
 const storyboard={schemaVersion:1,fps:30,width:320,height:180,scenes:[{id:'b1',startFrame:0,durationFrames:15,narration:'',design:'移动',assets:[]}]};
 await writeFile(path.join(root,'storyboard.json'),JSON.stringify(storyboard));
 await writeFile(path.join(root,'comp.html'),'<html>test composition</html>');
 execFileSync('ffmpeg',['-v','error','-y','-f','lavfi','-i','color=c=blue:s=320x180:r=30','-t','0.5','-c:v','libx264','-pix_fmt','yuv420p',path.join(root,'output/draft.mp4')]);
 await writeFile(path.join(root,'studio-artifacts.json'),JSON.stringify({engine:'comp',storyboard:'storyboard.json',comp:'comp.html',preview:'output/draft.mp4'}));
 const collector=new IndexedArtifactAdapter();
 const manifest=await collector.collect(root,'production');
 assert.ok(manifest.artifacts.some(file=>file.path==='output/draft.mp4'));
 const artifact={...manifest.storyboard,renderEngine:'comp',compPath:manifest.comp,previewPath:manifest.preview};
 const renderer=new RemotionRenderer();
 let renders=0;
 renderer.renderComp=async()=>{renders++;return {warnings:[]}};
 const output=path.join(root,'review.mp4');
 await renderer.render(root,artifact,output,'preview',{manifest,nativePreviewSince:started});
 await access(output);
 assert.equal(renders,0);
 // An edited source must not silently keep using a prior review movie.
 await writeFile(path.join(root,'comp.html'),'<html>changed composition</html>');
 const updated=await collector.collect(root,'production');
 await renderer.render(root,artifact,output,'preview',{manifest:updated,nativePreviewSince:started});
 assert.equal(renders,1);
 await renderer.render(root,artifact,output,'final',{manifest:updated,nativePreviewSince:started});
 assert.equal(renders,2);
});
