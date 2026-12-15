import React from 'react';
import {interpolate,spring,useCurrentFrame,useVideoConfig} from 'remotion';
import type {ThemeTokens} from '../../themes/src/index.ts';

// Every component is a pure function of the current frame: no timers, no
// network, no asset generation. The registry in timeline-engine lists exactly
// these names so an unknown component fails validation instead of rendering
// nothing.
export interface MotionCommonProps {theme:ThemeTokens;durationFrames:number}

const clamp=(value:number,min=0,max=1)=>Math.min(max,Math.max(min,value));

export const KineticTitle:React.FC<MotionCommonProps & {text:string;subtitle?:string}>=(props)=>{
 const frame=useCurrentFrame();const {fps}=useVideoConfig();
 const chars=[...props.text];
 return <div style={{display:'flex',flexDirection:'column',alignItems:'center',gap:18}}>
  <div style={{display:'flex',fontFamily:props.theme.fonts.heading,fontSize:96,fontWeight:800,color:props.theme.colors.text,letterSpacing:2}}>
   {chars.map((char,index)=>{
    const delay=index*2;
    const springValue=spring({frame:frame-delay,fps,config:{damping:200}});
    return <span key={index} style={{display:'inline-block',opacity:springValue,transform:`translateY(${(1-springValue)*40}px)`}}>{char===' '?' ':char}</span>;
   })}
  </div>
  {props.subtitle?<div style={{fontFamily:props.theme.fonts.body,fontSize:40,color:props.theme.colors.muted,opacity:clamp((frame-props.text.length*2-10)/15)}}>{props.subtitle}</div>:null}
 </div>;
};

export const LowerThird:React.FC<MotionCommonProps & {title:string;text?:string;accent?:string}>=(props)=>{
 const frame=useCurrentFrame();
 const enter=clamp(frame/12);
 return <div style={{position:'absolute',left:110,bottom:150,display:'flex',gap:18,alignItems:'stretch',opacity:enter,transform:`translateX(${(1-enter)*-60}px)`,maxWidth:1100}}>
  <div style={{width:8,borderRadius:4,background:props.accent||props.theme.colors.accent}}/>
  <div style={{padding:'14px 26px 16px',background:props.theme.colors.surface,borderRadius:10,border:`1px solid ${props.theme.colors.muted}33`}}>
   <div style={{fontFamily:props.theme.fonts.heading,fontSize:38,fontWeight:700,color:props.theme.colors.text}}>{props.title}</div>
   {props.text?<div style={{fontFamily:props.theme.fonts.body,fontSize:28,color:props.theme.colors.muted,marginTop:6}}>{props.text}</div>:null}
  </div>
 </div>;
};

export const CountUp:React.FC<MotionCommonProps & {value:number;label?:string;prefix?:string;suffix?:string}>=({theme,value,label,prefix='',suffix='',durationFrames})=>{
 const frame=useCurrentFrame();
 const p=interpolate(frame,[0,Math.max(1,Math.round(durationFrames*0.6))],[0,1],{extrapolateLeft:'clamp',extrapolateRight:'clamp'});
 const shown=Math.round(value*p*100)/100;
 return <div style={{textAlign:'center'}}>
  <div style={{fontFamily:theme.fonts.mono,fontSize:180,fontWeight:700,color:theme.colors.accent}}>{prefix}{shown.toLocaleString()}{suffix}</div>
  {label?<div style={{fontFamily:theme.fonts.body,fontSize:38,color:theme.colors.muted,marginTop:12}}>{label}</div>:null}
 </div>;
};

export const CaptionStack:React.FC<MotionCommonProps & {lines:string[]}>=({theme,lines})=>{
 const frame=useCurrentFrame();
 return <div style={{display:'flex',flexDirection:'column',gap:24}}>
  {lines.map((line,index)=>{
   const p=clamp((frame-index*12)/12);
   return <div key={index} style={{display:'flex',gap:20,alignItems:'center',opacity:p,transform:`translateX(${(1-p)*40}px)`}}>
    <div style={{width:14,height:14,borderRadius:7,background:index===0?theme.colors.accent:theme.colors.muted}}/>
    <div style={{fontFamily:theme.fonts.body,fontSize:46,color:theme.colors.text}}>{line}</div>
   </div>;
  })}
 </div>;
};

const BarRow:React.FC<{label:string;value:number;max:number;color:string;theme:ThemeTokens;progress:number}>=({label,value,max,color,theme,progress})=>{
 const width=Math.max(0,Math.min(1,max>0?value/max:0))*progress*100;
 return <div style={{display:'flex',alignItems:'center',gap:20}}>
  <div style={{width:260,textAlign:'right',fontFamily:theme.fonts.body,fontSize:30,color:theme.colors.muted}}>{label}</div>
  <div style={{flex:1,height:34,background:theme.colors.surface,borderRadius:17,overflow:'hidden'}}>
   <div style={{width:width+'%',height:'100%',background:color,borderRadius:17}}/>
  </div>
  <div style={{width:120,fontFamily:theme.fonts.mono,fontSize:30,color:theme.colors.text}}>{value}</div>
 </div>;
};

export const BarChart:React.FC<MotionCommonProps & {data:{label:string;value:number;color?:string}[];title?:string;unit?:string;max?:number}>=({theme,data,title,unit='',max,durationFrames})=>{
 const frame=useCurrentFrame();
 const progress=clamp(frame/Math.max(1,Math.round(durationFrames*0.5)));
 const ceiling=max??Math.max(...data.map(datum=>datum.value),1);
 return <div style={{display:'flex',flexDirection:'column',gap:22,minWidth:1100}}>
  {title?<div style={{fontFamily:theme.fonts.heading,fontSize:46,fontWeight:700,color:theme.colors.text,opacity:progress}}>{title}</div>:null}
  {data.map((datum,index)=><BarRow key={datum.label+index} label={datum.label+unit} value={datum.value} max={ceiling} color={datum.color||(index===0?theme.colors.accent:theme.colors.accentAlt)} theme={theme} progress={progress}/>)}
 </div>;
};

