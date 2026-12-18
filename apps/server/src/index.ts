import {assetPath,relativeAssetPath} from '../../../packages/shared/src/assets.ts';
import http from 'node:http';
import {mkdir,readFile,writeFile,stat,access,realpath} from 'node:fs/promises';
import {createReadStream} from 'node:fs';
import {randomBytes,createHash} from 'node:crypto';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {Store} from './database/store.ts';
import {Workflow} from './workflow/machine.ts';
import {loadRegistry} from './config/registry.ts';
import {startWorker} from './jobs/worker.ts';
import {projectRoutes} from './routes/projects.ts';
import {breakdownRoutes} from './routes/breakdowns.ts';
import {BreakdownService} from './breakdown/service.ts';
import {buildReferenceSnapshot} from './breakdown/reference.ts';
import {findStyle,listStyleLibraries,styleSnapshot} from './styles/library.ts';
import {hash} from '../../../packages/shared/src/contracts.ts';
import {providerRoutes} from './routes/providers.ts';
import {libraryRoutes} from './routes/library.ts';
import {LibraryManager} from './library/manager.ts';
import {safeFile} from './artifacts/collector.ts';
import {runtimeModules} from '../../renderer/src/engine.ts';
import {prepareTaskWorkspace} from './workflow/runtime-workspace.ts';
import {findStyleOption} from './artifacts/style-options.ts';
import {renderStylePreviewFrame} from './artifacts/style-frames.ts';
import {SkillRegistry} from './skills/registry.ts';
import {planCapabilities} from './skills/capability-planner.ts';
import {presets} from './skills/presets.ts';
import {AssetProviderRegistry} from './assets/providers/registry.ts';
import {LocalAssetProvider,ManualAssetProvider} from './assets/providers/local.ts';
import {OpenverseAssetProvider,WebAssetProvider,WebpageCaptureProvider} from './assets/providers/web.ts';
import {UploadAssetProvider} from './assets/providers/upload.ts';
import {projectUploadDir} from './assets/location.ts';

