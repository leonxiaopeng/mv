import {isMediaKind,assetKind} from '../../../../../packages/shared/src/assets.ts';
import type {AssetKind} from '../../../../../packages/shared/src/types.ts';

// Content-addressed filenames make a wrong file name impossible (the old
// scripts hit "the exported edition still pointed at last episode's logo").
export function sanitizeName(value:string){return String(value||'asset').normalize('NFKC').replace(/[^\p{L}\p{N}._-]+/gu,'-').replace(/^-+|-+$/g,'').slice(0,80)||'asset'}
export function extensionFor(mime:string,fallback:string){
  const table:Record<string,string>={'image/png':'.png','image/jpeg':'.jpg','image/webp':'.webp','image/gif':'.gif','image/svg+xml':'.svg','video/mp4':'.mp4','video/webm':'.webm','audio/mpeg':'.mp3','audio/wav':'.wav','audio/x-wav':'.wav','text/plain':'.txt','text/markdown':'.md','application/json':'.json','text/html':'.html'};
  return table[mime.split(';')[0].trim()]||fallback;
}
export function kindFromMime(mime:string,url:string):AssetKind{
  if(mime.startsWith('image/'))return 'image';
  if(mime.startsWith('video/'))return 'video';
  if(mime.startsWith('audio/'))return 'audio';
  const extension=url.split('?')[0].split('#')[0].split('.').pop()||'';
  const kind=assetKind('x.'+extension);
  return (['image','video','audio','subtitle','code','document'].includes(kind)?kind:'document') as AssetKind;
}
export const isAllowedDownloadUrl=(value:string)=>{
  try{
    const url=new URL(value);
    if(!['http:','https:'].includes(url.protocol))return false;
    if(url.username||url.password)return false;
    return true;
  }catch{return false}
};
// Block obvious local/private targets for the server-side fetch. This is not a
// full SSRF defense (DNS rebinding is out of scope for a local single-user
// tool) but it does stop the obvious cases.
export function isPrivateHost(hostname:string){
  const host=hostname.toLowerCase();
  if(host==='localhost'||host.endsWith('.localhost')||host.endsWith('.local'))return true;
  if(/^\d+\.\d+\.\d+\.\d+$/.test(host)){
    const parts=host.split('.').map(Number);
    return parts[0]===10||parts[0]===127||parts[0]===0||(parts[0]===169&&parts[1]===254)||(parts[0]===192&&parts[1]===168)||(parts[0]===172&&parts[1]>=16&&parts[1]<=31);
  }
  if(host==='[::1]'||host==='::1')return true;
  return false;
}
export const licenseNeedsReview=(status:string)=>status!=='clear'&&status!=='accepted'&&status!=='user_owned';
export function licenseLabel(status:string){return ({unknown:'授权未知',clear:'授权明确',pending_review:'待审核',accepted:'用户已确认',user_owned:'自有素材'}[status]||status) as string}
export {isMediaKind,assetKind};
