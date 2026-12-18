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
