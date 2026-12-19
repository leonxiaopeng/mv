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
  if(/\.(png|jpe?g|webp|gif|svg|heic|bmp|tiff?)$/i.test(value))return 'image';
  if(/\.(ttf|otf|woff2?|eot)$/i.test(value))return 'font';
  if(/\.(srt|vtt|ass|ssa)$/i.test(value))return 'subtitle';
  if(/\.(tsx?|jsx?|mjs|cjs|go|py|rs|java|kt|swift|c|cc|cpp|h|hpp|rb|php|sh|bash|zsh|sql|css|scss|less|html?|vue|svelte)$/i.test(value))return 'code';
  if(/\.(md|markdown|txt|json|jsonc|csv|tsv|ya?ml|toml|ini|xml|log|pdf|docx?|xlsx?|pptx?)$/i.test(value))return 'document';
  return 'other';
}
export const isMediaKind=(kind:string)=>kind==='audio'||kind==='video'||kind==='image';
export const isTextualKind=(kind:string)=>kind==='subtitle'||kind==='code'||kind==='document';

// Canonical Content-Type per file extension. Kept browser-safe (no node:path)
// because the web app also imports this module. Callers that restrict which
// types may be served keep their own extension allowlist.
const MIME_BY_EXT:Record<string,string>={
 '.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp','.gif':'image/gif','.svg':'image/svg+xml','.bmp':'image/bmp','.tiff':'image/tiff','.avif':'image/avif','.heic':'image/heic','.ico':'image/x-icon',
 '.mp4':'video/mp4','.webm':'video/webm','.mov':'video/quicktime','.mkv':'video/x-matroska','.m4v':'video/mp4','.avi':'video/x-msvideo',
 '.wav':'audio/wav','.mp3':'audio/mpeg','.m4a':'audio/mp4','.aac':'audio/aac','.flac':'audio/flac','.ogg':'audio/ogg','.aiff':'audio/aiff','.aif':'audio/aiff',
 '.ttf':'font/ttf','.otf':'font/otf','.woff':'font/woff','.woff2':'font/woff2',
 '.html':'text/html; charset=utf-8','.htm':'text/html; charset=utf-8','.js':'application/javascript; charset=utf-8','.mjs':'application/javascript; charset=utf-8','.css':'text/css; charset=utf-8',
 '.json':'application/json','.map':'application/json','.md':'text/markdown; charset=utf-8','.txt':'text/plain; charset=utf-8','.srt':'text/plain; charset=utf-8','.vtt':'text/vtt; charset=utf-8','.ass':'text/plain; charset=utf-8','.csv':'text/csv; charset=utf-8',
 '.ts':'text/typescript; charset=utf-8','.tsx':'text/typescript; charset=utf-8','.go':'text/x-go; charset=utf-8','.py':'text/x-python; charset=utf-8',
 '.pdf':'application/pdf','.doc':'application/msword','.docx':'application/vnd.openxmlformats-officedocument.wordprocessingml.document','.xlsx':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','.pptx':'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};
export function mimeForFile(file:string):string {
 const match=/\.([a-z0-9]+)$/i.exec(String(file||'').split(/[\\/]/).at(-1)||'');
 return (match&&MIME_BY_EXT['.'+match[1].toLowerCase()])||'application/octet-stream';
}
