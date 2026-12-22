import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {findStyle,injectStyleContext,listStyleLibraries,styleLibraryNote,styleSnapshot} from '../apps/server/src/styles/library.ts';
import {access,readFile} from 'node:fs/promises';

// 一个最小 Lemo-Opuscar 结构的临时风格库；真实本机库是否存在不影响用例。
async function fixture(t){
 const root=await mkdtemp(path.join(os.tmpdir(),'style-lib-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const styles=path.join(root,'styles');await mkdir(styles,{recursive:true});
 await writeFile(path.join(styles,'README.md'),'# styles');
 const make=async(slug,meta,poster=true)=>{
  const dir=path.join(styles,slug);await mkdir(dir,{recursive:true});
  await writeFile(path.join(dir,'style.json'),JSON.stringify({slug,...meta}));
  await writeFile(path.join(dir,'STYLE.md'),'# '+meta.en+'\n秘密文档正文');
  if(poster)await writeFile(path.join(dir,'poster.jpg'),'jpg');
 };
 await make('paper-popup',{en:'Paper Pop-up Book',cn:'纸片立体书',category_en:'3D & Miniature',category_cn:'立体微缩',film:'Pip',film_cn:'小精灵',line:'A pop-up book.',line_cn:'立体书打开。',uses:["Children's books","Game trailers"]});
 await make('watercolor',{en:'Watercolor Brush',cn:'水彩笔刷',category_en:'Painting & Illustration',category_cn:'绘画插画',film:'Rain',film_cn:'雨',line:'Follow the rain.',line_cn:'跟着雨。',uses:['Explainers']},false);
 await make('my-style',{en:'My Style',cn:'我的风格'});
 const previous=process.env.STYLE_LIBRARY_ROOT;process.env.STYLE_LIBRARY_ROOT=root;
 t.after(()=>{if(previous===undefined)delete process.env.STYLE_LIBRARY_ROOT;else process.env.STYLE_LIBRARY_ROOT=previous});
 return root;
}

test('风格库：从 STYLE_LIBRARY_ROOT 读取整片风格，跳过 my-style 教学模板，保留海报标记',async t=>{
 await fixture(t);
 const {libraries,styles}=await listStyleLibraries();
 const library=libraries.find(item=>item.id==='lemo-opuscar');
 assert.ok(library,'应识别出 lemo-opuscar 风格库');
 assert.equal(library.count,2);
 assert.deepEqual(styles.map(style=>style.id).sort(),['paper-popup','watercolor']);
 const popup=styles.find(style=>style.id==='paper-popup');
 assert.equal(popup.nameCn,'纸片立体书');assert.equal(popup.category,'立体微缩');assert.equal(popup.poster,true);
 assert.equal(styles.find(style=>style.id==='watercolor').poster,false);
 assert.match(library.attribution,/Lemo-Opuscar/);
 assert.match(library.license,/CC BY-NC/);
});

test('风格库：摘要注入提示包含风格、适用题材与署名，但不复制 STYLE.md 正文',async t=>{
 await fixture(t);
 const entry=await findStyle('lemo-opuscar','paper-popup');
 assert.ok(entry&&entry.dir);
 const snapshot=styleSnapshot(entry);
 assert.equal(snapshot.styleId,'paper-popup');assert.equal(snapshot.library,'lemo-opuscar');
 assert.equal(snapshot.lineCn,'立体书打开。');
 const note=styleLibraryNote(snapshot);
 assert.match(note,/纸片立体书 · Paper Pop-up Book/);
 assert.match(note,/立体书打开。/);
 assert.match(note,/Game trailers/);
 assert.match(note,/Lemo-Opuscar by Lemomo \(LemoLab\)/);
 assert.ok(!JSON.stringify(snapshot).includes('秘密文档正文'));
 assert.equal(styleLibraryNote(null),'');
 assert.equal(await findStyle('lemo-opuscar','../etc'),null);
 assert.equal(await findStyle('lemo-opuscar','my-style'),null);
 assert.equal(await findStyle('no-such-library','paper-popup'),null);
});

test('风格库：项目创建接受整片风格并写入 task.template.style，规划提示带上风格说明',async t=>{
 await fixture(t);
 const {Store}=await import('../apps/server/src/database/store.ts');
 const {Workflow}=await import('../apps/server/src/workflow/machine.ts');
 const {IndexedArtifactAdapter}=await import('../apps/server/src/artifacts/collector.ts');
 const {validateArtifact,validatePlan}=await import('../packages/shared/src/contracts.ts');
 const root=await mkdtemp(path.join(os.tmpdir(),'studio-style-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const store=new Store(root);t.after(()=>store.db.close());
 const prompts=[];
 const agent={id:'replacement',check:async()=>{},execute:async(task,{cwd,prompt})=>{if(task.stage==='plan'){prompts.push(prompt);await writeFile(path.join(cwd,'creative-plan.json'),JSON.stringify({schemaVersion:2,understanding:{summary:'素材'},style:{direction:'水彩'},assets:{existing:[],needs:[]},scenes:[{id:'s01',purpose:'开场',narration:'一句',visual:'水彩晕开',durationSeconds:2}],skillSources:['SKILL.md']}))}return {workDir:cwd}}};
 const skillRoot=path.join(root,'fixture-skill');await mkdir(skillRoot,{recursive:true});await writeFile(path.join(skillRoot,'SKILL.md'),'# skill');
 const skill={id:'alternative',check:async()=>{},prepareTask:async()=>'',validateOutput:validateArtifact,validatePlan,readDirs:async()=>[skillRoot]};
 const w=new Workflow({store,root,uploadsRoot:path.join(root,'uploads'),agents:{replacement:agent},skills:{alternative:skill},artifacts:{indexed:new IndexedArtifactAdapter()},renderer:{check:async()=>{},render:async()=>{}}});
 const config=Object.fromEntries(['plan','keyframes','storyboard','production'].map(stage=>[stage,{agent:'replacement',skill:'alternative',artifact:'indexed'}]));
 const p=w.create({aspect:'16:9',title:'风格',brief:'b',config,template:{styleLibrary:'lemo-opuscar',style:{libraryTitle:'Lemo-Opuscar 风格库',styleId:'watercolor',name:'Watercolor Brush',nameCn:'水彩笔刷',category:'绘画插画',film:'Rain',filmCn:'雨',line:'Follow the rain.',lineCn:'跟着雨。',uses:['Explainers'],attribution:'Lemo-Opuscar by Lemomo (LemoLab) · https://github.com/lemomo-ai/lemo-opuscar'}}});
 assert.equal(store.get(p.id).template.style.styleId,'watercolor');
 w.start(p.id);await w.tick();await w.tick();
 const x=store.get(p.id);
 assert.equal(x.status,'PLAN_REVIEW',x.error);
 const context=JSON.parse(await readFile(path.join(w.projectDirFor(x),'skills_producer/context/task.json'),'utf8'));
 assert.match(context.styleGuidance,/整片风格参考 · 风格库/);
 assert.match(context.styleGuidance,/水彩笔刷 · Watercolor Brush/);
 assert.match(context.styleGuidance,/skills_producer\/context\/style\/STYLE\.md/);
 assert.doesNotMatch(prompts[0],/水彩笔刷/);
 const styleDir=path.join(w.projectDirFor(store.get(p.id)),'skills_producer','context','style');
 assert.match(await readFile(path.join(styleDir,'STYLE.md'),'utf8'),/秘密文档正文/);
 await assert.rejects(()=>access(path.join(styleDir,'poster.jpg')));
 // 项目记录只保存元数据，不存 STYLE.md 正文。
 assert.ok(!JSON.stringify(store.get(p.id).template).includes('秘密文档正文'));
 assert.ok(!(x.revisions.plan.plan.warnings||[]).some(w=>/style/.test(w)));
 assert.throws(()=>w.create({title:'坏',brief:'b',config,template:{styleLibrary:'lemo-opuscar',style:{styleId:'../x'}}}),/所选风格无效/);
});

test('风格库：注入 STYLE.md 与海报到工作目录（只读上下文），不把正文写进快照',async t=>{
 await fixture(t);
 const entry=await findStyle('lemo-opuscar','paper-popup');
 const work=await mkdtemp(path.join(os.tmpdir(),'style-context-'));t.after(()=>rm(work,{recursive:true,force:true}));
 const written=await injectStyleContext(work,styleSnapshot(entry));
 assert.equal(written.rules,true);assert.equal(written.poster,true);
 assert.match(await readFile(path.join(work,'skills_producer','context','style','STYLE.md'),'utf8'),/秘密文档正文/);
 assert.equal(await readFile(path.join(work,'skills_producer','context','style','poster.jpg'),'utf8'),'jpg');
 const note=styleLibraryNote({...styleSnapshot(entry),_hasStyleDoc:true,_hasPoster:true});
 assert.match(note,/完整规则文档/);assert.match(note,/poster\.jpg/);
 const note2=styleLibraryNote({...styleSnapshot(entry),_hasStyleDoc:false,_hasPoster:false});
 assert.ok(!/STYLE\.md/.test(note2));assert.ok(!/poster\.jpg/.test(note2));
 assert.equal(await injectStyleContext(work,null),null);
});

test('风格库可作为任意预设的参考，由 Skill 自行决定如何使用',async t=>{
 const {assertPreset}=await import('../apps/server/src/skills/presets.ts');
 assert.equal(assertPreset('talkcraft-complete').styleLibrary,null);
 assert.equal(assertPreset('shotcraft-complete').styleLibrary,null);
 assert.equal(assertPreset('chaipian-remake').styleLibrary,'lemo-opuscar');
 assert.equal(assertPreset('table-sop-complete').styleLibrary,'lemo-opuscar');
 assert.equal(assertPreset('table-sop-talkcraft-motion').styleLibrary,'lemo-opuscar');
 const {Store}=await import('../apps/server/src/database/store.ts');
 const {Workflow}=await import('../apps/server/src/workflow/machine.ts');
 const {IndexedArtifactAdapter}=await import('../apps/server/src/artifacts/collector.ts');
 const root=await mkdtemp(path.join(os.tmpdir(),'studio-style-preset-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const store=new Store(root);t.after(()=>store.db.close());
 const w=new Workflow({store,root,uploadsRoot:path.join(root,'uploads'),agents:{a:{id:'a'}},skills:{s:{id:'s'},'video-talkcraft':{id:'video-talkcraft'},'video-shotcraft':{id:'video-shotcraft'},'table-video':{id:'table-video'}},artifacts:{i:new IndexedArtifactAdapter()},renderer:{}});
 const config={plan:{agent:'a',skill:'s',artifact:'i'},keyframes:{agent:'a',skill:'s',artifact:'i'},storyboard:{agent:'a',skill:'s',artifact:'i'},production:{agent:'a',skill:'s',artifact:'i'}};
 const styleTemplate={styleLibrary:'lemo-opuscar',style:{styleId:'paper-popup',name:'Paper Pop-up Book',nameCn:'纸片立体书',attribution:'Lemo-Opuscar by Lemomo (LemoLab)'}};
 // Talkcraft / Shotcraft 预设：带风格库不再被平台拒绝，作为参考写入项目。
 for(const preset of ['talkcraft-complete','shotcraft-complete']){
  const made=w.create({aspect:'16:9',title:'t',brief:'b',preset,config:Object.fromEntries(Object.entries(config).map(([stage,value])=>[stage,{...value,skill:preset==='shotcraft-complete'?'video-shotcraft':'video-talkcraft'}])),template:{...styleTemplate,skill:preset==='shotcraft-complete'?'video-shotcraft':'video-talkcraft'}});
  assert.equal(store.get(made.id).template.style.styleId,'paper-popup');
 }
 // Table-VideoSOP 预设：接受风格库并写入项目。
 const p=w.create({aspect:'16:9',title:'t',brief:'b',preset:'table-sop-complete',config:Object.fromEntries(Object.entries(config).map(([stage,value])=>[stage,{...value,skill:'table-video'}])) ,template:{...styleTemplate,skill:'table-video'}});
 assert.equal(store.get(p.id).template.style.styleId,'paper-popup');
 assert.equal(store.get(p.id).template.styleLibrary,'lemo-opuscar');
});
