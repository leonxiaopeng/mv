import type {LayerAnimation} from '../../shared/src/timeline.ts';

export interface AnimationStyle {
  opacity:number;
  transform:string;
  /** Typewriter: how many characters to show. undefined = all. */
  visibleChars?:number;
  /** Count-up: current numeric value. undefined = keep source value. */
  progress?:number;
}

const clampProgress=(frame:number,delay:number,duration:number)=>{
  if(duration<=0)return frame<delay?0:1;
  return Math.min(1,Math.max(0,(frame-delay)/duration));
};

/** Pure function shared by the renderer and unit tests: maps a frame inside a
 *  layer to CSS transform/opacity. No DOM, no Remotion hooks.
 *  `length` is the source text length, used only by the typewriter effect. */
export function animationStyle(animation:LayerAnimation|undefined,frame:number,defaultDuration=20,length=0):AnimationStyle{
 const kind=animation?.kind||'none';
 const delay=animation?.delayFrames||0;
 const duration=animation?.durationFrames||defaultDuration;
 const p=clampProgress(frame,delay,duration);
 switch(kind){
  case 'none':return {opacity:1,transform:'none'};
  case 'fade':return {opacity:p,transform:'none'};
  case 'slide-up':return {opacity:p,transform:`translateY(${(1-p)*(animation?.distance||60)}px)`};
  case 'slide-left':return {opacity:p,transform:`translateX(${(1-p)*(animation?.distance||80)}px)`};
  case 'zoom-in':return {opacity:p,transform:`scale(${(animation?.scale||1.08)-p*((animation?.scale||1.08)-1)})`};
  case 'ken-burns':{
   // Slow continuous push; does not snap back at the end.
   const scale=(animation?.scale||1.12);
   const span=Math.max(duration,1);
   return {opacity:1,transform:`scale(${1+(scale-1)*Math.min(1,frame/span)})`};
  }
  case 'typewriter':{
   return {opacity:1,transform:'none',visibleChars:length?Math.round(p*length):undefined};
  }
  case 'count-up':return {opacity:1,transform:'none',progress:p};
  default:return {opacity:1,transform:'none'};
 }
}
