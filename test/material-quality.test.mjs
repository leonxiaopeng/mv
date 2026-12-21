import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {materialQuality} from '../apps/server/src/material/quality.ts';
import {runPreviewRefreshStage} from '../apps/server/src/workflow/stage-handlers.ts';

test('素材创作预览与导出分离质量档，其他预设保持默认',()=>{
 assert.equal(materialQuality({preset:'chaipian-remake'},'preview'),'preview');
 assert.equal(materialQuality({preset:'onetake-complete'},'preview'),'preview');
 assert.equal(materialQuality({preset:'talkcraft-complete'},'pilot'),'pilot');
});

test('素材创作刷新预览使用 final 质量与每帧一次截图，其他预设保持 preview',async t=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'mat-quality-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const calls=[];
 const run=async(project)=>{
  const projectDir=path.join(root,project.id);await mkdir(path.join(projectDir,'.studio'),{recursive:true});
  const revision={artifact:{renderEngine:'nmt',scenes:[{id:'s1',startFrame:0,durationFrames:12}],nmt:{entry:'s1.html'}},artifactManifest:{artifacts:[],engine:'nmt'},jobId:'job-1',hash:'h'};
  project.revisions={storyboard:revision};project.revisions.production=revision;
  const ctx={artifacts:{indexed:{verify:async()=>true}},renderer:{render:async(cwd,a,output,quality,options)=>{calls.push({quality,forceSingleSample:options?.forceSingleSample});await mkdir(path.dirname(output),{recursive:true});await writeFile(output,'x')}},abort:{signal:new AbortController().signal},syncWorkspace:async()=>{},store:{save:()=>{},job:()=>{}}};
  const job={stage:'preview-refresh',status:'running'};const store={save:()=>{},job:()=>{}};
  await runPreviewRefreshStage(ctx,project,job,projectDir,projectDir,path.join(projectDir,'.studio'),()=>{});
  return project;
 };
 await run({id:'p-material',preset:'chaipian-remake'});
 assert.deepEqual(calls.pop(),{quality:'final',forceSingleSample:true});
 await run({id:'p-other',preset:'talkcraft-complete'});
 assert.deepEqual(calls.pop(),{quality:'preview',forceSingleSample:undefined});
});
