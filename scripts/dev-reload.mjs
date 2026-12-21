import {existsSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';

// Consult the real queue without constructing Store (its constructor requeues
// running jobs). A paused interaction is safe to reload; queued or running
// work is not. If the DB cannot be read, defer rather than interrupt work.
export function hasActiveStudioJobs(file) {
  if (!existsSync(file)) return false;
  let db;
  try {
    db = new DatabaseSync(file, {readOnly:true});
    return Boolean(db.prepare("SELECT 1 FROM jobs WHERE status IN ('running','queued') LIMIT 1").get());
  } catch {
    return true;
  } finally {
    db?.close();
  }
}
