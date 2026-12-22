import {DatabaseSync,type StatementSync} from 'node:sqlite';
import {mkdirSync} from 'node:fs';
import path from 'node:path';
// Public states were consolidated when Skill-specific steps became checkpoints.
// Old rows keep their approvals and revisions; only the public status and the
// checkpoint view are derived from what the project actually approved.
const legacyMapping:Record<string,{status:string;checkpoints?:string[]}> = {
 STORYBOARDING:{status:'PRODUCTION'},
 STORYBOARD_REVIEW:{status:'PRODUCTION',checkpoints:['plan','storyboard']},
 PRODUCING:{status:'PRODUCTION'},
 RENDERING_PREVIEW:{status:'PRODUCTION'},
 FINAL_REVIEW:{status:'DELIVERY_REVIEW',checkpoints:['plan','storyboard','delivery']},
 EXPORTING:{status:'DELIVERY_REVIEW',checkpoints:['plan','storyboard','delivery']},
};
function migrateProject(project:any){
 const mapping=legacyMapping[project.status];
 if(!mapping)return project;
 const approved=(stage:string)=>project.approvals?.some((entry:any)=>entry.stage===stage&&entry.hash===project.revisions?.[stage]?.hash);
 const migratedFrom=project.status;
 project.status=mapping.status;
 project.checkpoints||={};
 for(const stage of mapping.checkpoints||[]){
  if(project.checkpoints[stage])continue;
  const checklist:Record<string,string>={plan:'创作方案审核',storyboard:'分镜与首镜确认',delivery:'成片交付审核'};
  const revision=stage==='delivery'?project.revisions.production:project.revisions[stage];
  project.checkpoints[stage]={
   id:stage,title:checklist[stage],stage,description:'由旧版状态迁移，绑定当时的审批记录',
   status:approved(stage==='delivery'?'production':stage)?'approved':'pending',
   approvedHash:approved(stage==='delivery'?'production':stage)?revision?.hash:undefined,
   migratedAt:new Date().toISOString(),
  };
 }
 project.history||=[];project.history.push({status:project.status,at:new Date().toISOString(),migratedFrom});
 return project;
}
export class Store {
 db:DatabaseSync;
 private stmt=new Map<string,StatementSync>();
 constructor(root){mkdirSync(root,{recursive:true});this.db=new DatabaseSync(path.join(root,'studio.db'));this.db.exec(`PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS projects(id TEXT PRIMARY KEY, body TEXT NOT NULL); CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY, project TEXT NOT NULL, stage TEXT NOT NULL, status TEXT NOT NULL, body TEXT NOT NULL); CREATE TABLE IF NOT EXISTS interactions(id TEXT PRIMARY KEY, project TEXT NOT NULL, task TEXT NOT NULL, status TEXT NOT NULL, body TEXT NOT NULL); CREATE TABLE IF NOT EXISTS messages(id TEXT PRIMARY KEY, project TEXT NOT NULL, task TEXT, role TEXT NOT NULL, body TEXT NOT NULL); CREATE TABLE IF NOT EXISTS library_assets(id TEXT PRIMARY KEY, sha256 TEXT UNIQUE NOT NULL, kind TEXT NOT NULL, status TEXT NOT NULL, body TEXT NOT NULL);`);this.migrate();this.recoverJobs();}
 /** Cached prepared statement; sqlite keeps the compiled plan alive between calls. */
 sql(query:string):StatementSync{
  let statement=this.stmt.get(query);
  if(!statement){statement=this.db.prepare(query);this.stmt.set(query,statement)}
  return statement;
 }
 migrate(){
  const rows=this.sql('SELECT id,body FROM projects').all();
  for(const row of rows){
   const project=JSON.parse(String(row.body));
   const before=project.status;
   migrateProject(project);
   if(project.status!==before||project.history?.at(-1)?.migratedFrom)this.sql('INSERT OR REPLACE INTO projects VALUES(?,?)').run(row.id,JSON.stringify(project));
  }
 }
 recoverJobs(){
  for(const row of this.sql("SELECT body FROM jobs WHERE status='running' OR status='queued'").all()){
   const job=JSON.parse(String(row.body));let project:any=null;try{project=this.get(job.project)}catch{}
   const hasNewer=project&&this.jobs(job.project).some((other:any)=>other.id!==job.id&&other.createdAt>job.createdAt&&['queued','running','waiting'].includes(other.status));
   const invalid=!project||hasNewer||job.cancelRequested||(['CREATED','COMPLETED'].includes(project.status)||project.status==='WAITING_INPUT'&&job.stage!=='conversation')||(job.expectedPlanHash&&project.revisions?.plan?.hash!==job.expectedPlanHash)||(job.expectedWorkHash&&project.revisions?.production?.hash!==job.expectedWorkHash);
   if(invalid){job.status='cancelled';job.error=job.error||'任务已取消或授权版本失效';job.finishedAt=new Date().toISOString();if(project&&!hasNewer&&job.cancelRequested){project.status=['preview-refresh','workbench-preview','audio-review'].includes(job.stage)?job.previousStatus||project.status:'FAILED';project.failedStage=job.stage;project.error=job.error;this.save(project)}}
   else job.status='queued';
   this.job(job);
  }
 }
 transaction(fn){this.db.exec('BEGIN IMMEDIATE');try{const r=fn();this.db.exec('COMMIT');return r}catch(e){this.db.exec('ROLLBACK');throw e}}
 save(p){this.sql('INSERT OR REPLACE INTO projects VALUES(?,?)').run(p.id,JSON.stringify(p));return p}
 get(id){const r=this.sql('SELECT body FROM projects WHERE id=?').get(id);if(!r)throw new Error('项目不存在');return JSON.parse(String(r.body))}
 list(){return this.sql('SELECT body FROM projects ORDER BY rowid DESC').all().map(r=>JSON.parse(String(r.body)))}
 job(j){const {_task,...body}=j;this.sql('INSERT OR REPLACE INTO jobs VALUES(?,?,?,?,?)').run(j.id,j.project,j.stage,j.status,JSON.stringify(body));return j}
 jobs(id){return this.sql('SELECT body,status FROM jobs WHERE project=? ORDER BY rowid').all(id).map(r=>({...JSON.parse(String(r.body)),status:r.status}))}
 next(){const r=this.sql("SELECT body FROM jobs WHERE status='queued' ORDER BY rowid LIMIT 1").get();return r&&JSON.parse(String(r.body))}
 interaction(value){this.sql('INSERT OR REPLACE INTO interactions VALUES(?,?,?,?,?)').run(value.interactionId,value.projectId,value.taskId,value.status,JSON.stringify(value));return value}
 interactions(project){return this.sql('SELECT body FROM interactions WHERE project=? ORDER BY rowid').all(project).map(r=>JSON.parse(String(r.body)))}
 getInteraction(id){const row=this.sql('SELECT body FROM interactions WHERE id=?').get(id);return row&&JSON.parse(String(row.body))}
 message(value){this.sql('INSERT INTO messages VALUES(?,?,?,?,?)').run(value.id,value.projectId,value.taskId||null,value.role,JSON.stringify(value));return value}
 updateMessage(value){this.sql('UPDATE messages SET body=? WHERE id=?').run(JSON.stringify(value),value.id);return value}
 messages(project){return this.sql('SELECT body FROM messages WHERE project=? ORDER BY rowid').all(project).map(r=>JSON.parse(String(r.body)))}
 libraryAsset(value){this.sql('INSERT OR REPLACE INTO library_assets VALUES(?,?,?,?,?)').run(value.id,value.sha256,value.kind,value.status,JSON.stringify(value));return value}
 libraryAssets(){return this.sql('SELECT body FROM library_assets ORDER BY rowid DESC').all().map(r=>JSON.parse(String(r.body)))}
 getLibraryAsset(id){const row=this.sql('SELECT body FROM library_assets WHERE id=?').get(id);return row&&JSON.parse(String(row.body))}
 findLibraryBySha(sha){const row=this.sql('SELECT body FROM library_assets WHERE sha256=?').get(sha);return row&&JSON.parse(String(row.body))}
 deleteLibraryAsset(id){this.sql('DELETE FROM library_assets WHERE id=?').run(id)}
 delete(id){
  return this.transaction(()=>{
   const project=this.sql('SELECT id FROM projects WHERE id=?').get(id);
   if(!project)throw new Error('项目不存在');
   const active=this.sql("SELECT id FROM jobs WHERE project=? AND status IN ('queued','running','waiting') LIMIT 1").get(id);
   if(active)throw new Error('项目仍有活动任务，请先取消并等待任务结束');
   this.sql('DELETE FROM jobs WHERE project=?').run(id);
   this.sql('DELETE FROM interactions WHERE project=?').run(id);
   this.sql('DELETE FROM messages WHERE project=?').run(id);
   this.sql('DELETE FROM projects WHERE id=?').run(id);
   return {id};
  });
 }
}