export const ProgressBar:React.FC<MotionCommonProps & {value:number;max?:number;label?:string;unit?:string}>=({theme,value,max=100,label,unit='%',durationFrames})=>{
 const frame=useCurrentFrame();
 const progress=clamp(frame/Math.max(1,Math.round(durationFrames*0.5)));
 const ratio=Math.max(0,Math.min(1,max>0?value/max:0))*progress;
 return <div style={{display:'flex',flexDirection:'column',gap:18,width:1100}}>
  {label?<div style={{display:'flex',justifyContent:'space-between',fontFamily:theme.fonts.body,fontSize:34,color:theme.colors.text}}><span>{label}</span><span style={{color:theme.colors.accent,fontFamily:theme.fonts.mono}}>{Math.round(ratio*max)}{unit}</span></div>:null}
  <div style={{height:26,background:theme.colors.surface,borderRadius:13,overflow:'hidden'}}><div style={{width:ratio*100+'%',height:'100%',background:theme.colors.accent,borderRadius:13}}/></div>
 </div>;
};

export const CodeBlock:React.FC<MotionCommonProps & {code:string;language?:string;filename?:string;highlightLines?:number[];fontSize?:number}>=({theme,code,filename,highlightLines=[],fontSize=30})=>{
 const lines=code.replace(/\n$/,'').split('\n');
 return <div style={{minWidth:1100,background:theme.colors.codeBackground,borderRadius:14,overflow:'hidden',border:`1px solid ${theme.colors.muted}33`}}>
  {filename?<div style={{padding:'10px 20px',background:theme.colors.surface,color:theme.colors.muted,fontFamily:theme.fonts.mono,fontSize:22}}>{filename}</div>:null}
  <pre style={{margin:0,padding:'22px 26px',fontFamily:theme.fonts.mono,fontSize,lineHeight:1.5,color:theme.colors.codeText}}>
   {lines.map((line,index)=><div key={index} style={{background:highlightLines.includes(index+1)?theme.colors.accent+'22':'transparent',borderLeft:`3px solid ${highlightLines.includes(index+1)?theme.colors.accent:'transparent'}`,paddingLeft:12}}>{line||' '}</div>)}
  </pre>
 </div>;
};

export const TerminalType:React.FC<MotionCommonProps & {lines:string[];prompt?:string}>=({theme,lines,prompt='$'})=>{
 const frame=useCurrentFrame();
 const total=lines.join('').length;const shown=Math.round(clamp(frame/Math.max(1,total*0.6))*total);
 let remaining=shown;
 return <div style={{minWidth:1000,background:theme.colors.codeBackground,borderRadius:12,padding:'26px 30px',fontFamily:theme.fonts.mono,fontSize:28,color:theme.colors.codeText,lineHeight:1.6}}>
  {lines.map((line,index)=>{
   const visible=remaining<=0?'':line.slice(0,remaining);remaining-=line.length;
   return <div key={index}><span style={{color:theme.colors.accent}}>{prompt} </span>{visible||(remaining>=0&&index===0?'':' ')}</div>;
  })}
 </div>;
};

export const LogoLockup:React.FC<MotionCommonProps & {title:string;tagline?:string}>=({theme,title,tagline})=>{
 const frame=useCurrentFrame();const p=clamp(frame/20);
 return <div style={{display:'flex',flexDirection:'column',alignItems:'center',gap:14,opacity:p,transform:`scale(${0.94+0.06*p})`}}>
  <div style={{fontFamily:theme.fonts.heading,fontSize:76,fontWeight:800,letterSpacing:6,color:theme.colors.text}}>{title}</div>
  <div style={{width:160*p,height:4,background:theme.colors.accent,borderRadius:2}}/>
  {tagline?<div style={{fontFamily:theme.fonts.body,fontSize:30,color:theme.colors.muted,letterSpacing:2}}>{tagline}</div>:null}
 </div>;
};

export const CalloutBadge:React.FC<MotionCommonProps & {text:string;accent?:string}>=({theme,text,accent})=>{
 const frame=useCurrentFrame();const p=clamp(frame/10);
 return <div style={{display:'inline-flex',alignItems:'center',gap:12,padding:'12px 26px',borderRadius:999,background:(accent||theme.colors.accent)+'22',border:`2px solid ${accent||theme.colors.accent}`,opacity:p,transform:`scale(${0.9+0.1*p})`}}>
  <div style={{width:12,height:12,borderRadius:6,background:accent||theme.colors.accent}}/>
  <div style={{fontFamily:theme.fonts.body,fontSize:34,color:theme.colors.text}}>{text}</div>
 </div>;
};

export const motionComponents={
 'kinetic-title':KineticTitle,
 'lower-third':LowerThird,
 'count-up':CountUp,
 'caption-stack':CaptionStack,
 'progress-bar':ProgressBar,
 'bar-chart':BarChart,
 'code-block':CodeBlock,
 'terminal-type':TerminalType,
 'logo-lockup':LogoLockup,
 'callout-badge':CalloutBadge,
} as const;

import {motionComponentNames} from './names.ts';
export {motionComponentNames};
export type {MotionComponentName} from './names.ts';

// Fail loudly at bundle time if the JSX registry and the shared name list drift.
for(const name of motionComponentNames)if(!(name in motionComponents))throw new Error('动效组件名与实现不一致：'+name);
