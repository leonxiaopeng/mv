import React from 'react';
import {createRoot} from 'react-dom/client';
import {Player} from '@remotion/player';
// The renderer replaces these imports for each validated standard artifact.
import {Video} from '__STUDIO_VIDEO__';
import manifest from '__STUDIO_MANIFEST__';
const player=React.createRef<any>();
// Controller-neutral probe/seek interface for the isolated Player.
(window as any).__studioPreview={ready:()=>Boolean(player.current),seek:(frame:number)=>player.current?.seekTo(frame),frame:()=>player.current?.getCurrentFrame(),play:()=>player.current?.play(),pause:()=>player.current?.pause(),mediaConfig:{fps:manifest.fps,width:manifest.width,height:manifest.height,durationSeconds:manifest.scenes.reduce((n,s)=>n+s.durationFrames,0)/manifest.fps}};
window.addEventListener('message',event=>{if(event.source===parent&&event.data?.type==='seek')player.current?.seekTo(event.data.frame)});
createRoot(document.getElementById('root')!).render(<Player ref={player} component={Video} durationInFrames={manifest.scenes.reduce((n,s)=>n+s.durationFrames,0)} fps={manifest.fps} compositionWidth={manifest.width} compositionHeight={manifest.height} controls style={{width:'100%',height:'100vh'}}/>);
