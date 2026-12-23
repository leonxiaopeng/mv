import {fileHash} from '../artifacts/collector.ts';

// User material in a user-chosen workspace is linked, not copied, so an Agent
// with write access could change the originals. Creation records the content
// digest; after a job we report any drift instead of silently accepting it.
// Broken bytes make the approval hashes change, and that is surfaced here.

export async function assetDrift(project:any, onLog:(text:string)=>void = () => {}) {
 const changed:string[] = [];
 for (const asset of project?.assets || []) {
  if (!asset?.sha256 || !asset?.path) continue;
  const digest = await fileHash(asset.path).catch(() => null);
  if (digest !== asset.sha256) changed.push(asset.relativePath || asset.name || asset.path);
 }
 for (const reference of project?.styleReferences || []) {
  if (!reference?.sha256 || !reference?.path) continue;
  const digest = await fileHash(reference.path).catch(() => null);
  if (digest !== reference.sha256) changed.push(reference.relativePath || reference.name || reference.path);
 }
 if (changed.length) onLog(`\n[素材核对] 以下用户素材内容已变化，相关审批将失效：${changed.join('、')}\n`);
 return changed;
}
