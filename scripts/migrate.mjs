import {DatabaseSync} from 'node:sqlite';
import {existsSync,mkdirSync} from 'node:fs';
import path from 'node:path';
// Retain the legacy database and files as a rollback copy. Never overwrite a new DB.
mkdirSync('data',{recursive:true});
if(existsSync('.studio/studio.sqlite')&&!existsSync('data/studio.db')){const db=new DatabaseSync('.studio/studio.sqlite');db.prepare('VACUUM INTO ?').run(path.resolve('data/studio.db'));db.close();console.log('已备份旧数据库到 data/studio.db；旧数据保留在 .studio/')}
