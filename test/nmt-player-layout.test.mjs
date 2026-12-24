import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {buildHtmlPlayer} from '../apps/renderer/src/nmt.ts';

test('实时播放器按可用区域等比缩放画面，固定容器尺寸不会裁切或拉伸',async t=>{
 const cwd=await mkdtemp(path.join(os.tmpdir(),'nmt-player-layout-'));t.after(()=>rm(cwd,{recursive:true,force:true}));
 await buildHtmlPlayer(cwd,{width:1080,height:1920,fps:30,nmt:{entry:'index.html'},scenes:[{id:'s1',startFrame:0,durationFrames:30}]});
 const html=await readFile(path.join(cwd,'player/index.html'),'utf8');
 assert.match(html,/<div id="stage"><div id="view">/);
 assert.match(html,/Math\.min\(stage\.clientWidth\/spec\.width,stage\.clientHeight\/spec\.height\)/);
 assert.match(html,/view\.style\.width=/);
 assert.doesNotMatch(html,/#view\{[^}]*aspect-ratio/,'不能只按宽度定高，否则窄高容器会溢出裁切');
 assert.match(html,/button\{appearance:none;border:0;border-radius:999px/,'播放按钮使用统一的圆角控件样式');
 assert.match(html,/select\{appearance:none;border:1px solid/,'镜头选择框使用统一的深色控件样式');
});
