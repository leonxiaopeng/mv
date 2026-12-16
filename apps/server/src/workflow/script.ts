// Decide whether the current script's spoken narration comes from an existing
// recording / subtitle. When it does, later edits (UI or Agent) may only change
// visual-expression fields; the real spoken text and its timing stay intact.
export function hasRecordedNarration(project:any, script:any){
 if(!script||typeof script!=='object')return false;
 const plan=project?.revisions?.plan?.plan;
 if(plan?.understanding?.narrationAsset)return true;
 if(script.format==='narration'||script.format==='subtitle')return true;
 const source=String(script.source||'').trim();
 const assets=project?.assetManifest?.assets||[];
 if(source){
  if(/\.(mp3|wav|m4a|aac|flac|ogg|opus|srt|vtt|ass|ssa)$/i.test(source))return true;
  const normalized=source.replace(/^public\/assets\//,'').replace(/^\.?\//,'');
  const match=assets.find((asset:any)=>{
   const relative=String(asset?.relativePath||'');
   return asset?.id===source||relative===source||relative===normalized||relative.endsWith('/'+normalized)||normalized.endsWith('/'+relative);
  });
  if(match)return ['audio','subtitle'].includes(match.type);
 }
 // No explicit source classification: a real audio/subtitle asset in the
 // manifest still means the script's spoken content may come from a recording.
 // A typed script (`format:'script'`) is left editable when no audio is named.
 if(script.format==='script')return false;
 return assets.some((asset:any)=>asset?.type==='subtitle'||(asset?.type==='audio'&&!/bgm|music|配乐|背景音/i.test(String(asset.relativePath||''))));
}
