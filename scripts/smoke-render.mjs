// Synthetic fixture only; does not impersonate an AI-generated production result.
import {mkdir,writeFile,symlink} from 'node:fs/promises';
import path from 'node:path';
import {RemotionRenderer} from '../apps/renderer/src/legacy/renderer.ts';
import {runtimeModules} from '../apps/renderer/src/legacy/runtime.ts';
const cwd=path.resolve('.studio/smoke');await mkdir(path.join(cwd,'src'),{recursive:true});await mkdir(path.join(cwd,'public'),{recursive:true});try{await symlink(runtimeModules,path.join(cwd,'node_modules'))}catch(e){if(e.code!=='EEXIST')throw e}
await writeFile(path.join(cwd,'src/index.tsx'),`import React from 'react';import {registerRoot,Composition,AbsoluteFill,useCurrentFrame,interpolate} from 'remotion';const Scene=()=>{const f=useCurrentFrame();return <AbsoluteFill style={{background:'#10131a',color:'#83d8c5',fontSize:90,justifyContent:'center',alignItems:'center'}}><div style={{transform:'translateY('+interpolate(f,[0,29],[150,-150])+'px)'}}>真实动画预览</div></AbsoluteFill>};registerRoot(()=> <Composition id="Video" component={Scene} durationInFrames={30} fps={30} width={1080} height={1920}/>);`);
const source=await (await import('node:fs/promises')).readFile(path.join(cwd,'src/index.tsx'),'utf8');await writeFile(path.join(cwd,'src/video.tsx'),source.slice(0,source.indexOf('registerRoot(()=>')).replace('const Scene=','export const Video='));await writeFile(path.join(cwd,'artifact.json'),JSON.stringify({fps:30,width:1080,height:1920,scenes:[{durationFrames:30}]}));
await new RemotionRenderer().render(cwd,{entry:'src/index.tsx',compositionId:'Video',fps:30,width:1080,height:1920,scenes:[{durationFrames:30}]},path.join(cwd,'preview.mp4'));console.log('真实 Remotion 渲染成功:',path.join(cwd,'preview.mp4'));
