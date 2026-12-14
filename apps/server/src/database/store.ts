import {DatabaseSync} from 'node:sqlite';
import {mkdirSync} from 'node:fs';
import path from 'node:path';
export class Store {
 db:DatabaseSync;
 constructor(root){mkdirSync(root,{recursive:true});this.db=new DatabaseSync(path.join(root,'studio.db'));this.db.exec(`PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS projects(id TEXT PRIMARY KEY, body TEXT NOT NULL); CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY, project TEXT NOT NULL, stage TEXT NOT NULL, status TEXT NOT NULL, body TEXT NOT NULL);`);this.db.exec("UPDATE jobs SET status='queued' WHERE status='running'");}
 transaction(fn){this.db.exec('BEGIN IMMEDIATE');try{const r=fn();this.db.exec('COMMIT');return r}catch(e){this.db.exec('ROLLBACK');throw e}}
 save(p){this.db.prepare('INSERT OR REPLACE INTO projects VALUES(?,?)').run(p.id,JSON.stringify(p));return p}
 get(id){const r=this.db.prepare('SELECT body FROM projects WHERE id=?').get(id);if(!r)throw new Error('项目不存在');return JSON.parse(String(r.body))}
 list(){return this.db.prepare('SELECT body FROM projects ORDER BY rowid DESC').all().map(r=>JSON.parse(String(r.body)))}
 job(j){this.db.prepare('INSERT OR REPLACE INTO jobs VALUES(?,?,?,?,?)').run(j.id,j.project,j.stage,j.status,JSON.stringify(j));return j}
 jobs(id){return this.db.prepare('SELECT body,status FROM jobs WHERE project=? ORDER BY rowid').all(id).map(r=>({...JSON.parse(String(r.body)),status:r.status}))}
 next(){const r=this.db.prepare("SELECT body FROM jobs WHERE status='queued' ORDER BY rowid LIMIT 1").get();return r&&JSON.parse(String(r.body))}
}
