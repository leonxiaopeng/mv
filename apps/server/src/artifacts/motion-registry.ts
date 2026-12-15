import {writeFile} from 'node:fs/promises';
import path from 'node:path';
import {motionComponents} from '../../../../packages/timeline-engine/src/render-plan.ts';
import {motionComponentProps} from '../../../../packages/motion-library/src/names.ts';
import {motionPresets} from '../../../../packages/motion-library/src/presets.ts';
import {themeIds,themes} from '../../../../packages/themes/src/index.ts';

// The local effect registry. Agents read this file and reference existing
// components by name + props instead of generating a new animation component
// per scene. It is written into the task work directory so the agent never
// needs controller paths.
export const MOTION_REGISTRY_FILE='motion-registry.json';

export function motionRegistry(){
 return {
  schemaVersion:1,
  note:'复用优先：已有组件只传 props，不生成新代码。写入 timeline.json 的 layers[].component 时只能使用 components 里的 id。',
  layerKinds:['text','image','video','callout','chart','code','motion'],
  animations:['none','fade','slide-up','slide-left','zoom-in','ken-burns','typewriter','count-up'],
  transitions:['cut','fade','wipe-left','slide-up'],
  themes:themeIds().map(id=>({id,name:themes[id].name})),
  components:Object.entries(motionComponents).map(([id,definition])=>({
   id,
   description:definition.description,
   props:motionComponentProps[id as keyof typeof motionComponentProps],
  })),
  presets:motionPresets,
  timelineShape:{
   file:'timeline.json',
   version:1,
   example:{version:1,theme:{id:'studio'},scenes:[{id:'s01',layers:[{kind:'motion',component:'lower-third',props:{title:'标题',text:'说明'},animation:{kind:'slide-left',durationFrames:12}}]}]},
  },
 };
}

export async function writeMotionRegistry(cwd:string){
 const file=path.join(cwd,MOTION_REGISTRY_FILE);
 await writeFile(file,JSON.stringify(motionRegistry(),null,2));
 return file;
}
