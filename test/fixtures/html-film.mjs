import {mkdir,writeFile} from 'node:fs/promises';
import path from 'node:path';
export const fixtureArtifact=()=>({schemaVersion:1,fps:12,width:320,height:180,renderEngine:'nmt',scenes:[{id:'s1',startFrame:0,durationFrames:8,narration:'',design:'蓝块与逐帧字幕',assets:[]},{id:'s2',startFrame:8,durationFrames:8,narration:'',design:'第二镜',assets:[]}],nmt:{entry:'s1.html',scenes:{s1:{entry:'s1.html'},s2:{entry:'s2.html'}},audioTracks:[]}});
export function htmlScene(color='#3388ff'){
 return `<!doctype html><meta charset="utf-8"><style>html,body{margin:0;width:320px;height:180px;background:#111;overflow:hidden}#box{position:absolute;top:30px;width:40px;height:40px;background:${color}}#sub{position:absolute;left:20px;top:120px;color:white;font:20px sans-serif}</style><div id="box"></div><div id="sub"></div><script>window.ready=Promise.resolve(true);window.CUES=[{id:'land',localFrame:3}];window.renderAt=t=>{const f=Math.round(t*12);document.querySelector('#box').style.left=(20+f*8)+'px';document.querySelector('#sub').textContent=f<3?'BEFORE':'AFTER'};window.renderAt(0)</script>`;
}
export async function writeHtmlFixture(root){
 await mkdir(root,{recursive:true});const a=fixtureArtifact();
 await writeFile(path.join(root,'s1.html'),htmlScene());await writeFile(path.join(root,'s2.html'),htmlScene());
 await writeFile(path.join(root,'storyboard.json'),JSON.stringify(a));
 await writeFile(path.join(root,'studio-artifacts.json'),JSON.stringify({engine:'nmt',storyboard:'storyboard.json',nmt:a.nmt}));return a;
}
