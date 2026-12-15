import React from 'react';
import {Composition,registerRoot} from 'remotion';
import {TimelineVideo,type TimelineVideoProps} from './TimelineVideo.tsx';
import type {Timeline} from '../../../packages/shared/src/timeline.ts';

// The single entry point shared by every project. Dimensions, fps and duration
// are derived from the timeline passed in inputProps, so one bundle renders any
// aspect ratio/fps/duration without rebuilding per project. The fallback below
// only exists so Remotion can evaluate the bundle before props arrive.
const fallbackTimeline:Timeline={schemaVersion:1,fps:30,width:1920,height:1080,scenes:[{id:'empty',durationFrames:1,layers:[],placeholder:true}]};
const fallback:TimelineVideoProps={timeline:fallbackTimeline};

const calculateMetadata=({props}:{props:TimelineVideoProps})=>{
 const timeline=props?.timeline?.scenes?.length?props.timeline:fallbackTimeline;
 return {
  fps:timeline.fps,
  width:timeline.width,
  height:timeline.height,
  durationInFrames:timeline.scenes.reduce((sum,scene)=>sum+scene.durationFrames,0),
 };
};

const Root:React.FC=()=>(
 <Composition id="Video" component={TimelineVideo} calculateMetadata={calculateMetadata}
  width={fallbackTimeline.width} height={fallbackTimeline.height} fps={fallbackTimeline.fps} durationInFrames={1} defaultProps={fallback}/>
);

registerRoot(Root);
export {TimelineVideo};
