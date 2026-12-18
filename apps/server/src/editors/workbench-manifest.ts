// Builds the data-only half of a finished Remotion project's workbench manifest
// (src/workbench.ts) so the platform can diff the user's workbench edits
// against what the manifest would import.
//
// Importing a .tsx manifest in plain Node is not possible: it pulls in React
// and Remotion components. esbuild bundles the manifest into a Node module with
// react/remotion left external, and the bundle is imported from a temp dir that
// links to the Skill's shared runtime, so top-level data (shots, themes, sfx)
// evaluates while components are only referenced, never rendered.
import {mkdtemp,mkdir,rm,writeFile,symlink} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {createRequire} from 'node:module';
import path from 'node:path';
import os from 'node:os';
import {pathToFileURL} from 'node:url';

const EXTERNAL=['react','react-dom','react/jsx-runtime','react/jsx-dev-runtime','remotion','@remotion/motion-blur','@remotion/three','three','@react-three/fiber','zod'];

const workbenchCandidates=(projectDir:string)=>{
  const roots:string[]=[];
  if(process.env.SHOTCRAFT_PATH)roots.push(path.join(process.env.SHOTCRAFT_PATH,'workbench'));
  roots.push(path.join(os.homedir(),'.agents/skills/video-shotcraft/workbench'),path.join(os.homedir(),'.codex/skills/video-shotcraft/workbench'));
  let dir=path.resolve(projectDir);
  for(let i=0;i<8;i++){
    roots.push(path.join(dir,'workbench'));
    if(dir===path.dirname(dir))break;
    dir=path.dirname(dir);
  }
  return roots;
};
const findWorkbenchRoot=(projectDir:string)=>workbenchCandidates(projectDir).find(dir=>existsSync(path.join(dir,'scripts/gen-index.mjs'))||existsSync(path.join(dir,'package.json')))||null;

const runtimeCandidates=(projectDir:string)=>{
  const roots:string[]=[];
  if(process.env.REMOTION_RUNTIME_PATH)roots.push(process.env.REMOTION_RUNTIME_PATH);
  if(process.env.SHOTCRAFT_PATH)roots.push(path.join(process.env.SHOTCRAFT_PATH,'workbench/node_modules'),path.join(process.env.SHOTCRAFT_PATH,'runtime/node_modules'));
  roots.push(
    path.join(os.homedir(),'.agents/skills/video-shotcraft/workbench/node_modules'),
    path.join(os.homedir(),'.agents/skills/video-talkcraft/runtime/node_modules'),
    path.join(os.homedir(),'.codex/skills/video-talkcraft/runtime/node_modules'),
    path.join(process.cwd(),'node_modules'),
  );
  let dir=path.resolve(projectDir);
  for(let i=0;i<8;i++){roots.push(path.join(dir,'node_modules'));if(dir===path.dirname(dir))break;dir=path.dirname(dir)}
  return roots;
};
const findRuntime=(projectDir:string)=>runtimeCandidates(projectDir).find(dir=>existsSync(path.join(dir,'react/package.json'))&&existsSync(path.join(dir,'remotion/package.json')))||null;

// esbuild may be installed next to the workbench (after its own install), in
// the shared runtime or in the controller's own node_modules.
const loadEsbuild=(workbenchRoot:string)=>{
  for(const base of [path.join(process.cwd(),'package.json'),path.join(workbenchRoot,'package.json'),import.meta.url]){
    try{return createRequire(base)('esbuild')}catch{}
  }
  throw new Error('未找到 esbuild，无法读取成片清单');
};

const ENTRY=(manifestFile:string)=>`
import {WORKBENCH} from ${JSON.stringify(manifestFile)};
const seen=new WeakSet();
const strip=(key,value)=>{
  if(typeof value==='function')return {__component:value.displayName||value.name||'component'};
  if(value&&typeof value==='object'){if(seen.has(value))return undefined;seen.add(value)}
  return value;
};
export const manifest=WORKBENCH?JSON.parse(JSON.stringify(WORKBENCH,strip)):null;
`;

export async function readManifestData(projectDir:string){
  const manifestFile=['src/workbench.ts','src/workbench.tsx','remotion/src/workbench.ts','remotion/src/workbench.tsx'].map(rel=>path.join(projectDir,rel)).find(file=>existsSync(file));
  if(!manifestFile)return null;
  const workbenchRoot=findWorkbenchRoot(path.dirname(manifestFile));
  if(!workbenchRoot)throw new Error('未找到 Skill 工作台（含 scripts/gen-index.mjs），无法读取成片清单');
  const runtime=findRuntime(path.dirname(manifestFile));
  if(!runtime)throw new Error('未找到 react/remotion 运行时，无法读取成片清单');
  const esbuild=loadEsbuild(workbenchRoot);
  const result=await esbuild.build({
    stdin:{contents:ENTRY(manifestFile),resolveDir:path.dirname(manifestFile),loader:'ts'},
    bundle:true,platform:'node',format:'esm',write:false,jsx:'automatic',
    loader:{'.tsx':'tsx','.ts':'ts','.css':'empty','.png':'empty','.jpg':'empty','.jpeg':'empty','.webp':'empty','.svg':'empty','.mp3':'empty','.mp4':'empty','.json':'json'},
    nodePaths:[runtime],
    external:EXTERNAL,
    logLevel:'silent',
  });
  const tmp=await mkdtemp(path.join(os.tmpdir(),'studio-manifest-'));
  try{
    await mkdir(path.join(tmp,'node_modules'),{recursive:true});
    for(const name of ['react','react-dom','remotion']){
      try{await symlink(path.join(runtime,name),path.join(tmp,'node_modules',name),'dir')}catch{}
    }
    const file=path.join(tmp,'manifest.mjs');
    await writeFile(file,result.outputFiles[0].text);
    const mod=await import(pathToFileURL(file).href);
    return mod.manifest||null;
  }finally{await rm(tmp,{recursive:true,force:true}).catch(()=>{})}
}

