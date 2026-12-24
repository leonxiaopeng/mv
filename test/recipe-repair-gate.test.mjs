import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import os from 'node:os';import path from 'node:path';
import {enforceRecipeSelfCheck,recipeCheckRequiredForAudio} from '../apps/server/src/workflow/recipe-runtime.ts';
import {RECIPE_ID} from '../apps/server/src/workflow/recipe.ts';
import {studioSourceDigest} from '../packages/shared/src/studio-check.ts';
const sb={schemaVersion:1,fps:12,width:320,height:180,scenes:[{id:'s1',startFrame:0,durationFrames:12,narration:'',design:'标题',assets:[]}]};
const argsFor=cwd=>({cwd,ctx:{store:{job(){}}},project:{id:'x',preset:'chaipian-remake',recipe:RECIPE_ID,aspect:'16:9',assets:[]},prepared:{motionLibrary:{cards:[]}},job:{id:'j'},stage:'production',artifactInfo:{manifest:{engine:'timeline'},artifact:{},quality:{}}});
test('audio-review 仅混音变化不要求自查',()=>{
 const p={preset:'chaipian-remake',recipe:RECIPE_ID};
 assert.equal(recipeCheckRequiredForAudio({project:p,beforeDigest:'a',afterDigest:'a'}),false);
 assert.equal(recipeCheckRequiredForAudio({project:p,beforeDigest:'a',afterDigest:'b'}),true);
 assert.equal(recipeCheckRequiredForAudio({project:{preset:'chaipian-remake'},beforeDigest:'a',afterDigest:'b'}),false);
});
test('返修类：无报告失败，报告与当前工程一致则通过并写入 quality',async t=>{
 const cwd=await mkdtemp(path.join(os.tmpdir(),'recipe-repair-'));t.after(()=>rm(cwd,{recursive:true,force:true}));
 await writeFile(path.join(cwd,'storyboard.json'),JSON.stringify(sb));
 const a=argsFor(cwd);
 await assert.rejects(enforceRecipeSelfCheck(a),/自查|check-report/);
 const auto=argsFor(cwd);
 await enforceRecipeSelfCheck({...auto,allowPlatformReport:true});
 assert.equal(auto.artifactInfo.quality.checkReport.generatedBy,'platform','平台复跑通过后可自动补报告');
 const sourceDigest=await studioSourceDigest(cwd);
 await mkdir(path.join(cwd,'skills_producer/context'),{recursive:true});
 await writeFile(path.join(cwd,'skills_producer/context/check-report.json'),JSON.stringify({ok:true,sourceDigest,checkedAt:new Date().toISOString(),items:[]}));
 const r=await enforceRecipeSelfCheck(a);
 assert.equal(r.ok,true);
 assert.equal(a.artifactInfo.quality.checkReport.ok,true);
});

test('平台自查使用自己的输入，不信任 agent 可写的 check-input.json',async t=>{
 const cwd=await mkdtemp(path.join(os.tmpdir(),'recipe-repair-input-'));t.after(()=>rm(cwd,{recursive:true,force:true}));
 await mkdir(path.join(cwd,'skills_producer/context'),{recursive:true});
 await writeFile(path.join(cwd,'skills_producer/context/check-input.json'),JSON.stringify({stage:'plan',aspect:'16:9',scriptFirst:false,motionCardIds:[],assetPaths:[]}));
 const a=argsFor(cwd);
 await assert.rejects(enforceRecipeSelfCheck({...a,allowPlatformReport:true}),/未找到作品入口/,'篡改快照为 plan 不能绕过 production 入口检查');
});
