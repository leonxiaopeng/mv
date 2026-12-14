import {createHash} from 'node:crypto';
export const stages=['storyboard','production','export'];
export function assert(ok,message){if(!ok)throw new Error(message)}
export const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
export function validateArtifact(a,stage){
 assert(a && a.schemaVersion===1,'产物 schemaVersion 必须为 1');
 assert(Number.isInteger(a.fps)&&a.fps>0&&a.fps<=60,'无效 fps');
 assert(Number.isInteger(a.width)&&a.width>0&&a.width<=3840&&Number.isInteger(a.height)&&a.height>0&&a.height<=3840,'无效画幅');
 assert(Array.isArray(a.scenes)&&a.scenes.length>0,'缺少镜头');
 let end=0;const ids=new Set();
 for(const s of a.scenes){
 assert(typeof s.id==='string'&&!ids.has(s.id),'镜头 ID 缺失或重复');ids.add(s.id);
 assert(s.startFrame===end&&Number.isInteger(s.durationFrames)&&s.durationFrames>0,'镜头时间轴必须连续且帧数为正整数');end+=s.durationFrames;
 assert(typeof s.narration==='string'&&typeof s.design==='string','缺少口播或画面设计');
 assert(Array.isArray(s.assets)&&s.assets.every(v=>typeof v==='string'),'素材必须为字符串数组');
 }
 assert(end<=a.fps*600,'V1 单片最长十分钟');
 assert(typeof a.entry==='string'&&!a.entry.startsWith('/')&&!a.entry.split('/').includes('..')&&typeof a.compositionId==='string','缺少合法 Remotion 入口与 Composition ID');
 if(stage==='production')assert(a.scenes.every(s=>s.implementation?.engine==='remotion'&&typeof s.implementation.componentId==='string'),'缺少 Remotion 镜头实现');
 return a;
}
