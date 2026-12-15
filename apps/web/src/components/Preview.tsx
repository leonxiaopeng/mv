import React,{useRef,useEffect} from 'react';

// Preview picks the real thing that exists for this revision:
//  * a shared-engine timeline → the Player bundle written to player/
//  * a Skill-native Remotion component → that component's Player bundle
//  * anything else (pilot render, reused MP4, editor preview) → the video file
export function Preview({project,revision,frame}:{project:any,revision:any,frame:number}){
 const iframe=useRef<HTMLIFrameElement>(null);
 const video=useRef<HTMLVideoElement>(null);
 useEffect(()=>{
  if(video.current)video.current.currentTime=frame/revision.artifact.fps;
  iframe.current?.contentWindow?.postMessage({type:'seek',frame},location.origin);
 },[frame,revision.jobId]);
 const playable=!revision.pilot&&!revision.editorPreview&&(revision.artifact.timeline||revision.artifact.source?.componentModule);
 if(!playable)return <video key={revision.jobId} ref={video} controls src={`/media/${project.id}/${revision.jobId}`} style={{width:'100%',maxHeight:640}}/>;
 return <iframe key={revision.jobId} ref={iframe} title="Remotion 动画预览" src={`/player/${project.id}/${revision.jobId}/index.html`} style={{width:'100%',height:640,border:0,borderRadius:12}}/>;
}
