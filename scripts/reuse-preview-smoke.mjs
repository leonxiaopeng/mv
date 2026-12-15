import assert from 'node:assert/strict';import path from 'node:path';
import {RemotionRenderer} from '../apps/server/src/artifacts/renderer.ts';import {fileHash} from '../apps/server/src/artifacts/collector.ts';
const cwd=path.resolve('.studio/smoke');const renderer=new RemotionRenderer();const a={fps:30,width:1080,height:1920,scenes:[{durationFrames:30}],source:null,previewPath:'preview.mp4'};
await renderer.render(cwd,a,path.join(cwd,'reused-preview.mp4'),'preview');assert.equal(await fileHash(path.join(cwd,'preview.mp4')),await fileHash(path.join(cwd,'reused-preview.mp4')));await assert.rejects(renderer.render(cwd,a,path.join(cwd,'must-not-export.mp4'),'final'),/缺少高清/);console.log('PASS: 原始 MP4 按字节复用；低清 MP4 无高清工程时拒绝高清导出');
