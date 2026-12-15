import type {Timeline,TimelineScene} from '../../shared/src/timeline.ts';
import type {SceneTiming} from './timing.ts';

import {motionComponentNames,motionComponentProps,type MotionComponentName} from '../../motion-library/src/names.ts';

/** Named motion-library components a timeline may reference. A timeline that
 *  names a component outside this registry fails validation instead of
 *  rendering an empty frame and calling it done. */
export const motionComponents:Record<MotionComponentName,{props:string[];description:string}>={
 'kinetic-title':{props:motionComponentProps['kinetic-title'],description:'逐字入场的标题'},
 'lower-third':{props:motionComponentProps['lower-third'],description:'左下角字幕条'},
 'count-up':{props:motionComponentProps['count-up'],description:'数字滚动计数'},
 'caption-stack':{props:motionComponentProps['caption-stack'],description:'逐行出现的要点列表'},
 'progress-bar':{props:motionComponentProps['progress-bar'],description:'进度条'},
 'bar-chart':{props:motionComponentProps['bar-chart'],description:'柱状图'},
 'code-block':{props:motionComponentProps['code-block'],description:'带行高亮的代码块'},
 'terminal-type':{props:motionComponentProps['terminal-type'],description:'终端逐字输入'},
 'logo-lockup':{props:motionComponentProps['logo-lockup'],description:'品牌标题组合'},
 'callout-badge':{props:motionComponentProps['callout-badge'],description:'圆角标签'},
};

export function assertMotionComponent(name:string){
 if(!(name in motionComponents))throw new Error(`未知动效组件：${name}。可用：${motionComponentNames.join('、')}`);
}

export {motionComponentNames};

/** Warnings that do not block a render but must be shown at review time:
 *  placeholder scenes, empty scenes, unscored assets, long static holds. */
export function timelineWarnings(timeline:Timeline,timings?:SceneTiming[]):string[]{
 const warnings:string[]=[];
 for(const scene of timeline.scenes){
  if(scene.placeholder)warnings.push(`镜头 ${scene.id} 只有结构占位，尚无真实画面设计`);
  if(!scene.layers.length)warnings.push(`镜头 ${scene.id} 没有图层，将只显示背景`);
  if(scene.durationFrames>timeline.fps*20)warnings.push(`镜头 ${scene.id} 超过 20 秒，确认不是误算时长`);
  for(const layer of scene.layers){
   if(layer.kind==='motion'&&!(layer.component in motionComponents))warnings.push(`镜头 ${scene.id} 引用了未注册动效组件 ${layer.component}`);
  }
 }
 for(const timing of timings||[]){
  if(timing.durationFrames<=0)warnings.push(`镜头 ${timing.scene.id} 时长为 0`);
 }
 return warnings;
}

/** Structural check used before rendering. Unknown motion components are a real
 *  mistake (they would render nothing), but an empty scene is only reported:
 *  the agent can still fill it on a revision, and blocking the whole job for
 *  one empty scene helps nobody. */
export function assertRenderable(timeline:Timeline){
 for(const scene of timeline.scenes)for(const layer of scene.layers)if(layer.kind==='motion')assertMotionComponent(layer.component);
}

export type {TimelineScene};
