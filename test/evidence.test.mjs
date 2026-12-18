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
test('识别引号、变量与 cd 后相对路径的读取，且不把重定向当成读取',()=>{
 const root='/Users/x/.codex/skills/video-talkcraft';
 const cwd='/Users/x/work/job';
 const transcript=[
  JSON.stringify({type:'item.completed',item:{type:'command_execution',command:`/bin/zsh -lc 'cat ${root}/SKILL.md'`}}),
  // Codex 常把多条命令塞进一个脚本，先 cd 再用相对路径读取。
  JSON.stringify({type:'item.completed',item:{type:'command_execution',command:`/bin/zsh -c "cd ${root}\nls template/cards | rg 'slow-push|scribble'\nhead -65 references/shot-design.md\ncat references/cards/strike-and-replace.md > /dev/null 2>&1"`}}),
  JSON.stringify({type:'item.completed',item:{type:'command_execution',command:`/bin/zsh -c "s=${root}\nsed -n '1,20p' \\"$s/references/cinematography.md\\""`}}),
  JSON.stringify({type:'item.completed',item:{type:'command_execution',command:`printf '${root}/references/not-read.md' > plan.json`}}),
  JSON.stringify({type:'item.completed',item:{type:'command_execution',command:`echo hello > ${root}/references/written-not-read.md`}}),
 ].join('\n');
 const result=observedReads(transcript,cwd);
 assert.ok(result.paths.includes(`${root}/SKILL.md`));
 assert.ok(result.paths.includes(`${root}/references/shot-design.md`));
 assert.ok(result.paths.includes(`${root}/references/cinematography.md`));
 assert.ok(result.paths.includes(`${root}/references/cards/strike-and-replace.md`));
 assert.ok(!result.paths.includes(`${root}/references/not-read.md`));
 assert.ok(!result.paths.includes(`${root}/references/written-not-read.md`));
});
test('相对路径按任务目录解析，避免遗漏 Skill 之外的素材阅读',()=>{
 const cwd='/Users/x/work/job';
 const transcript=JSON.stringify({type:'item.completed',item:{type:'command_execution',command:'/bin/zsh -c "head -30 public/assets/audio/字幕.srt"'}});
 const result=observedReads(transcript,cwd);
 assert.ok(result.paths.includes('public/assets/audio/字幕.srt'));
 assert.ok(result.paths.includes(path.join(cwd,'public/assets/audio/字幕.srt')));
});
test('Skill 依据必须真实存在；缺少读取记录时明确标注未记录',async t=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'evidence-'));t.after(()=>rm(root,{recursive:true,force:true}));
 await mkdir(path.join(root,'references'),{recursive:true});await writeFile(path.join(root,'references','cinematography.md'),'#');
 assert.deepEqual(verifySkillSources({claimed:['references/cinematography.md'],roots:[root]}),{existence:'passed',readEvidence:'未记录（该执行器不提供读取记录）'});
 const missing=verifySkillSources({claimed:['references/missing.md'],roots:[root]});
 assert.equal(missing.existence,'warning');
 assert.match(missing.readEvidence,/不存在|未在本地找到/);
 const observed=[path.join(root,'references','cinematography.md')];
 assert.match(verifySkillSources({claimed:['references/cinematography.md'],observed,roots:[root]}).readEvidence,/1 项/);
 assert.match(verifySkillSources({claimed:['references/cinematography.md'],observed:['/elsewhere/SKILL.md'],roots:[root]}).readEvidence,/未能核实 1 项读取/);
 // 平台注入到任务工作目录的文件不是 Skill 资源；Agent 误写进 skillSources 时按任务目录真实文件接受。
 const workdir=path.join(root,'workdir');await mkdir(workdir,{recursive:true});await writeFile(path.join(workdir,'motion-registry.json'),'{}');
 assert.equal(verifySkillSources({claimed:['/skills/table-video/motion-registry.json'],roots:[root,workdir]}).existence,'passed');
 const missingSkill=verifySkillSources({claimed:['/skills/table-video/missing.json'],roots:[root,workdir]});
 assert.equal(missingSkill.existence,'warning');
});
