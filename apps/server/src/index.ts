import {assetPath,relativeAssetPath} from '../../../packages/shared/src/assets.ts';
import http from 'node:http';
import {mkdir,readFile,writeFile,symlink,stat,access} from 'node:fs/promises';
import {createReadStream} from 'node:fs';
import {randomUUID,randomBytes} from 'node:crypto';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {Store} from './database/store.ts';
import {Workflow} from './workflow/machine.ts';
import {loadRegistry} from './config/registry.ts';
import {runtimeModules} from '../../../packages/remotion/src/runtime.ts';
import {startWorker} from './jobs/worker.ts';
import {projectRoutes} from './routes/projects.ts';
const base=path.resolve(fileURLToPath(new URL('../../..',import.meta.url))),root=path.join(base,'projects');await mkdir(root,{recursive:true});
const store=new Store(path.join(base,'data'));const {agents,skills,artifacts,renderer,defaults,capabilities}=await loadRegistry(process.env.ADAPTER_CONFIG||path.join(base,'config/adapters.json'));
const workflow=new Workflow({store,root,agents,skills,artifacts,renderer,defaults,prepareWorkspace:async cwd=>{await symlink(runtimeModules,path.join(cwd,'node_modules'));await writeFile(path.join(cwd,'package.json'),JSON.stringify({private:true,type:'module'}))}});
const port=Number(process.env.PORT||5173),origin=`http://127.0.0.1:${port}`,token=randomBytes(32).toString('hex');
const json=(res,status,data)=>{res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify(data))};
async function body(req,max=1024*1024){const chunks=[];let size=0;for await(const c of req){size+=c.length;if(size>max)throw new Error('上传超出大小限制');chunks.push(c)}return Buffer.concat(chunks)}
async function media(req,res,file){const s=await stat(file);const range=req.headers.range;const m=range?.match(/^bytes=(\d+)-(\d*)$/);let start=0,end=s.size-1,status=200;if(m){start=Number(m[1]);end=m[2]?Math.min(Number(m[2]),end):end;status=206;if(start>end||start>=s.size){res.writeHead(416);res.end();return}}res.writeHead(status,{'Content-Type':'video/mp4','Accept-Ranges':'bytes','Content-Length':end-start+1,...(status===206?{'Content-Range':`bytes ${start}-${end}/${s.size}`}:{})});createReadStream(file,{start,end}).pipe(res)}
const server=http.createServer(async(req,res)=>{try{
 if(!['127.0.0.1:'+port,'localhost:'+port].includes(req.headers.host))throw new Error('无效 Host');
 const url=new URL(req.url,origin),parts=url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
 if(req.method==='GET'&&url.pathname==='/'){res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Set-Cookie':`studio=${token}; HttpOnly; SameSite=Strict; Path=/`});res.end(await readFile(path.join(base,'apps/web/dist/index.html')));return}
 if(req.method!=='GET'){if(req.headers.origin&&![origin,`http://localhost:${port}`].includes(req.headers.origin))throw new Error('来源不允许');if(!req.headers.cookie?.split('; ').includes(`studio=${token}`))throw new Error('请先在浏览器打开工作台')}
 if(url.pathname==='/api/capabilities'){json(res,200,await capabilities());return}
 if(url.pathname==='/api/assets'&&req.method==='POST'){const relativePath=assetPath(decodeURIComponent(String(req.headers['x-relative-path']||req.headers['x-filename']||'asset'))),name=path.basename(relativePath);const dir=path.join(base,'data/uploads',randomUUID()),file=path.join(dir,relativePath);await mkdir(path.dirname(file),{recursive:true});await writeFile(file,await body(req,500*1024*1024));json(res,200,{name,relativePath,path:file});return}
 if(url.pathname==='/api/projects'){if(req.method==='GET'){json(res,200,store.list());return}const input=JSON.parse((await body(req)).toString());const seen=new Set();for(const a of input.assets||[]){const relativePath=relativeAssetPath(a);if(seen.has(relativePath))throw new Error('重复素材路径：'+relativePath);seen.add(relativePath);if(typeof a.name!=='string'||path.basename(a.name)!==a.name||typeof a.path!=='string'||!a.path.startsWith(path.join(base,'data/uploads')+path.sep))throw new Error('素材必须通过工作台上传');await access(a.path)}json(res,201,workflow.create(input));return}
 if(await projectRoutes({req,res,url,parts,store,workflow,json,body}))return;
 if(parts[0]==='media'&&parts.length===3){const p=store.get(parts[1]);let file;if(parts[2]==='final'&&p.outputJob)file=path.join(root,p.id,'output/final.mp4');else{const r=p.revisions[parts[2]];if(r)file=path.join(root,p.id,'previews',r.jobId+'.mp4')}if(!file)throw new Error('预览尚未生成');await media(req,res,file);return}
 if(parts[0]==='player'&&parts.length>=4){const p=store.get(parts[1]);const revision=Object.values(p.revisions).find((r:any)=>r.jobId===parts[2]) as any;if(!revision)throw new Error('预览版本不存在');const rel=parts.slice(3).join('/');const directory=rel.startsWith('public/')?path.resolve(revision.cwd,revision.artifact.source?.root||'.'):path.join(revision.cwd,'player');const file=path.resolve(directory,rel);if(!file.startsWith(directory+path.sep))throw new Error('无效路径');const ext=path.extname(file);res.writeHead(200,{'Content-Type':ext==='.html'?'text/html; charset=utf-8':ext==='.js'?'application/javascript':ext==='.png'?'image/png':ext==='.svg'?'image/svg+xml':ext==='.jpg'?'image/jpeg':'application/octet-stream'});res.end(await readFile(file));return}
 if(parts[0]==='assets'&&req.method==='GET'){const dir=path.join(base,'apps/web/dist');const file=path.resolve(dir,parts.join('/'));if(!file.startsWith(dir+path.sep))throw new Error('无效路径');res.writeHead(200,{'Content-Type':file.endsWith('.css')?'text/css':'application/javascript'});res.end(await readFile(file));return}
 res.writeHead(404);res.end('Not found');
 }catch(e){json(res,400,{error:e.message})}});
server.listen(port,'127.0.0.1',()=>console.log(`AI Video Studio: ${origin}`));startWorker(workflow);
