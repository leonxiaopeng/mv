import React from 'react';
import {AbsoluteFill,Audio,Img,OffthreadVideo,Sequence,staticFile,useCurrentFrame} from 'remotion';
import type {TextLayer,Timeline,TimelineLayer,TimelineScene} from '../../../packages/shared/src/timeline.ts';
import {resolveTheme,type ThemeTokens} from '../../../packages/themes/src/index.ts';
import {animationStyle} from '../../../packages/timeline-engine/src/animation.ts';
import {audioTracks,sceneTimings,subtitleCues} from '../../../packages/timeline-engine/src/timing.ts';
import {motionComponents} from '../../../packages/motion-library/src/index.tsx';

// JSX cannot use string-literal member access, so the registry keys used
// directly in this file get local aliases.
const BarChart=motionComponents['bar-chart'];
const ProgressBar=motionComponents['progress-bar'];
const CodeBlock=motionComponents['code-block'];

export type TimelineVideoProps={timeline:Timeline} & Record<string,unknown>;

const Center:React.FC<{children:React.ReactNode}>=({children})=>
 <div style={{position:'absolute',inset:0,display:'flex',alignItems:'center',justifyContent:'center',padding:80}}>{children}</div>;

const TextContentView:React.FC<{layer:TextLayer;theme:ThemeTokens;visibleChars?:number}>=(props)=>{
 const {layer,theme}=props;
 const variant=layer.style?.variant||'body';
 const text=props.visibleChars===undefined?layer.text:layer.text.slice(0,props.visibleChars);
 const positioned=layer.style?.x!==undefined||layer.style?.y!==undefined;
 return <div style={{position:positioned?'absolute':undefined,inset:positioned?undefined:0,left:layer.style?.x,top:layer.style?.y,display:positioned?'block':'flex',alignItems:'center',justifyContent:variant==='kicker'?'flex-start':'center',padding:positioned?0:80}}>
  <div style={{
   maxWidth:layer.style?.maxWidth??1400,
   fontFamily:variant==='kicker'?theme.fonts.mono:theme.fonts.heading,
   fontSize:layer.style?.fontSize??(variant==='title'?96:variant==='kicker'?32:48),
   fontWeight:(layer.style?.weight??(variant==='title'?800:500)) as any,
   color:layer.style?.color||theme.colors.text,
   textAlign:layer.style?.align||'center',lineHeight:layer.style?.lineHeight??1.25,
   letterSpacing:layer.style?.letterSpacing??(variant==='kicker'?3:0),
   textTransform:variant==='kicker'?'uppercase':undefined,
   whiteSpace:'pre-wrap',
  }}>{text}</div>
 </div>;
};

const CalloutView:React.FC<{layer:Extract<TimelineLayer,{kind:'callout'}>;theme:ThemeTokens}>=({layer,theme})=>{
 const position=layer.position||'bottom-left';
 const alignment=position==='center'?{alignItems:'center',justifyContent:'center'}:position==='top-left'?{alignItems:'flex-start',justifyContent:'flex-start',padding:'80px 0 0 90px'}:position==='top-right'?{alignItems:'flex-end',justifyContent:'flex-start',padding:'80px 90px 0 0'}:position==='bottom-right'?{alignItems:'flex-end',justifyContent:'flex-end',padding:'0 90px 120px 0'}:{alignItems:'flex-start',justifyContent:'flex-end',padding:'0 0 120px 90px'};
 const accent=layer.accent||theme.colors.accent;
 return <div style={{position:'absolute',inset:0,display:'flex',...alignment}}>
  <div style={{display:'flex',gap:16,maxWidth:1000,background:layer.variant==='badge'?accent+'22':theme.colors.surface,opacity:0.97,border:`2px solid ${accent}`,borderRadius:layer.variant==='badge'?999:14,padding:layer.variant==='badge'?'12px 24px':'18px 28px',boxShadow:'0 18px 50px rgba(0,0,0,0.35)'}}>
   {layer.variant==='badge'?null:<div style={{width:6,borderRadius:3,background:accent}}/>}
   <div>
    {layer.title?<div style={{fontFamily:theme.fonts.heading,fontSize:34,fontWeight:700,color:theme.colors.text}}>{layer.title}</div>:null}
    <div style={{fontFamily:theme.fonts.body,fontSize:28,color:theme.colors.text,marginTop:layer.title?6:0}}>{layer.text}</div>
   </div>
  </div>
 </div>;
};

