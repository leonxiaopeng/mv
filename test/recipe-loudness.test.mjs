import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,rm} from 'node:fs/promises';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import os from 'node:os';import path from 'node:path';
import {muxAudio} from '../apps/server/src/artifacts/audio-mix.ts';
const execFileAsync=promisify(execFile);
async function ff(args){const {stderr}=await execFileAsync('ffmpeg',['-hide_banner',...args]);return stderr}

test('recipe 混音按 −14 LUFS 目标响度标准化（非 recipe 保持原样）',async t=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),'recipe-loud-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 await ff(['-y','-loglevel','error','-f','lavfi','-i','testsrc=size=320x180:rate=12:duration=2','-c:v','libx264','-pix_fmt','yuv420p',path.join(dir,'video.mp4')]);
 await ff(['-y','-loglevel','error','-f','lavfi','-i','sine=frequency=440:duration=2','-af','volume=-30dB',path.join(dir,'tone.wav')]);
 const tracks=[{file:'tone.wav',startFrame:0,durationFrames:24,kind:'music'}];
 await muxAudio(dir,path.join(dir,'video.mp4'),path.join(dir,'normalized.mp4'),tracks,{fps:12,durationFrames:24,normalizeLoudness:true});
 await muxAudio(dir,path.join(dir,'video.mp4'),path.join(dir,'raw.mp4'),tracks,{fps:12,durationFrames:24});
 const measure=async file=>{const log=await ff(['-nostats','-i',file,'-af','ebur128','-f','null','-']);const m=[...log.matchAll(/I:\s*(-?[\d.]+)\s*LUFS/g)].at(-1);return m?Number(m[1]):NaN};
 const normalized=await measure(path.join(dir,'normalized.mp4')),raw=await measure(path.join(dir,'raw.mp4'));
 assert.ok(Number.isFinite(normalized)&&normalized>-17&&normalized<-11,`标准化后响度 ${normalized} LUFS`);
 assert.ok(raw<normalized-6,`未标准化仍应明显更轻：raw=${raw} normalized=${normalized}`);
});
