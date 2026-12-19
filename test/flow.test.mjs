import {test} from 'node:test';
import assert from 'node:assert/strict';
import {defaultFlow,flowFor,nextStage,prevStage} from '../apps/server/src/workflow/flow.ts';
import {presets,assertPreset} from '../apps/server/src/skills/presets.ts';

test('flow 工具按预设返回审批链，缺省与未知回退默认流',()=>{
 assert.deepEqual(defaultFlow,['plan','keyframes','storyboard','production']);
 assert.deepEqual(flowFor({preset:'talkcraft-complete'}),defaultFlow);
 assert.deepEqual(flowFor({preset:'custom'}),defaultFlow);
 assert.deepEqual(flowFor({}),defaultFlow);
 assert.deepEqual(flowFor({preset:'onetake-complete'}),['plan','production']);
 const copy=flowFor({preset:'onetake-complete'});copy.push('keyframes');
 assert.deepEqual(flowFor({preset:'onetake-complete'}),['plan','production'],'返回副本，不污染预设');
 assert.equal(nextStage(['plan','production'],'plan'),'production');
 assert.equal(nextStage(['plan','production'],'production'),null);
 assert.equal(prevStage(['plan','production'],'production'),'plan');
 assert.equal(prevStage(['plan','keyframes','storyboard','production'],'production'),'storyboard');
 assert.equal(nextStage(['plan','keyframes','storyboard','production'],'plan'),'keyframes');
});
test('onetake 预设注册并声明 flow',()=>{
 const preset=assertPreset('onetake-complete');
 assert.equal(preset.skillId,'onetake');
 assert.deepEqual(preset.flow,['plan','production']);
 assert.equal(preset.nativeEditor,'generic');
 assert.equal(presets['talkcraft-complete'].flow,undefined);
});
