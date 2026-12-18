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
