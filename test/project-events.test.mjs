import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {mkdtemp,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {Store} from '../apps/server/src/database/store.ts';
import {projectRoutes} from '../apps/server/src/routes/projects.ts';

const json=(res,status,data)=>{if(res.headersSent||res.writableEnded||res.destroyed)return;res.writeHead(status,{'Content-Type':'application/json'});res.end(JSON.stringify(data))};

async function setup(t){
 const root=await mkdtemp(path.join(os.tmpdir(),'project-events-'));
 t.after(()=>rm(root,{recursive:true,force:true}));
 const store=new Store(root);
 t.after(()=>store.db.close());
 store.save({id:'p1',title:'测试项目',status:'CREATED',checkpoints:{},revisions:{},config:{}});
 const errors=[];
 const server=http.createServer((req,res)=>{
  const url=new URL(req.url,'http://127.0.0.1');
  const parts=url.pathname.split('/').filter(Boolean);
  projectRoutes({req,res,parts,store,workflow:{},json,body:async()=>Buffer.from(''),base:root,skills:{},editors:{}}).then(handled=>{
   if(!handled){res.writeHead(404);res.end('Not found')}
  }).catch(e=>{
   if(res.headersSent||res.writableEnded||res.destroyed){errors.push(e);if(!res.writableEnded&&!res.destroyed)res.end();return}
   json(res,400,{error:e.message});
  });
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 t.after(()=>new Promise(resolve=>server.close(resolve)));
 const port=server.address().port;
 return {store,errors,url:(pathname)=>`http://127.0.0.1:${port}${pathname}`};
}

test('SSE 连接不存在的项目返回 JSON 错误而不是在响应开始后抛错',async t=>{
 const {errors,url}=await setup(t);
 const response=await fetch(url('/api/projects/missing/events'));
 assert.equal(response.status,400);
 assert.deepEqual(await response.json(),{error:'项目不存在'});
 assert.deepEqual(errors,[]);
});

test('SSE 连接期间项目被删除时关闭连接且不抛未捕获异常',async t=>{
 const {store,errors,url}=await setup(t);
 const events=[];
 const ended=new Promise((resolve,reject)=>{
  const req=http.get(url('/api/projects/p1/events'),res=>{
   assert.equal(res.statusCode,200);
   assert.match(res.headers['content-type'],/text\/event-stream/);
   res.setEncoding('utf8');
   res.on('data',chunk=>{
    events.push(chunk);
    if(events.length===1)store.delete('p1');
   });
   res.on('end',resolve);
   res.on('close',resolve);
  });
  req.on('error',reject);
 });
 await ended;
 assert.ok(events[0].startsWith('data: '),'首帧应推送项目状态');
 await new Promise(resolve=>setTimeout(resolve,1200));
 assert.deepEqual(errors,[]);
});