const LayerContent:React.FC<{layer:TimelineLayer;theme:ThemeTokens;duration:number;visibleChars?:number}>=({layer,theme,duration,visibleChars})=>{
 switch(layer.kind){
  case 'text':return <TextContentView layer={layer} theme={theme} visibleChars={visibleChars}/>;
  case 'image':return <Center><div style={{position:'relative',width:layer.position?.width??'86%',height:layer.position?.height??'82%',borderRadius:layer.borderRadius??16,overflow:'hidden',boxShadow:'0 20px 60px rgba(0,0,0,0.35)'}}>
   <Img src={staticFile(layer.src)} style={{width:'100%',height:'100%',objectFit:layer.fit||'cover'}}/>
   {layer.caption?<div style={{position:'absolute',left:16,bottom:16,fontFamily:theme.fonts.body,fontSize:24,color:theme.colors.text,background:theme.colors.background+'cc',padding:'6px 14px',borderRadius:8}}>{layer.caption}</div>:null}
  </div></Center>;
  case 'video':return <Center><div style={{width:layer.position?.width??'90%',height:layer.position?.height??'86%',borderRadius:layer.borderRadius??16,overflow:'hidden',boxShadow:'0 24px 70px rgba(0,0,0,0.45)'}}>
   <OffthreadVideo src={staticFile(layer.src)} muted={layer.muted??true} volume={layer.volume??1} startFrom={layer.startFrom??0} style={{width:'100%',height:'100%',objectFit:layer.fit||'cover'}}/>
  </div></Center>;
  case 'callout':return <CalloutView layer={layer} theme={theme}/>;
  case 'chart':return <Center><div style={{width:layer.position?.width??1120}}>
   {layer.variant==='bar'
    ?<BarChart theme={theme} durationFrames={duration} data={layer.data} title={layer.title} unit={layer.unit||''} max={layer.max}/>
    :<ProgressBar theme={theme} durationFrames={duration} value={layer.data[0]?.value??0} max={layer.max??100} label={layer.title||layer.data[0]?.label} unit={layer.unit||''}/>}
  </div></Center>;
  case 'code':return <Center><CodeBlock theme={theme} durationFrames={duration} code={layer.code} language={layer.language} filename={layer.filename} highlightLines={layer.highlightLines} fontSize={layer.fontSize}/></Center>;
  case 'motion':{
   const Component=(motionComponents as any)[layer.component];
   if(!Component)return null;
   return <Center><Component theme={theme} durationFrames={duration} {...(layer.props||{})}/></Center>;
  }
  default:return null;
 }
};

const LayerView:React.FC<{layer:TimelineLayer;theme:ThemeTokens;sceneDuration:number}>=({layer,theme,sceneDuration})=>{
 const localFrame=useCurrentFrame();
 const start=layer.startFrame||0;
 const duration=layer.durationFrames??(sceneDuration-start);
 if(localFrame<start||localFrame>=start+duration)return null;
 const frameInLayer=localFrame-start;
 const animation=animationStyle(layer.animation,frameInLayer,20,layer.kind==='text'?layer.text.length:0);
 const style={opacity:animation.opacity*(layer.opacity??1),transform:animation.transform};
 return <AbsoluteFill style={{...style,pointerEvents:'none'}}>
  <LayerContent layer={layer} theme={theme} duration={duration} visibleChars={animation.visibleChars}/>
 </AbsoluteFill>;
};

const SceneBackgroundView:React.FC<{scene:TimelineScene;theme:ThemeTokens}>=({scene,theme})=>{
 const background=scene.background||{};
 if(background.kind==='image'&&background.src)return <AbsoluteFill><Img src={staticFile(background.src)} style={{width:'100%',height:'100%',objectFit:'cover'}}/></AbsoluteFill>;
 if(background.kind==='video'&&background.src)return <AbsoluteFill><OffthreadVideo src={staticFile(background.src)} muted style={{width:'100%',height:'100%',objectFit:'cover'}}/></AbsoluteFill>;
 if(background.gradient&&background.gradient!=='none')return <AbsoluteFill style={{background:`linear-gradient(${background.gradient==='vertical'?'180deg':'135deg'},${background.color||theme.colors.background},${theme.colors.surface})`}}/>;
 return <AbsoluteFill style={{background:background.color||theme.colors.background}}/>;
};

