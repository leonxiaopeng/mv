import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm,access} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {prepareSoundTools} from '../apps/server/src/skills/sound-tools.ts';

test('sound resources resolve roles, expose missing tools honestly, and only write task context',async t=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'studio-sound-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const skill=path.join(root,'installed');await mkdir(skill);await writeFile(path.join(skill,'SKILL.md'),'# tool');
 const config=path.join(root,'registry.json');await writeFile(config,JSON.stringify({schemaVersion:1,tools:[{id:'custom-foley',role:'physical',root:skill,entry:'SKILL.md'},{id:'custom-review',role:'review',root:path.join(root,'absent'),entry:'SKILL.md',command:path.join(root,'absent-bin')}]}));
 const index=path.join(root,'shared-index.json');await writeFile(index,JSON.stringify({entries:[]}));
 const cwd=path.join(root,'task');assert.deepEqual(await prepareSoundTools(cwd,config,index),[skill]);
 const result=JSON.parse(await readFile(path.join(cwd,'skills_producer/context/sound-tools.json'),'utf8'));
 assert.equal(result.libraryIndex,index);
 await assert.rejects(access(path.join(cwd,'skills_producer/context/sound-library.json')),{code:'ENOENT'});
 assert.equal(result.tools[0].available,true);assert.equal(result.tools[0].validation,'not-run');
 assert.equal(result.tools[1].available,false);assert.equal(result.tools[1].commandAvailable,false);
 assert.ok(result.rules.some(line=>line.includes('禁止自动上传')));
 assert.equal(await readFile(path.join(skill,'SKILL.md'),'utf8'),'# tool');
});