const base=path.resolve(fileURLToPath(new URL('../../..',import.meta.url))),root=path.join(base,'projects');await mkdir(root,{recursive:true});
const store=new Store(path.join(base,'data'));
const {agents,skills,artifacts,editors,renderer,defaults,capabilities:adapterCapabilities}=await loadRegistry(process.env.ADAPTER_CONFIG||path.join(base,'config/adapters.json'));
const uploadsRoot=path.join(base,'data/uploads');
const skillRegistry=new SkillRegistry({storeRoot:path.join(base,'data'),skills});
await skillRegistry.refresh().catch(error=>console.error('Skill 能力注册失败：',error.message));
const providers=new AssetProviderRegistry([
 new LocalAssetProvider({uploadsRoot,getProject:(id)=>{try{return store.get(id)}catch{return null}}}),
 new ManualAssetProvider({uploadsRoot,getProject:(id)=>{try{return store.get(id)}catch{return null}}}),
 new UploadAssetProvider(),
 new WebAssetProvider(),
 new WebpageCaptureProvider(),
 new OpenverseAssetProvider(),
]);
// No per-video Remotion project, dependency install or node_modules: timeline
// projects are pure data and render through the shared bundle; native-source
// Skills have the shared runtime injected by the renderer's module resolution.
const library=new LibraryManager({store,root:path.join(base,'data/library')});
const workflow=new Workflow({store,root,agents,skills,editors,artifacts,renderer,defaults,providers,uploadsRoot,library,prepareWorkspace:(cwd:string)=>prepareTaskWorkspace(cwd,runtimeModules)});await workflow.migrateProjectDirectories().catch(error=>console.error('项目目录迁移失败：',error.message));
const breakdown=new BreakdownService({root:path.join(base,'data/breakdowns'),skillRoot:path.join(base,'skills/chaipian'),agents,defaultAgent:process.env.BREAKDOWN_AGENT||null});
// 「拆片复刻」创建项目的服务端入口：在服务端读取并冻结拆片快照，前端不能伪造参考镜头表。
const buildReferenceBreakdown=async(id:string)=>{const record=await breakdown.read(id);return {...buildReferenceSnapshot(record),snapshotHash:hash(buildReferenceSnapshot(record))}};
const projectDirFor=(project:any)=>typeof workflow.projectDirFor==='function'?workflow.projectDirFor(project):path.join(root,project.id);
const port=Number(process.env.PORT||5173),origin=`http://127.0.0.1:${port}`,token=randomBytes(32).toString('hex');
const json=(res,status,data)=>{if(res.headersSent||res.writableEnded||res.destroyed)return;res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify(data))};
async function sendFile(res,file,headers,status=200){const content=await readFile(file);if(res.headersSent||res.writableEnded||res.destroyed)return;res.writeHead(status,headers);res.end(content)}
async function body(req,max=1024*1024){const chunks=[];let size=0;for await(const chunk of req){size+=chunk.length;if(size>max)throw new Error('上传超出大小限制');chunks.push(chunk)}return Buffer.concat(chunks)}
async function media(req,res,file){const info=await stat(file);const range=req.headers.range;const match=range?.match(/^bytes=(\d+)-(\d*)$/);let start=0,end=info.size-1,status=200;if(match){start=Number(match[1]);end=match[2]?Math.min(Number(match[2]),end):end;status=206;if(start>end||start>=info.size){res.writeHead(416);res.end();return}}if(res.headersSent||res.writableEnded||res.destroyed)return;res.writeHead(status,{'Content-Type':'video/mp4','Accept-Ranges':'bytes','Content-Length':end-start+1,...(status===206?{'Content-Range':`bytes ${start}-${end}/${info.size}`}:{})});const stream=createReadStream(file,{start,end});stream.on('error',()=>{if(!res.writableEnded)res.destroy()});res.on('close',()=>stream.destroy());stream.pipe(res)}
// Skill runtime declarations (creative modes, bundled tools) are read per
// request so a Skill update is visible without restarting the controller.
const skillModes=async(skillId:string)=>{const skill=skills[skillId];try{return skill&&typeof skill.runtime==='function'?(await skill.runtime()).modes||[]:[]}catch{return []}};
const presetWithCapabilities=async(preset:any)=>{
 const capabilities=await planCapabilities({presetId:preset.id,skills,editors});
 const modes=await skillModes(preset.skillId);
 const runtime=skills[preset.skillId]?.runtime?await skills[preset.skillId].runtime().catch(()=>null):null;
 return {...preset,capabilities,creationModes:modes,runtime:runtime?{workbenchLabel:runtime.workbenchLabel||null,captureAvailable:Boolean(runtime.captureCommand&&runtime.captureCommand!=='unavailable'),sfxSourcing:Boolean(runtime.sfxSourcing)}:null};
};
const capabilities=async()=>({adapters:await adapterCapabilities(),presets:await Promise.all(Object.values(presets).map(presetWithCapabilities)),providers:await providers.describe()});
const server=http.createServer(async(req,res)=>{try{
 if(!['127.0.0.1:'+port,'localhost:'+port].includes(String(req.headers.host)))throw new Error('无效 Host');
 const url=new URL(req.url,origin),parts=url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
 if(req.method==='GET'&&url.pathname==='/'){await sendFile(res,path.join(base,'apps/web/dist/index.html'),{'Content-Type':'text/html; charset=utf-8','Set-Cookie':`studio=${token}; HttpOnly; SameSite=Strict; Path=/`});return}
 if(req.method!=='GET'){if(req.headers.origin&&![origin,`http://localhost:${port}`].includes(String(req.headers.origin)))throw new Error('来源不允许');if(!req.headers.cookie?.split('; ').includes(`studio=${token}`))throw new Error('请先在浏览器打开工作台')}
 if(url.pathname==='/api/capabilities'){json(res,200,await capabilities());return}
 if(url.pathname==='/api/presets'&&req.method==='GET'){json(res,200,await Promise.all(Object.values(presets).map(presetWithCapabilities)));return}
 if(url.pathname==='/api/providers'&&req.method==='GET'){json(res,200,await providers.describe());return}
 if(url.pathname==='/api/skills'&&req.method==='GET'){json(res,200,await skillRegistry.list());return}
 if(parts[0]==='api'&&parts[1]==='skills'&&parts[2]&&parts[3]==='revalidate'&&req.method==='POST'){json(res,200,await skillRegistry.revalidate(parts[2]));return}
 if(parts[0]==='api'&&parts[1]==='skills'&&parts[2]&&req.method==='GET'){const entry=(await skillRegistry.list()).find((item:any)=>item.id===parts[2]);if(!entry)throw new Error('Skill 尚未注册');json(res,200,entry);return}
 if(url.pathname==='/api/style-libraries'&&req.method==='GET'){json(res,200,await listStyleLibraries());return}
 if(parts[0]==='api'&&parts[1]==='style-libraries'&&parts[2]&&parts[3]==='styles'&&parts[4]&&parts[5]==='poster'&&parts.length===6&&req.method==='GET'){const entry=await findStyle(parts[2],parts[4]);if(!entry)throw new Error('风格不存在');const file=path.join(entry.dir,'poster.jpg');await sendFile(res,file,{'Content-Type':'image/jpeg','Cache-Control':'private, max-age=3600'});return}
 if(parts[0]==='api'&&parts[1]==='templates'&&parts[2]&&req.method==='GET'){const skill=skills[parts[2]];if(!skill)throw new Error('未知 Skill');let cards=[];if(typeof skill.motionLibrary==='function'){try{cards=await skill.motionLibrary()}catch{}}const themes=typeof skill.styleThemes==='function'?await skill.styleThemes():[];const labels=typeof skill.templateLabels==='function'?await skill.templateLabels():{};json(res,200,{skill:parts[2],cards,themes,labels});return}
 if(parts[0]==='api'&&parts[1]==='motions'&&parts[2]&&req.method==='GET'){const skill=skills[parts[2]];if(!skill?.motionLibrary)throw new Error('该 Skill 没有可浏览的动效库');if(parts.length===3){json(res,200,await skill.motionLibrary());return}if(parts.length===5&&parts[4]==='doc'&&skill.motionDoc){json(res,200,await skill.motionDoc(parts[3]));return}if(parts.length===4&&parts[3]==='_modes'&&skill.runtime){json(res,200,{modes:(await skill.runtime()).modes||[]});return}if(parts[3]==='_lib'&&skill.motionAsset){const mediaInfo=await skill.motionAsset(parts.slice(4));await sendFile(res,mediaInfo.file,{'Content-Type':mediaInfo.mime,'Cache-Control':'private, max-age=3600'});return}if(parts.length===5&&parts[4]==='thumb'&&skill.motionThumb){const mediaInfo=await skill.motionThumb(parts[3]);await sendFile(res,mediaInfo.file,{'Content-Type':mediaInfo.mime,'Cache-Control':'private, max-age=3600'});return}if(parts.length===5&&parts[4]==='preview'){const mediaInfo=await skill.motionPreview(parts[3]);const body=await readFile(mediaInfo.file);if(mediaInfo.mime.startsWith('text/html')){// Demo pages resolve ../_lib relative to their own directory; serving them as
  // a self-contained data document keeps the library iframe workable.
  res.writeHead(200,{'Content-Type':mediaInfo.mime,'Cache-Control':'private, max-age=3600'});res.end(body.toString('utf8').replace(/href="\.\.\/_lib\/([^"]+)"/g,(_,file)=>`href="/api/motions/${encodeURIComponent(parts[2])}/_lib/${file}"`));return}res.writeHead(200,{'Content-Type':mediaInfo.mime,'Cache-Control':'private, max-age=3600'});res.end(body);return}}
 if(url.pathname==='/api/assets'&&req.method==='POST'){
  const relativePath=assetPath(decodeURIComponent(String(req.headers['x-relative-path']||req.headers['x-filename']||'asset'))),name=path.basename(relativePath);
  const file=path.join(uploadsRoot,relativePath),content=await body(req,500*1024*1024);
  await mkdir(path.dirname(file),{recursive:true});
  try{await writeFile(file,content,{flag:'wx'})}catch(error:any){
   if(error.code!=='EEXIST')throw error;
   const existing=await readFile(file);
   if(createHash('sha256').update(existing).digest('hex')!==createHash('sha256').update(content).digest('hex'))throw new Error('上传目录中已有同名但内容不同的文件，请更换目录名或移走旧版本：'+relativePath);
  }
  json(res,200,{name,relativePath,path:file});return;
 }
 if(url.pathname==='/api/assets/manual'&&req.method==='POST'){
  // A manual supplement is uploaded into data/uploads/<project>/_manual and
  // only becomes project material after the user links it to a need.
  const projectId=String((req.headers['x-project']||'')),relativePath=assetPath(decodeURIComponent(String(req.headers['x-relative-path']||req.headers['x-filename']||'asset')));
  if(!projectId)throw new Error('缺少项目 ID');
  const project=store.get(projectId);
  const file=path.join(projectUploadDir(project,uploadsRoot),'_manual',relativePath);
  await mkdir(path.dirname(file),{recursive:true});await writeFile(file,await body(req,500*1024*1024));
  json(res,200,{name:path.basename(relativePath),relativePath:path.posix.join('_manual',relativePath),path:file});return;
 }
 if(url.pathname==='/api/projects'){if(req.method==='GET'){json(res,200,store.list().map((project:any)=>({id:project.id,title:project.title,status:project.status,preset:project.preset,assets:project.assets,sourceFolder:project.sourceFolder,referenceBreakdown:project.referenceBreakdown?.meta?{id:project.referenceBreakdown.meta.id,title:project.referenceBreakdown.meta.title,sceneCount:project.referenceBreakdown.scenes?.length||0}:null,createdAt:project.createdAt,updatedAt:project.updatedAt})));return}const input=JSON.parse((await body(req)).toString());const seen=new Set();for(const asset of input.assets||[]){const relativePath=relativeAssetPath(asset);if(seen.has(relativePath))throw new Error('重复素材路径：'+relativePath);seen.add(relativePath);if(typeof asset.name!=='string'||path.basename(asset.name)!==asset.name||typeof asset.path!=='string'||!asset.path.startsWith(uploadsRoot+path.sep))throw new Error('素材必须通过工作台上传');await access(asset.path)}for(const reference of input.references||[]){relativeAssetPath(reference);if(typeof reference.name!=='string'||path.basename(reference.name)!==reference.name||typeof reference.path!=='string'||!reference.path.startsWith(uploadsRoot+path.sep))throw new Error('参考图片必须通过工作台上传');await access(reference.path)}if(input.referenceBreakdownId){input.referenceBreakdown=await buildReferenceBreakdown(String(input.referenceBreakdownId))}else if(input.referenceBreakdown){throw new Error('拆片参考必须通过拆片记录 ID 选择')}if(input.template?.styleLibrary&&input.template?.style){const entry=await findStyle(String(input.template.styleLibrary),String(input.template.style.id||''));if(!entry)throw new Error('所选风格不存在于本机风格库：'+input.template.styleLibrary+'/'+String(input.template.style.id||''));input.template={...input.template,style:styleSnapshot(entry)}}if(input.creationMode){const presetId=input.preset||input.config?.preset||input.config?.preset;const preset=presetId&&presetId!=='custom'?presets[presetId]:null;const modes=await skillModes(preset?.skillId||'');if(modes.length){const chosen=modes.find((mode:any)=>mode.id===input.creationMode);if(!chosen)throw new Error('未知创作模式：'+input.creationMode);if(!chosen.supported)throw new Error(`当前平台暂不支持创作模式「${chosen.label}」：${chosen.note||'请改用其他模式'}`)}}
json(res,201,workflow.create(input));return}
 if(await projectRoutes({req,res,url,parts,store,workflow,json,body,base,skills,editors,providers,skillRegistry}))return;
 if(await breakdownRoutes({req,res,url,parts,breakdown,json,body,sendFile,media}))return;
 if(await providerRoutes({req,res,url,parts,store,workflow,json,body,base,providers,uploadsRoot}))return;
 if(await libraryRoutes({req,res,url,parts,library,json,body,store,workflow,uploadsRoot}))return;
 if(parts[0]==='project-input'&&parts.length===3&&req.method==='GET'){const project=store.get(parts[1]),index=Number(parts[2]),asset=Number.isInteger(index)?project.assets[index]:null;if(!asset)throw new Error('素材不存在');const rootUploads=await realpath(uploadsRoot),file=await realpath(asset.path);if(!file.startsWith(rootUploads+path.sep))throw new Error('素材路径无效');const ext=path.extname(file).toLowerCase(),mime={'.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp','.gif':'image/gif','.svg':'image/svg+xml','.mp4':'video/mp4','.webm':'video/webm','.mp3':'audio/mpeg','.wav':'audio/wav','.m4a':'audio/mp4'}[ext];if(!mime)throw new Error('素材不支持预览');if(ext==='.mp4'){await media(req,res,file);return}await sendFile(res,file,{'Content-Type':mime,'Cache-Control':'private, max-age=3600'});return}
 if(parts[0]==='asset-input'&&parts.length===3&&req.method==='GET'){const project=store.get(parts[1]);const requested=new URL(req.url,origin).searchParams.get('path')||'';const asset=(project.assetManifest?.assets||[]).find((item:any)=>item.relativePath===requested);if(!asset?.path)throw new Error('素材不存在');const rootUploads=await realpath(uploadsRoot),file=await realpath(asset.path);if(!file.startsWith(rootUploads+path.sep))throw new Error('素材路径无效');const ext=path.extname(file).toLowerCase(),mime={'.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp','.gif':'image/gif','.svg':'image/svg+xml','.mp4':'video/mp4','.webm':'video/webm'}[ext];if(!mime)throw new Error('该素材不支持预览');if(ext==='.mp4'){await media(req,res,file);return}await sendFile(res,file,{'Content-Type':mime,'Cache-Control':'private, max-age=3600'});return}
 if(parts[0]==='artifact-media'&&parts.length>=4&&req.method==='GET'){const project=store.get(parts[1]);const revision=[...Object.values(project.revisions),...(project.revisionHistory||[]).map((entry:any)=>entry.revision)].find((entry:any)=>entry.jobId===parts[2]) as any;const relative=parts.slice(3).join('/');if(!revision?.artifactManifest?.artifacts.some((item:any)=>item.path===relative))throw new Error('产物不存在');const ext=path.extname(relative).toLowerCase();const mime={'.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp','.gif':'image/gif','.svg':'image/svg+xml','.mp4':'video/mp4','.webm':'video/webm'}[ext];if(!mime)throw new Error('该产物不支持预览');const file=await safeFile(revision.cwd,relative);if(ext==='.mp4'){await media(req,res,file);return}await sendFile(res,file,{'Content-Type':mime,'Cache-Control':'private, max-age=3600'});return}
 if(parts[0]==='design-keyframe'&&parts.length===5&&req.method==='GET'){
  const project=store.get(parts[1]);
  const revision=[...Object.values(project.revisions||{}),...(project.revisionHistory||[]).map((entry:any)=>entry.revision)].find((entry:any)=>entry?.jobId===parts[2]) as any;
  const scene=revision?.artifact?.scenes?.find((item:any)=>item.id===parts[3]);
  const index=Number(parts[4]);
  if(!scene||!Number.isInteger(index)||index<0||index>=(scene.keyframes?.length||0))throw new Error('关键帧不存在');
  const relative=typeof scene.keyframes[index]==='string'?scene.keyframes[index]:scene.keyframes[index]?.path;
  const file=await safeFile(revision.cwd,relative);
  const ext=path.extname(file).toLowerCase(),mime={'.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp','.svg':'image/svg+xml'}[ext];
  if(!mime)throw new Error('该关键帧不是图片');
  await sendFile(res,file,{'Content-Type':mime,'Cache-Control':'private, max-age=3600'});return;
 }
 if(parts[0]==='style-frame'&&parts.length===4&&req.method==='GET'){const project=store.get(parts[1]);const revision=[...Object.values(project.revisions),...(project.revisionHistory||[]).map((entry:any)=>entry.revision)].find((entry:any)=>entry.jobId===parts[2]) as any;const index=Number(parts[3]);if(!revision||!Number.isInteger(index)||index<0||index>=(revision.styleFrames?.length||0))throw new Error('风格帧不存在');const file=path.join(projectDirFor(project),'previews',`${revision.jobId}-style-${index+1}.jpg`);await sendFile(res,file,{'Content-Type':'image/jpeg','Cache-Control':'private, max-age=3600'});return}
 if(parts[0]==='plan-style-frame'&&parts.length===4&&req.method==='GET'){const project=store.get(parts[1]);const revisions=[...Object.values(project.revisions||{}),...(project.revisionHistory||[]).map((entry:any)=>entry.revision)];const revision=revisions.find((entry:any)=>entry?.jobId===parts[2]&&entry?.styleFrames) as any;const index=Number(parts[3]);const frame=revision?.styleFrames?.[index];if(!frame)throw new Error('风格帧不存在');const ext=String(frame.ext||'svg').replace(/[^a-z0-9]/gi,'');const file=path.join(projectDirFor(project),'previews',`${revision.jobId}-plan-style-${index+1}.${ext}`);const mime={png:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg',webp:'image/webp',gif:'image/gif',svg:'image/svg+xml',avif:'image/avif',bmp:'image/bmp'}[ext.toLowerCase()]||'application/octet-stream';await sendFile(res,file,{'Content-Type':mime,'Cache-Control':'private, max-age=3600'});return}
 if(parts[0]==='style-option-preview'&&parts.length===3&&req.method==='GET'){
  const project=store.get(parts[1]);
  const option=findStyleOption(project,parts[2]);if(!option)throw new Error('未知的风格选项');
  const revision=project.revisions?.plan;if(!revision?.plan||!revision?.cwd)throw new Error('还没有可预览的创作方案');
  const cacheDir=path.join(projectDirFor(project),'previews','style-option-previews');
  const safeId=String(option.id).replace(/[^a-zA-Z0-9._-]/g,'_');
  const cacheFile=path.join(cacheDir,`${String(revision.hash||revision.jobId).slice(0,12)}-${safeId}.svg`);
  let svg='';
  try{svg=await readFile(cacheFile,'utf8')}catch{}
  if(!svg){
   const reference=option.referenceImage?await (async()=>{
    const fromProject=(project.styleReferences||[]).find((item:any)=>item.relativePath===option.referenceImage?.relativePath);
    if(fromProject)return fromProject;
    const relative=option.referenceImage?.relativePath;
    return relative?{...option.referenceImage,path:path.join(uploadsRoot,relative)}:option.referenceImage;
   })():null;
   svg=await renderStylePreviewFrame({cwd:revision.cwd,plan:revision.plan,project,assetManifest:project.assetManifest,style:option,referenceImage:reference});
   await mkdir(cacheDir,{recursive:true});await writeFile(cacheFile,svg);
  }
  res.writeHead(200,{'Content-Type':'image/svg+xml; charset=utf-8','Cache-Control':'private, max-age=600'});res.end(svg);return;
 }
 if(parts[0]==='review-media'&&parts.length>=4&&req.method==='GET'){
  const project=store.get(parts[1]);
  const relative=parts.slice(2).join('/');
  if(!relative.startsWith('review/'))throw new Error('无效的审片文件路径');
  const file=await safeFile(projectDirFor(project),relative);
  const ext=path.extname(file).toLowerCase(),mime={'.mp4':'video/mp4','.webm':'video/webm','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp'}[ext];
  if(!mime)throw new Error('该审片文件不支持预览');
  if(ext==='.mp4'||ext==='.webm'){await media(req,res,file);return}
  await sendFile(res,file,{'Content-Type':mime,'Cache-Control':'private, max-age=600'});return;
 }
 if(parts[0]==='media'&&parts.length===3){const project=store.get(parts[1]);let file;if(parts[2]==='final'&&project.outputJob)file=path.join(projectDirFor(project),'output/final.mp4');else{const revision=project.revisions[parts[2]]||[...Object.values(project.revisions),...(project.revisionHistory||[]).map((entry:any)=>entry.revision)].find((entry:any)=>entry.jobId===parts[2]) as any;if(revision)file=path.join(projectDirFor(project),'previews',revision.jobId+'.mp4')}if(!file)throw new Error('预览尚未生成');await media(req,res,file);return}
 if(parts[0]==='player'&&parts.length>=4){const project=store.get(parts[1]);const revision=[...Object.values(project.revisions),...(project.revisionHistory||[]).map((entry:any)=>entry.revision)].find((entry:any)=>entry.jobId===parts[2]) as any;if(!revision)throw new Error('预览版本不存在');const relative=parts.slice(3).join('/');const directory=relative.startsWith('public/')?path.resolve(revision.cwd,revision.artifact.source?.root||'.'):path.join(revision.cwd,'player');const file=path.resolve(directory,relative);if(!file.startsWith(directory+path.sep))throw new Error('无效路径');const ext=path.extname(file);await sendFile(res,file,{'Content-Type':ext==='.html'?'text/html; charset=utf-8':ext==='.js'?'application/javascript':ext==='.png'?'image/png':ext==='.svg'?'image/svg+xml':ext==='.jpg'?'image/jpeg':'application/octet-stream'});return}
 if(parts[0]==='assets'&&req.method==='GET'){const dir=path.join(base,'apps/web/dist');const file=path.resolve(dir,parts.join('/'));if(!file.startsWith(dir+path.sep))throw new Error('无效路径');await sendFile(res,file,{'Content-Type':file.endsWith('.css')?'text/css':'application/javascript'});return}
 res.writeHead(404);res.end('Not found');
 }catch(e){
  if(res.headersSent||res.writableEnded||res.destroyed){console.error('响应已开始后请求出错：',e);if(!res.writableEnded&&!res.destroyed)res.end();return}
  json(res,400,{error:e.message});
 }});
server.listen(port,'127.0.0.1',()=>console.log(`AI Video Studio: ${origin}`));startWorker(workflow);