const SceneTransition:React.FC<{scene:TimelineScene;children:React.ReactNode;defaultTransition?:{kind:string;frames:number}}>=({scene,children,defaultTransition})=>{
 const frame=useCurrentFrame();
 const transition=scene.transitionIn||(defaultTransition?{kind:defaultTransition.kind,frames:defaultTransition.frames}:{kind:'cut',frames:0});
 const frames=transition.frames??0;
 if(transition.kind==='cut'||frames<=0)return <AbsoluteFill>{children}</AbsoluteFill>;
 const p=Math.min(1,frame/Math.max(1,frames));
 if(transition.kind==='fade')return <AbsoluteFill style={{opacity:p}}>{children}</AbsoluteFill>;
 if(transition.kind==='slide-up')return <AbsoluteFill style={{transform:`translateY(${(1-p)*120}px)`,opacity:p}}>{children}</AbsoluteFill>;
 if(transition.kind==='wipe-left')return <AbsoluteFill style={{clipPath:`inset(0 ${(1-p)*100}% 0 0)`}}>{children}</AbsoluteFill>;
 return <AbsoluteFill>{children}</AbsoluteFill>;
};

const Subtitles:React.FC<{timeline:Timeline;theme:ThemeTokens}>=({timeline,theme})=>{
 const frame=useCurrentFrame();
 const cue=subtitleCues(timeline).cues.find(item=>frame>=item.startFrame&&frame<item.endFrame);
 if(!cue)return null;
 const style={...theme.subtitle,...(timeline.subtitles?.style||{})};
 return <div style={{position:'absolute',left:0,right:0,bottom:style.bottom,display:'flex',justifyContent:'center',padding:'0 60px'}}>
  <div style={{fontFamily:theme.fonts.body,fontSize:style.fontSize,color:style.color,background:style.background,borderRadius:style.radius,padding:style.padding,maxWidth:style.maxWidth,textAlign:'center',lineHeight:1.35}}>{cue.text}</div>
 </div>;
};

export const TimelineVideo:React.FC<TimelineVideoProps>=({timeline})=>{
 const theme=resolveTheme(timeline.theme?.id,timeline.theme?.tokens);
 const timings=sceneTimings(timeline);
 const tracks=audioTracks(timeline);
 return <AbsoluteFill style={{backgroundColor:theme.colors.background,fontFamily:theme.fonts.body}}>
  {timings.map(timing=><Sequence key={timing.scene.id} from={timing.startFrame} durationInFrames={timing.durationFrames} name={timing.scene.id}>
   <SceneTransition scene={timing.scene} defaultTransition={timeline.transition}>
    <SceneBackgroundView scene={timing.scene} theme={theme}/>
    {timing.scene.layers.map((layer,index)=><LayerView key={(layer.id||'layer')+index} layer={layer} theme={theme} sceneDuration={timing.durationFrames}/>)}
   </SceneTransition>
  </Sequence>)}
  {tracks.map(({track,startFrame,endFrame},index)=>{
   const fadeIn=track.fadeInFrames||0,fadeOut=track.fadeOutFrames||0,length=endFrame-startFrame;
   const volume=(frame:number)=>{
    const base=track.volume??1;
    if(fadeIn>0&&frame-startFrame<fadeIn)return base*((frame-startFrame)/fadeIn);
    if(fadeOut>0&&frame-startFrame>length-fadeOut)return base*Math.max(0,(length-(frame-startFrame))/fadeOut);
    return base;
   };
   return <Sequence key={'audio'+index} from={startFrame} durationInFrames={length} name={'audio:'+track.src}>
    <Audio src={staticFile(track.src)} volume={volume} loop={track.loop}/>
   </Sequence>;
  })}
  {timeline.subtitles?.cues?.length?<Subtitles timeline={timeline} theme={theme}/>:null}
 </AbsoluteFill>;
};
