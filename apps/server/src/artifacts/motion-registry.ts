import {writeFile} from 'node:fs/promises';
import path from 'node:path';
import {contextPath,ensureContextDir} from '../workflow/context.ts';
import {motionComponents} from '../../../../packages/timeline-engine/src/render-plan.ts';
import {motionComponentProps} from '../../../../packages/motion-library/src/names.ts';
import {motionPresets} from '../../../../packages/motion-library/src/presets.ts';
import {themeIds,themes} from '../../../../packages/themes/src/index.ts';

// The local effect registry. Agents read this file and reference existing
// components/cards by name or ID instead of inventing identifiers. It is
// written into the task work directory so the agent never needs controller
// paths.
//
// Two rendering paths share this file but never the same ID namespace:
//  * motionSkill.cards — the active Skill's own motion cards (e.g. Talkcraft's
//    108 cards from references/cards-index.json), used by native Remotion
//    projects. Their source lives in the Skill directory.
//  * components — the platform's timeline engine components, used only when a
//    project ships timeline.json and is rendered by apps/renderer.
export const MOTION_REGISTRY_FILE=contextPath('', 'motion-registry.json').replace(/^\//,'');

export interface MotionRegistryOptions {
 skillId?:string|null;
 cards?:any[];
 root?:string|null;
}

const normalizeSkillCard=(card:any,root?:string|null)=>{
 const id=String(card?.id||card?.slug||'').trim();
 if(!id)return null;
 const source=String(card?.source||card?.code||'');
 return {
  id,
  name:card?.name||card?.title||id,
  category:card?.category||'',
  description:card?.description||card?.oneliner||'',
  source,
  sourcePath:root&&source?path.join(root,source):source||undefined,
  doc:`references/cards/${id}.md`,
 };
};

export function motionRegistry(options:MotionRegistryOptions={}){
 const skillId=options?.skillId?String(options.skillId):null;
 const cards=(options?.cards||[]).map(card=>normalizeSkillCard(card,options?.root)).filter(Boolean);
 return {
  schemaVersion:1,
  note:'按渲染路径使用：原生 Remotion（motionSkill.cards）用当前 Skill 的动效卡 ID 并读取真实卡片源码；仅 timeline.json 共享时间轴引擎使用 components（已有组件只传 props），禁止把 components 的 ID 写进 Talkcraft 等原生 Skill 的 motionRefs。',
  motionSkill:skillId?{
   id:skillId,
   root:options?.root||null,
   cards,
   usage:'原生 Remotion 路径：从 cards 选真实卡片 ID 写进 scene.motionRefs，读取 doc 与 source 后再实现；按 SHOTBOOK 的蒙皮行适配卡片，保留运动结构。',
  }:null,
  skillCards:cards,
  platformComponents:[
   {id:'timeline',engine:'timeline',usage:'仅在项目显式提供 timeline.json 走共享时间轴引擎时，layers[].component 才能引用下面的 components。'},
  ],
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

export async function writeMotionRegistry(cwd:string,options:MotionRegistryOptions={}){
 await ensureContextDir(cwd);
 const file=contextPath(cwd,'motion-registry.json');
 await writeFile(file,JSON.stringify(motionRegistry(options),null,2));
 return file;
}
