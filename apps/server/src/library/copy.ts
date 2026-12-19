import path from 'node:path';

// Shared record-shaping helpers for the library manager and cache. Kept in
// their own module so both can import them without a cycle (manager ← cache).

/** Font family name derived from a file name, e.g. "MaShanZheng-Regular.ttf" → "MaShanZheng". */
export function fontFamilyOf(file:string){
 const base=path.basename(file,path.extname(file)).replace(/[-_ ]?(regular|bold|light|medium|semibold|black|italic|thin|variable|vf|static|wf|fl@\d+px)$/i,'').replace(/_static$/i,'');
 return base||path.basename(file,path.extname(file));
}

export function bestCopyOf(asset:any){
 const provenance=asset.provenance||{};
 const width=asset.quality?.width??asset.width??null,height=asset.quality?.height??asset.height??null;
 const best:any={id:asset.id,sha256:asset.sha256,kind:asset.kind,mime:asset.mime,title:asset.title,width,height,status:asset.status};
 // A raster preview rendered from the vector original *is* the vector copy.
 if(asset.metadata?.sourcedSvg)best.mime='image/svg+xml';
 if(asset.metadata?.sourcedSvg)best.sourcedSvg=asset.metadata.sourcedSvg;
 if(asset.kind==='font'){
  best.family=asset.metadata?.family||fontFamilyOf(asset.title);
  best.css=asset.css;best.weight=asset.metadata?.weight;best.style=asset.metadata?.style;
  best.cacheFile=asset.metadata?.cache?.file;best.cacheFormat=asset.metadata?.cache?.format;
 }
 const source:any={};
 for(const key of ['provider','sourceUrl','pageUrl','query','author','iconify','license','needId'])if(provenance[key]!==undefined&&provenance[key]!=='')source[key]=provenance[key];
 if(Object.keys(source).length)best.source=source;
 return best;
}

/** Recompute `quality.best` on a record (called after ingest, license/title/status edits). */
export function refreshBestCopy(asset:any){
 const best=bestCopyOf(asset);
 asset.quality={...(asset.quality||{}),best};
 return asset;
}
