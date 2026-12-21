import {test} from 'node:test';
import assert from 'node:assert/strict';
import {normalizeInteractionQuestions,isInteractionAnswered,scopeScriptParagraph,findParagraphIndex} from '../apps/server/src/workflow/agent-view.ts';
import {sanitizeReviewShapes} from '../apps/server/src/workflow/review-notes.ts';
import {flowFor} from '../apps/server/src/workflow/flow.ts';
import {phaseStatus} from '../apps/server/src/workflow/phase-status.ts';
import {mimeForFile} from '../packages/shared/src/assets.ts';

test('normalizeInteractionQuestions 归一化单选、多选与自由问题',()=>{
 const single=normalizeInteractionQuestions({type:'question',question:'片子多长？'});
 assert.equal(single.length,1);
 assert.equal(single[0].kind,'question');
 assert.equal(single[0].question,'片子多长？');
 assert.equal(single[0].allowAgentDefault,true);
 const multi=normalizeInteractionQuestions({questions:[
  {id:'q1',kind:'choice',multiple:true,question:'选素材',options:[{label:'A',value:'a'},{label:'B',value:'b'},{bad:true}]},
  {question:'备注',options:[]},
  {kind:'choice',question:'无选项'},
 ]});
 assert.equal(multi[0].kind,'multi');
 assert.equal(multi[0].multiple,true);
 assert.deepEqual(multi[0].options,[{label:'A',value:'a'},{label:'B',value:'b'}]);
 assert.equal(multi[1].kind,'question');
 assert.equal(multi[2].kind,'question');
 assert.equal(multi[2].id,'q3');
 const answered=isInteractionAnswered({questions:multi},{q1:['a','b'],q2:'x',q3:'y'});
 assert.equal(answered,true);
 assert.equal(isInteractionAnswered({questions:multi},{q1:'a',q2:'x',q3:'y'}),false);
});

test('scopeScriptParagraph 只采纳目标段落，其余段落保持原样',()=>{
 const previous={text:'原文',paragraphs:[{id:'p1',narration:'一',sceneId:'s1',visualIntent:'旧'},{id:'p2',narration:'二',sceneId:'s2',visualIntent:'旧'}]};
 const incoming={paragraphs:[
  {id:'p1',narration:'被篡改',sceneId:'s1',visualIntent:'新'},
  {id:'p2',narration:'被篡改2',sceneId:'s2',visualIntent:'新2'},
 ]};
 const scoped=scopeScriptParagraph(previous,incoming,{index:0,id:'p1',sceneId:'s1'});
 // 目标段落采纳 Agent 的修订（口播锁定由后续 mergeLockedNarration 处理），其他段落保持原样
 assert.equal(scoped.paragraphs[0].narration,'被篡改');
 assert.equal(scoped.paragraphs[0].visualIntent,'新');
 assert.equal(scoped.paragraphs[1].narration,'二');
 assert.equal(scoped.paragraphs[1].visualIntent,'旧');
 assert.equal(previous.paragraphs[0].visualIntent,'旧');
 assert.equal(findParagraphIndex(previous,{index:1,sceneId:'s2'}),1);
 assert.equal(findParagraphIndex(previous,{index:0,id:'p1'}),0);
 assert.equal(findParagraphIndex(previous,{index:5}),-1);
 assert.throws(()=>scopeScriptParagraph(previous,{paragraphs:[]},{index:5}),/目标段落不存在/);
});

test('sanitizeReviewShapes 过滤非法形状并裁剪坐标与数量',()=>{
 const shapes=sanitizeReviewShapes(null,[
  {type:'ellipse',points:[{x:-1,y:2},{x:0.5,y:0.5}]},
  {type:'free',points:[{x:0.1,y:0.2},{x:'bad',y:0.3}]},
  {type:'triangle',points:[{x:0,y:0}]},
  {type:'arrow',points:[]},
 ]);
 assert.equal(shapes.length,2);
 assert.equal(shapes[0].type,'ellipse');
 assert.deepEqual(shapes[0].points,[{x:0,y:1},{x:0.5,y:0.5}]);
 assert.equal(shapes[1].type,'pen');
 assert.deepEqual(shapes[1].points,[{x:0.1,y:0.2}]);
 const many=sanitizeReviewShapes(null,Array.from({length:250},()=>({type:'rect',points:[{x:0,y:0},{x:1,y:1}]})));
 assert.equal(many.length,200);
 const dense=sanitizeReviewShapes(null,[{type:'pen',points:Array.from({length:5000},()=>({x:0,y:0}))}]);
 assert.equal(dense[0].points.length,4000);
 assert.deepEqual(sanitizeReviewShapes(null,'bad'),[]);
});

test('flowFor 对未知或缺失预设回退默认流程',()=>{
 assert.deepEqual(flowFor({preset:'unknown'}),['plan','keyframes','storyboard','production']);
 assert.deepEqual(flowFor({preset:'onetake-complete'}),['plan','production']);
 assert.deepEqual(flowFor({preset:'chaipian-remake'}),['plan','production']);
});


test('mimeForFile 对常见媒体扩展名返回正确 Content-Type，未知回退二进制',()=>{
 assert.equal(mimeForFile('/tmp/a.mp4'),'video/mp4');
 assert.equal(mimeForFile('clip.MOV'),'video/quicktime');
 assert.equal(mimeForFile('clip.webm'),'video/webm');
 assert.equal(mimeForFile('voice.wav'),'audio/wav');
 assert.equal(mimeForFile('cover.png'),'image/png');
 assert.equal(mimeForFile('font.woff2'),'font/woff2');
 assert.equal(mimeForFile('file.unknownext'),'application/octet-stream');
 assert.equal(mimeForFile('noext'),'application/octet-stream');
});

test('phaseStatus 按预设 flow 推导阶段状态：onetake 不因缺少首镜阶段卡住',()=>{
 const onetake={preset:'onetake-complete',revisions:{},checkpoints:{}};
 assert.equal(phaseStatus(onetake,{platform:'plan'}),'pending');
 const afterPlan={...onetake,revisions:{plan:{hash:'h'}},checkpoints:{plan:{status:'pending'}}};
 assert.equal(phaseStatus(afterPlan,{platform:'plan'}),'active');
 // plan 批准后 onetake 的 compose（platform=production）应可进入；不出现 keyframes/storyboard 待办
 const planApproved={...onetake,revisions:{plan:{hash:'h'}},checkpoints:{plan:{status:'approved'}}};
 assert.equal(phaseStatus(planApproved,{platform:'production'}),'active');
 assert.equal(phaseStatus(planApproved,{platform:'storyboard'}),'done');
 assert.equal(phaseStatus(planApproved,{platform:'keyframes'}),'done');
 const produced={...planApproved,revisions:{...planApproved.revisions,production:{hash:'p'}},status:'DELIVERY_REVIEW'};
 assert.equal(phaseStatus(produced,{platform:'production'}),'active');
 assert.equal(phaseStatus({...produced,checkpoints:{...produced.checkpoints,delivery:{status:'approved'}},status:'COMPLETED'},{platform:'export'}),'done');
 // 默认流程的 keyframes/storyboard 行为保持不变
 const dflt={preset:'talkcraft-complete',revisions:{plan:{hash:'h'}},checkpoints:{plan:{status:'approved'}}};
 assert.equal(phaseStatus(dflt,{platform:'keyframes'}),'pending');
 assert.equal(phaseStatus(dflt,{platform:'storyboard'}),'pending');
});
