// Synthetic fixture only. Renders a timeline through the shared engine to prove
// the end-to-end path (timeline.json → shared composition → mp4) really works.
// It does not impersonate an AI-generated production result.
import {mkdir,writeFile,copyFile} from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {renderTimeline,buildTimelinePlayer} from '../apps/renderer/src/engine.ts';
import {validateTimeline} from '../packages/timeline-engine/src/validate.ts';

const cwd=path.resolve('.studio/timeline-smoke');
await mkdir(path.join(cwd,'public','assets'),{recursive:true});
await copyFile(path.resolve('.studio/ui-probe/plan-review.png'),path.join(cwd,'public','assets','shot.png'));

const timeline=validateTimeline({
 schemaVersion:1,fps:30,width:640,height:360,theme:{id:'studio'},
 scenes:[
  {id:'s1',durationFrames:30,background:{gradient:'diagonal'},layers:[
   {kind:'text',text:'共享渲染引擎',style:{variant:'title'},animation:{kind:'slide-up',durationFrames:12}},
   {kind:'motion',component:'lower-third',props:{title:'项目数据',text:'timeline.json'},startFrame:5,animation:{kind:'slide-left'}}]},
  {id:'s2',durationFrames:30,layers:[
   {kind:'image',src:'assets/shot.png',animation:{kind:'ken-burns',durationFrames:30}},
   {kind:'motion',component:'count-up',props:{value:108,label:'动效卡'},startFrame:4,animation:{kind:'fade'}}]},
 ],
 subtitles:{cues:[{startFrame:5,endFrame:25,text:'字幕来自 timeline.json'}]},
});

await renderTimeline({projectDir:cwd,timeline,output:path.join(cwd,'preview.mp4'),quality:'preview'});
const {execFileSync}=await import('node:child_process');
const probe=JSON.parse(execFileSync('ffprobe',['-v','error','-show_entries','stream=codec_type,width,height,r_frame_rate:format=duration','-of','json',path.join(cwd,'preview.mp4')],{encoding:'utf8'}));
const video=probe.streams.find(stream=>stream.codec_type==='video');
// Preview quality renders at half scale by design; final renders at 1:1.
assert.equal(video.width,320);assert.equal(video.height,180);
assert.equal(probe.streams.some(stream=>stream.codec_type==='audio'),false);
assert.ok(Math.abs(Number(probe.format.duration)-2)<0.15,probe.format.duration);
const player=await buildTimelinePlayer({projectDir:cwd,timeline});
assert.ok(player.playerDir.endsWith('player'));
console.log('PASS: 共享时间轴引擎真实渲染（预览半分辨率 320x180，片源 640x360）/ 2s / 两镜（含图片、动效组件与字幕），并生成 Player');