const unitList=(manifest:any)=>{
  if(!manifest)return [];
  const kinds=['shot','transition','caption','overlay'];
  const out:any[]=[];
  for(const kind of kinds){
    for(const unit of (kind==='shot'?manifest.shots||[]:manifest[`${kind}s`]||[]))out.push({kind,id:unit.id,label:unit.label,from:unit.from,duration:unit.duration,cardId:unit.cardId||unit.id,cardName:unit.cardName,component:unit.component?.__component,props:unit.props||{}});
  }
  return out;
};

// Keep the human, reviewable part of a change: which clip moved, stretched or
// got a new prop value, and which clips were added or removed. Clips are
// matched by label/id first (the workbench copies unit.id into clip.label).
export function diffWorkbenchProject(manifest:any,project:any){
  const changes:Record<string,any[]>={};
  const push=(key:string,value:any)=>{changes[key]=changes[key]||[];changes[key].push(value)};
  if(!project)return changes;
  if(manifest){
    for(const [key,aliases] of [['fps',['fps']],['width',['width']],['height',['height']],['background',['background']],['themeId',['defaultTheme','themeId']]] as [string,string[]][]){
      const expected=aliases.map(alias=>manifest[alias]).find(value=>value!==undefined);
      const actual=project[aliases[1]]??project[aliases[0]];
      if(expected!==undefined&&actual!==undefined&&expected!==actual)push('settings',{key,from:expected,to:actual});
    }
    if(manifest.themes?.length&&JSON.stringify(project.themeColors||null)!==JSON.stringify(manifest.themeColors||null))push('settings',{key:'themeColors',from:manifest.themeColors||null,to:project.themeColors||null});
  }
  const clips:any[]=[];
  for(const track of project.tracks||[])for(const clip of track.clips||[])clips.push({...clip,track:track.name});
  const expected=unitList(manifest);
  const expectedAudio=[...(manifest?.sfx||[]).map((item:any)=>({...item,kind:'sfx',cardId:'sfx'})),...(manifest?.bgm||[]).map((item:any)=>({...item,kind:'bgm',cardId:'bgm'}))];
  const used=new Set<any>();
  const matchAudio=(clip:any)=>expectedAudio.find((item:any)=>!used.has(item)&&(item.src===clip.props?.file));
  // The workbench copies unit.label ?? unit.id into clip.label on import
  // (projectImport.ts buildProjectFromManifest), and cardId stays proj:<kind>:<group>.
  const matchUnit=(clip:any)=>{
    let match=expected.find((unit:any)=>!used.has(unit)&&((unit.label??unit.id)===clip.label));
    if(!match)match=expected.find((unit:any)=>!used.has(unit)&&(unit.label??unit.id)===clip.label);
    if(!match)match=expected.find((unit:any)=>!used.has(unit)&&unit.id===clip.label);
    if(!match&&clip.cardId?.startsWith('proj:')){
      // proj:shot:<cardId|first unit id> — a shared card id narrows the search.
      const key=clip.cardId.split(':').slice(2).join(':');
      match=expected.find((unit:any)=>!used.has(unit)&&(unit.cardId===key||unit.id===key));
    }
    if(!match)match=expected.find((unit:any)=>!used.has(unit)&&(clip.props?.text&&unit.props?.text===clip.props.text));
    if(clip.cardId==='audio-clip'&&!match&&expectedAudio.length&&clip.props?.file){
      const audio=expectedAudio.find((item:any)=>!used.has(item)&&(item.src===clip.props.file||String(clip.label||'').includes(path.basename(item.src,'.mp3'))||String(clip.label||'').includes(path.basename(item.src,'.mp3'))));
      if(audio){used.add(audio);return {...audio,kind:`${audio.kind}:${track(clip)}`}}
    }
    if(match)used.add(match);
    return match;
  };
  const track=(clip:any)=>clip.track||'';
  for(const clip of clips){
    const match=matchUnit(clip);
    if(!match){
      // Audio clips matched by name are reported as removed/added pairs via
      // the expected list; only report genuinely new cards.
      if(clip.cardId==='audio-clip')continue;
      push('added',{label:clip.label,cardId:clip.cardId,start:clip.start,duration:clip.duration,props:clip.props});continue;
    }
    if(match.from!==clip.start)push('timeline',{label:clip.label||match.id,from:match.from,to:clip.start});
    if(match.duration!==undefined&&clip.duration!==undefined&&match.duration!==clip.duration)push('timeline',{label:clip.label||match.id,durationFrom:match.duration,durationTo:clip.duration});
    const before=match.props||{},after=clip.props||{};
    for(const key of new Set([...Object.keys(before),...Object.keys(after)])){
      if(JSON.stringify(before[key])!==JSON.stringify(after[key]))push('props',{label:clip.label||match.id,key,from:before[key],to:after[key]});
    }
    if(match.label&&clip.label&&match.label!==clip.label)push('labels',{from:match.label,to:clip.label});
  }
  for(const unit of expected)if(!used.has(unit))push('removed',{id:unit.id,label:unit.label,kind:unit.kind,start:unit.from,duration:unit.duration});
  return changes;
}

export const __test={unitList};
