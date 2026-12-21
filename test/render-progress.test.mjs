import test from 'node:test';
import assert from 'node:assert/strict';
import {parseRenderProgress} from '../apps/web/src/components/render-progress.ts';

test('渲染进度使用真实帧数、并发和近几分钟速度，并在续渲时正确计算',()=>{
 assert.equal(parseRenderProgress('{"type":"turn.completed"}'),null);
 const active=parseRenderProgress('1800 frames on 1 workers · shutter 180°\n  600/1800  1200s\n  630/1800  1260s');
 assert.deepEqual(active,{done:630,total:1800,workers:1,percent:35,remainingMinutes:39});
 assert.equal(parseRenderProgress('[渲染恢复] 已找到 1800 张完整帧，继续补齐剩余帧。\n1800 frames on 1 workers · shutter 180°\n').percent,100);
});
