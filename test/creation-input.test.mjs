import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {createProjectInput} from '../apps/server/src/routes/create-project.ts';
import {presets} from '../apps/server/src/skills/presets.ts';

test('创建输入无固定预设：可独立选无/多 Skill、参考视频、渲染目标和案例偏好',async()=>{
 const record={id:'reference',videoFile:'reference.mp4'};
 const options={uploadsRoot:'/synthetic',presets,skills:{a:{id:'a'},b:{id:'b'}},breakdown:{read:async()=>record}};
 for(const skillIds of [[],['a','b']])for(const useReference of [false,true]){
  const input={preset:'custom',title:'example',brief:'根据素材创作',assets:[],config:{creation:{agent:'a',artifact:'indexed',skillIds,renderTarget:null}},...(useReference?{referenceVideoId:record.id}:{}),creativeReferences:{caseIds:['lib-example','lib-example'],preferences:['图形简洁','图形简洁']}};
  const result=await createProjectInput({...options,input});
  assert.deepEqual(result.config.creation.skillIds,skillIds);assert.equal(Boolean(result.referenceSource),useReference);
  assert.deepEqual(result.creativeReferences,{caseIds:['lib-example'],preferences:['图形简洁']});
 }
 await assert.rejects(()=>createProjectInput({...options,input:{config:{creation:{skillIds:['a',3]}}}}),/Skill/);
 await assert.rejects(()=>createProjectInput({...options,input:{config:{creation:{renderTarget:'invalid'}}}}),/渲染目标/);
});


test('已拆片参考、风格和多 Skill 独立组合，参考与风格由服务端实际快照',async t=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'studio-input-style-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const old=process.env.STYLE_LIBRARY_ROOT;process.env.STYLE_LIBRARY_ROOT=root;
 t.after(()=>{if(old===undefined)delete process.env.STYLE_LIBRARY_ROOT;else process.env.STYLE_LIBRARY_ROOT=old});
 await mkdir(path.join(root,'paper'),{recursive:true});
 await writeFile(path.join(root,'paper','style.json'),JSON.stringify({slug:'paper',en:'Paper',cn:'纸片风格',category_cn:'合成'}));
 const record={id:'reference',title:'独立参考',stage:'ready',videoFile:'reference.mp4',outputs:{scenes:[{id:'shot',start:0,end:1,motion:'推入'}]}};
 for(const skillIds of [[],['a','b']]){
  const input={title:'example',brief:'根据素材创作',assets:[],preset:'custom',config:{creation:{agent:'a',artifact:'indexed',skillIds,renderTarget:'timeline'}},template:{styleLibrary:'lemo-opuscar',style:{id:'paper',name:'客户端伪称'}},referenceBreakdownId:'reference'};
  const result=await createProjectInput({input,uploadsRoot:root,presets,skills:{a:{id:'a'},b:{id:'b'}},breakdown:{read:async()=>record}});
  assert.deepEqual(result.config.creation.skillIds,skillIds);
  assert.equal(result.referenceBreakdown.meta.id,'reference');
  assert.equal(result.referenceBreakdown.scenes[0].motion,'推入');
  assert.match(result.referenceBreakdown.snapshotHash,/^[a-f0-9]{64}$/);
  assert.equal(result.template.style.name,'Paper');
 }
});
