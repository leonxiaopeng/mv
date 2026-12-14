import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {observedReads} from '../apps/server/src/agents/reads.ts';
import {verifySkillSources} from '../packages/shared/src/contracts.ts';
test('从 stream-json 记录中提取实际读取的文件路径',()=>{
 const transcript=[
  JSON.stringify({type:'assistant',message:{content:[{type:'tool_use',name:'Read',input:{file_path:'/Users/x/.agents/skills/video-shotcraft/SKILL.md'}}]}}),
  JSON.stringify({type:'item.completed',item:{type:'command_execution',command:'cat /Users/x/.agents/skills/table-video/SKILL.md'}}),
  'not json',
 ];
 const result=observedReads(transcript.join('\n'));
 assert.ok(result.toolEvents>=2);
 assert.ok(result.paths.includes('/Users/x/.agents/skills/video-shotcraft/SKILL.md'));
 assert.ok(result.paths.includes('/Users/x/.agents/skills/table-video/SKILL.md'));
});
test('识别 Codex shell 引号和 Skill 根目录变量中的读取路径',()=>{
 const root='/Users/x/.codex/skills/video-talkcraft';
 const transcript=[
  JSON.stringify({type:'item.completed',item:{type:'command_execution',command:`/bin/zsh -lc 'cat ${root}/SKILL.md'`}}),
  JSON.stringify({type:'item.completed',item:{type:'command_execution',command:`/bin/zsh -c "s=${root}\nsed -n '1,20p' \"$s/references/cinematography.md\"\ncat \"$s/references/cards/strike-and-replace.md\""`}}),
  JSON.stringify({type:'item.completed',item:{type:'command_execution',command:`printf '${root}/references/not-read.md' > plan.json`}}),
 ].join('\n');
 const result=observedReads(transcript);
 assert.ok(result.paths.includes(`${root}/SKILL.md`));
 assert.ok(result.paths.includes(`${root}/references/cinematography.md`));
 assert.ok(result.paths.includes(`${root}/references/cards/strike-and-replace.md`));
 assert.ok(!result.paths.includes(`${root}/references/not-read.md`));
});
test('Skill 依据必须真实存在；缺少读取记录时明确标注未记录',async t=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'evidence-'));t.after(()=>rm(root,{recursive:true,force:true}));
 await mkdir(path.join(root,'references'),{recursive:true});await writeFile(path.join(root,'references','cinematography.md'),'#');
 assert.deepEqual(verifySkillSources({claimed:['references/cinematography.md'],roots:[root]}),{existence:'passed',readEvidence:'未记录（该执行器不提供读取记录）'});
 assert.throws(()=>verifySkillSources({claimed:['references/missing.md'],roots:[root]}),/不存在/);
 const observed=[path.join(root,'references','cinematography.md')];
 assert.match(verifySkillSources({claimed:['references/cinematography.md'],observed,roots:[root]}).readEvidence,/1 项/);
 assert.throws(()=>verifySkillSources({claimed:['references/cinematography.md'],observed:['/elsewhere/SKILL.md'],roots:[root]}),/没有证据/);
});
