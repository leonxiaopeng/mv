import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtemp,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {hasActiveStudioJobs} from '../scripts/dev-reload.mjs';

test('开发热重启在执行和排队期间延期，不会重置正在运行的任务',async t=>{
  const dir=await mkdtemp(path.join(os.tmpdir(),'studio-reload-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=path.join(dir,'studio.db');
  const db=new DatabaseSync(file);
  try {
    db.exec('CREATE TABLE jobs(id TEXT,status TEXT); INSERT INTO jobs VALUES (\'j\',\'running\')');
    assert.equal(hasActiveStudioJobs(file),true);
    assert.equal(db.prepare('SELECT status FROM jobs').get().status,'running');
    db.exec("UPDATE jobs SET status='queued'");
    assert.equal(hasActiveStudioJobs(file),true);
    db.exec("UPDATE jobs SET status='waiting'");
    assert.equal(hasActiveStudioJobs(file),false);
    db.exec("UPDATE jobs SET status='completed'");
    assert.equal(hasActiveStudioJobs(file),false);
    db.exec('DROP TABLE jobs');
    assert.equal(hasActiveStudioJobs(file),true);
  } finally {db.close()}
});
