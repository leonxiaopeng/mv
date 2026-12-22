import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {checkSubtitleConsistency} from '../apps/server/src/media/quality.ts';
test('字幕按明确关联的脚本核对，标点不误报，缺失证据不算通过',async t=>{
 const cwd=await mkdtemp(path.join(os.tmpdir(),'subtitle-check-'));t.after(()=>rm(cwd,{recursive:true,force:true}));
 const script={paragraphs:[{narration:'方向，比工具更重要。'}]};
 const artifact={fps:30,subtitles:{src:'captions.srt'}};
 await writeFile(path.join(cwd,'captions.srt'),'1\n00:00:00,000 --> 00:00:02,000\n方向比工具更重要\n');
 assert.equal((await checkSubtitleConsistency(cwd,artifact,script)).status,'passed');
 await writeFile(path.join(cwd,'captions.srt'),'1\n00:00:00,000 --> 00:00:02,000\n工具比方向更重要\n');
 assert.equal((await checkSubtitleConsistency(cwd,artifact,script)).status,'mismatch');
 assert.equal((await checkSubtitleConsistency(cwd,{},script)).status,'not_checked');
 assert.equal((await checkSubtitleConsistency(cwd,artifact,null)).status,'not_checked');
 await writeFile(path.join(cwd,'captions.srt'),'not subtitles');
 assert.equal((await checkSubtitleConsistency(cwd,artifact,script)).status,'error');
});
