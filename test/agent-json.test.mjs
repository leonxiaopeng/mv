import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseAgentFinalJson} from '../apps/server/src/agents/final-json.ts';

test('Agent 最终输出中的交互 JSON 即使被说明文字或代码块包裹也能识别',()=>{
 const value={interaction:{type:'choice',interactionId:'q1',question:'选择路线',options:[{label:'图文',value:'mixed'}]},summary:'需要确认'};
 assert.deepEqual(parseAgentFinalJson(JSON.stringify(value)),value);
 assert.deepEqual(parseAgentFinalJson('需要你确认一下：\n```json\n'+JSON.stringify(value)+'\n```'),value);
 assert.deepEqual(parseAgentFinalJson('先看下这个 {"ready":true} 然后再确认：\n'+JSON.stringify(value)),value);
});
