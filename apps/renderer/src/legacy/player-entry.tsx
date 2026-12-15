import React from 'react';
import {createRoot} from 'react-dom/client';
import {Player} from '@remotion/player';
// The renderer replaces these imports for each validated standard artifact.
import {Video} from '__STUDIO_VIDEO__';
import manifest from '__STUDIO_MANIFEST__';
const player=React.createRef<any>();
window.addEventListener('message',event=>{if(event.source===parent&&event.data?.type==='seek')player.current?.seekTo(event.data.frame)});
createRoot(document.getElementById('root')!).render(<Player ref={player} component={Video} durationInFrames={manifest.scenes.reduce((n,s)=>n+s.durationFrames,0)} fps={manifest.fps} compositionWidth={manifest.width} compositionHeight={manifest.height} controls style={{width:'100%',height:'100vh'}}/>);
