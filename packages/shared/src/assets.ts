export function assetPath(value:string):string {
  if(typeof value!=='string'||!value||value.includes('\\')||value.includes('\0')||value.startsWith('/')||/^[A-Za-z]:/.test(value))throw new Error('无效素材相对路径');
  const segments=value.split('/');
  if(segments.some(s=>!s||s==='.'||s==='..'))throw new Error('素材路径不能越界');
  return value;
}
export const relativeAssetPath=(asset:any):string=>assetPath(asset.relativePath||asset.name);
export function includeAsset(value:string):boolean {
  return !assetPath(value).split('/').some(part=>part.startsWith('.')||['node_modules','__MACOSX'].includes(part));
}
export function assetKind(value:string):string {
  if(/\.(wav|mp3|m4a|aac|flac|ogg|aiff?)$/i.test(value))return 'audio';
  if(/\.(mp4|mov|mkv|webm|m4v|avi)$/i.test(value))return 'video';
  if(/\.(png|jpe?g|webp|gif|svg|heic)$/i.test(value))return 'image';
  if(/\.(srt|vtt|ass)$/i.test(value))return 'subtitle';
  if(/\.(txt|md|json|csv|ya?ml|tsx?|jsx?|go|py|rs|html|css|sh|sql|xml)$/i.test(value))return 'text';
  return 'other';
}
