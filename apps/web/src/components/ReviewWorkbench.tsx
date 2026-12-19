import React,{useEffect,useRef,useState} from 'react';
import {api} from '../api/client';

type Tool='ellipse'|'arrow'|'rect'|'pen';
type Shape={type:Tool;points:{x:number;y:number}[]};
const TOOLS:[Tool,string][]=[['ellipse','1 椭圆圈'],['arrow','2 箭头'],['rect','3 矩形'],['pen','4 自由笔']];
const SPEEDS=[0.5,1,1.5];
const DISPLAY_STATUS:Record<string,string>={待处理:'待改',再改:'待改',失败:'待改',改中:'改中',待看:'待看',通过:'通过'};
const REVIEW_AGENT_NAMES:Record<string,string>={codex:'Codex',claude:'Claude'};
const clamp=(value:number,min:number,max:number)=>Math.min(max,Math.max(min,value));
const fmt=(seconds:number)=>{const safe=Number.isFinite(seconds)?Math.max(0,seconds):0;return `${String(Math.floor(safe/60)).padStart(2,'0')}:${(safe%60).toFixed(3).padStart(6,'0')}`};
const mediaUrl=(projectId:string,file:string)=>`/review-media/${projectId}/${file.split('/').map(encodeURIComponent).join('/')}`;
const noteDisplayStatus=(note:any)=>DISPLAY_STATUS[note.status]||note.status||'待改';
const assetTypeLabels:Record<string,string>={image:'图片',video:'视频',audio:'音频',subtitle:'字幕',document:'文稿',code:'代码',other:'文件'};
const assetTypeIcons:Record<string,string>={image:'▣',video:'▶',audio:'♫',subtitle:'字',document:'▤',code:'{}',other:'▣'};
const assetRoles:[string,string][]=[['visual','主视觉'],['background','背景'],['overlay','叠加'],['audio','音频'],['reference','参考']];
const assetRoleLabel=(value:string)=>assetRoles.find(([id])=>id===value)?.[1]||value;
const fileName=(value:any)=>String(value||'').split('/').at(-1)||String(value||'');

function paintShape(context:CanvasRenderingContext2D,shape:Shape,alpha=1){
 const points=shape?.points||[];if(!points.length)return;
 const w=context.canvas.width,h=context.canvas.height;
 const p=points.map(point=>({x:point.x*w,y:point.y*h}));
 const a=p[0],b=p.at(-1) as {x:number;y:number};
 context.save();context.globalAlpha=alpha;context.strokeStyle='#ff3b30';context.lineWidth=w*.004;context.lineCap='round';context.lineJoin='round';context.beginPath();
 if(shape.type==='ellipse')context.ellipse((a.x+b.x)/2,(a.y+b.y)/2,Math.max(.1,Math.abs(b.x-a.x)/2),Math.max(.1,Math.abs(b.y-a.y)/2),0,0,Math.PI*2);
 else if(shape.type==='rect')context.rect(a.x,a.y,b.x-a.x,b.y-a.y);
 else if(shape.type==='arrow'){
  context.moveTo(a.x,a.y);context.lineTo(b.x,b.y);
  const theta=Math.atan2(b.y-a.y,b.x-a.x),len=w*.022;
  for(const angle of [-.5,.5]){context.moveTo(b.x,b.y);context.lineTo(b.x-len*Math.cos(theta+angle),b.y-len*Math.sin(theta+angle))}
 }else{
  context.moveTo(a.x,a.y);for(const point of p.slice(1))context.lineTo(point.x,point.y);
 }
 context.stroke();context.restore();
}

export function ReviewWorkbench({project,revision,stage,stageLabel,action,history=[],viewJobId='',onSelectRevision,viewingOld=false,approveLabel,canApprove=false,onApprove,locked=false,warnings=[]}:{
 project:any;revision:any;stage:'storyboard'|'production';action:(name:string,data?:any)=>Promise<boolean>;
 history?:any[];viewJobId?:string;onSelectRevision?:(id:string)=>void;viewingOld?:boolean;
 approveLabel:string;canApprove:boolean;onApprove:()=>void;locked:boolean;warnings?:string[];stageLabel?:string}){
 const fps=revision?.artifact?.fps||30;
 const scenes=revision?.artifact?.scenes||[];
 const totalFrames=scenes.reduce((sum:number,scene:any)=>sum+scene.durationFrames,0);
 const duration=totalFrames/fps||1;
 const [selectedIndex,setSelectedIndex]=useState(0);
 const scene=scenes[Math.min(selectedIndex,scenes.length-1)]||scenes[0];
 const sceneStart=scene.startFrame/fps,sceneEnd=(scene.startFrame+scene.durationFrames)/fps;
 const allNotes=project.review?.notes||[];
 const sceneNotes=allNotes.filter((note:any)=>note.sceneId===scene.id);
 const versions=(project.review?.versions?.[scene.id]||[]).filter((version:any)=>version.status!=='已回退');
 const currentVersionId=project.review?.currentVersions?.[scene.id]||versions.at(-1)?.id||'base';
 const fullPreviewUrl=`/media/${project.id}/${revision.jobId}?v=${encodeURIComponent(revision.previewRefreshedAt||revision.jobId||'')}`;
 const entries:any[]=[{id:'base',label:'原始',file:null,videoUrl:fullPreviewUrl,source:'全片预览'},...versions.map((version:any,index:number)=>({id:version.id,label:`v${version.version||index+1}`,file:version.file,videoUrl:mediaUrl(project.id,version.file),source:version.noteId||''}))];
 const [selectedVersion,setSelectedVersion]=useState(currentVersionId);
 const prevCurrentVersion=useRef(currentVersionId);
 const currentIndex=Math.max(0,entries.findIndex((entry:any)=>entry.id===selectedVersion));
 const currentEntry=entries[currentIndex]||entries[0];
 const previousEntry=currentIndex>0?entries[currentIndex-1]:null;
 const [split,setSplit]=useState(false),[compareOld,setCompareOld]=useState(false);
 const mainEntry=split&&previousEntry?currentEntry:(compareOld&&previousEntry?previousEntry:currentEntry);
 const sideEntry=split&&previousEntry?previousEntry:null;
 const isKeyframeEntry=(entry:any)=>entry?.id==='base'&&stage==='storyboard'&&selectedIndex>0;
 const mainIsKeyframe=isKeyframeEntry(mainEntry);
 const [masterDuration,setMasterDuration]=useState(0);
 // Storyboard previews may only cover the first shot. When a later shot has its
 // own repair clip and the hidden full-film master cannot reach that shot, let
 // the visible per-shot clip drive playback instead of the master clock.
 const masterCoversScene=masterDuration>0&&masterDuration+0.05>=sceneEnd;
 const clipClock=Boolean(mainEntry&&mainEntry.id!=='base'&&mainEntry.file&&!mainIsKeyframe&&!masterCoversScene);
 const [playing,setPlaying]=useState(false),[currentTime,setCurrentTime]=useState(0),[loopShot,setLoopShot]=useState(false),[speed,setSpeed]=useState(1);
 const [tool,setTool]=useState<Tool>('ellipse'),[strokes,setStrokes]=useState<Shape[]>([]),[drawing,setDrawing]=useState<Shape|null>(null);
 const [noteText,setNoteText]=useState(''),[globalScope,setGlobalScope]=useState(false),[assignee,setAssignee]=useState(()=>{try{return localStorage.getItem('studio-review-assignee')||'manual'}catch{return 'manual'}});
 const [filter,setFilter]=useState('all'),[reopenTarget,setReopenTarget]=useState<{kind:'shot'|'note';id:string}|null>(null),[reopenText,setReopenText]=useState('');
 const [busy,setBusy]=useState(false),[toastText,setToastText]=useState(''),[banner,setBanner]=useState(''),[mediaError,setMediaError]=useState(false),[hoverNoteId,setHoverNoteId]=useState<string|null>(null),[masterReady,setMasterReady]=useState(false);
 const [pipelineState,setPipelineState]=useState<any>(project.review?.pipeline||null),[now,setNow]=useState(Date.now());
 const [motionLibrary,setMotionLibrary]=useState<{skill:string;cards:any[];labels:Record<string,string>}|null>(null);
 const [pickerOpen,setPickerOpen]=useState(false),[pickerCard,setPickerCard]=useState<any>(null),[noteCard,setNoteCard]=useState<any>(null),[cardQuery,setCardQuery]=useState(''),[cardCategory,setCardCategory]=useState('');
 const [assetPickerOpen,setAssetPickerOpen]=useState(false),[assetQuery,setAssetQuery]=useState(''),[assetType,setAssetType]=useState(''),[noteAssets,setNoteAssets]=useState<any[]>([]),[draggingAsset,setDraggingAsset]=useState<any>(null),[dropActive,setDropActive]=useState(false);
 const screenRef=useRef<HTMLDivElement>(null),mainPaneRef=useRef<HTMLDivElement>(null),canvasRef=useRef<HTMLCanvasElement>(null);
 const masterRef=useRef<HTMLVideoElement>(null),videoRef=useRef<HTMLVideoElement>(null),sideVideoRef=useRef<HTMLVideoElement>(null);
 const noteInputRef=useRef<HTMLTextAreaElement>(null),reopenInputRef=useRef<HTMLTextAreaElement>(null);
 const toastTimer=useRef<any>(null),bannerTimer=useRef<any>(null);
 const currentTimeRef=useRef(0);currentTimeRef.current=currentTime;
 const stateRef=useRef<any>({});
 const syncRef=useRef<any>(()=>{});
 const keyHandlerRef=useRef<any>(()=>{});
 const prevVersionsKey=useRef('');
 const toast=(message:string)=>{setToastText(message);clearTimeout(toastTimer.current);toastTimer.current=setTimeout(()=>setToastText(''),3500)};

 const keyframeRevision=project.revisions?.keyframes;
 const keyframeScene=keyframeRevision?.artifact?.scenes?.find((item:any)=>item.id===scene.id)||scene;
 const keyframes=keyframeScene?.keyframes||scene.keyframes||[];
 const keyframeJobId=keyframeRevision?.jobId||revision.jobId;
 const shotStatus=(()=>{
  const scoped=allNotes.filter((note:any)=>note.sceneId===scene.id);
  if(scoped.some((note:any)=>note.status==='改中'))return '改中';
  if(scoped.some((note:any)=>note.status==='待看'))return '待看';
  if(scoped.some((note:any)=>['待处理','再改','失败'].includes(note.status)))return '待改';
  if(scoped.length&&scoped.every((note:any)=>note.status==='通过'))return '通过';
  const explicit=project.review?.shotStatus?.[scene.id]?.status;
  if(explicit==='通过'||explicit==='待改')return explicit;
  return 'none';
 })();
 const statusLabel=shotStatus==='none'?'未标记':shotStatus;
 const statusOfScene=(item:any)=>{
  const scoped=allNotes.filter((note:any)=>note.sceneId===item.id);
  if(scoped.some((note:any)=>note.status==='改中'))return '改中';
  if(scoped.some((note:any)=>note.status==='待看'))return '待看';
  if(scoped.some((note:any)=>['待处理','再改','失败'].includes(note.status)))return '待改';
  if(scoped.length&&scoped.every((note:any)=>note.status==='通过'))return '通过';
  const explicit=project.review?.shotStatus?.[item.id]?.status;
  return explicit==='通过'?'通过':explicit==='待改'?'待改':'none';
 };

 const pipeline=pipelineState||project.review?.pipeline||null;
 const pipelineShot=(sceneId:string)=>pipeline?.shots?.find((item:any)=>item.id===sceneId)||null;
 const scenePipeline=pipelineShot(scene?.id);
 const isComp=revision?.artifact?.renderEngine==='comp';
 const pipelineText=(()=>{
  const c=pipeline?.counts;if(!c)return '';
  const parts=[`镜头 ${c.total}`];
  for(const key of ['通过','待看','改中','待改'])if(c[key])parts.push(`${key} ${c[key]}`);
  if(c.stale)parts.push(`过期 ${c.stale}`);
  if(c.missing)parts.push(`缺失 ${c.missing}`);
  return parts.join(' · ');
 })();
 const noteProgress=(note:any)=>{
  if(!note?.progressStage||note.status==='通过')return '';
  const stamp=note.stageAt||note.claimedAt;
  const ago=(value:any)=>{
   const ms=Date.parse(value||'');
   if(!Number.isFinite(ms))return '';
   const minutes=Math.max(0,Math.round((now-ms)/60000));
   return minutes<1?'刚刚':`${minutes} 分钟前`;
  };
  let text=`${note.owner?`${note.owner} · `:''}${note.progressStage}${stamp?`（${ago(stamp)}）`:''}`;
  if(note.eta&&note.status==='改中'){
   const eta=Date.parse(note.eta);
   if(Number.isFinite(eta)){
    const left=Math.round((eta-now)/60000);
    text+=left>0?` · 预计还要 ${left} 分钟`:' · 已超预计时间';
   }
  }
  if(note.claimedAt&&note.doneAt){
   const spent=Math.max(1,Math.round((Date.parse(note.doneAt)-Date.parse(note.claimedAt))/60000));
   if(Number.isFinite(spent))text+=` · 共用 ${spent} 分钟`;
  }
  return text;
 };
 const noteWorking=(note:any)=>{
  const agent=['codex','claude'].includes(note?.assignee)?note.assignee:(note?.owner==='Claude'?'claude':note?.owner==='Codex'?'codex':'manual');
  return Boolean(REVIEW_AGENT_NAMES[agent])&&note?.status==='改中'&&note?.owner===REVIEW_AGENT_NAMES[agent]&&!/没做成|返修失败/.test(note?.progressStage||'');
 };
 const versionLabelFor=(sceneId:string,versionId:string)=>{
  if(versionId==='base')return '原始';
  const list=project.review?.versions?.[sceneId]||[];
  const found=list.find((version:any)=>version.id===versionId);
  const number=Number(found?.version??String(versionId).replace(/^V/i,''));
  return Number.isFinite(number)&&number>0?`v${number}`:String(versionId);
 };

 // Keep the viewed version on the latest repair version unless the user
 // explicitly pinned an older one; show a banner when a new version arrives.
 const versionsKey=`${scene.id}:${versions.map((version:any)=>version.id).join(',')}`;
 useEffect(()=>{
  const previous=prevVersionsKey.current;prevVersionsKey.current=versionsKey;
  const [previousScene,...rest]=previous.split(':');
  const previousCount=rest.join(':').split(',').filter(Boolean).length;
  if(previousScene===scene.id&&versions.length>previousCount){
   const latest=versions.at(-1),beforeLatest=versions.at(-2)?.id||'base';
   if(!versions.some((version:any)=>version.id===selectedVersion))setSelectedVersion(latest.id);
   else setSelectedVersion(current=>current==='base'||current===beforeLatest?latest.id:current);
   setBanner(`${scene.id} 已更新到 v${latest.version||versions.length}`);
   clearTimeout(bannerTimer.current);bannerTimer.current=setTimeout(()=>setBanner(''),7000);
  }else if(previousScene===scene.id&&versions.length<previousCount){
   if(selectedVersion!=='base'&&!versions.some((version:any)=>version.id===selectedVersion))setSelectedVersion(versions.at(-1)?.id||'base');
  }else if(previousScene!==scene.id){
   setSelectedVersion(currentVersionId);
  }
 },[versionsKey]);
 useEffect(()=>{
  if(prevCurrentVersion.current!==currentVersionId){prevCurrentVersion.current=currentVersionId;setSelectedVersion(currentVersionId)}
 },[currentVersionId]);

 useEffect(()=>{
  setStrokes([]);setDrawing(null);setHoverNoteId(null);setReopenTarget(null);setMediaError(false);setCompareOld(false);
  setNoteCard(null);setPickerOpen(false);setPickerCard(null);setCardQuery('');setCardCategory('');
  setAssetPickerOpen(false);setNoteAssets([]);setAssetQuery('');setAssetType('');setDraggingAsset(null);setDropActive(false);
 },[scene.id]);

 useEffect(()=>{
  let live=true;
  setMotionLibrary(null);
  api('/api/projects/'+project.id+'/motion-library').then((value:any)=>{
   if(!live)return;
   if(value?.skill&&value?.cards?.length)setMotionLibrary({skill:value.skill,cards:value.cards,labels:value.labels||{}});
  }).catch(()=>{});
  return()=>{live=false};
 },[project.id]);

 useEffect(()=>{if(project.review?.pipeline)setPipelineState(project.review.pipeline)},[project.review?.pipeline]);
 useEffect(()=>{
  let live=true;
  const load=()=>api('/api/projects/'+project.id+'/review/pipeline').then((value:any)=>{if(live)setPipelineState(value)}).catch(()=>{});
  const timer=setInterval(load,5000);
  load();
  return()=>{live=false;clearInterval(timer)};
 },[project.id,revision?.jobId,revision?.hash]);
 useEffect(()=>{
  const timer=setInterval(()=>setNow(Date.now()),30000);
  return()=>clearInterval(timer);
 },[]);


 const motionCards=motionLibrary?.cards||[];
 const cardCategories=Array.from(new Set(motionCards.map((card:any)=>card.category).filter(Boolean))) as string[];
 const filteredCards=motionCards.filter((card:any)=>{
  if(cardCategory&&card.category!==cardCategory)return false;
  const query=cardQuery.trim().toLowerCase();
  if(!query)return true;
  return `${card.name||''} ${card.id||''} ${card.category||''} ${card.description||''}`.toLowerCase().includes(query);
 });
 const motionBase=motionLibrary?`/api/motions/${encodeURIComponent(motionLibrary.skill)}/`:'';
 const cardThumb=(card:any)=>card?.thumb?`${motionBase}${encodeURIComponent(card.id)}/thumb`:'';
 const cardPreview=(card:any)=>card?.preview?`${motionBase}${encodeURIComponent(card.id)}/preview`:'';
 const sceneMotionRefs=(scene?.motionRefs||[]).map((ref:any)=>typeof ref==='string'?ref:ref?.id).filter(Boolean);
 const motionCardName=(id:string)=>motionCards.find((card:any)=>card.id===id)?.name||id;
 const manifestAssets=project.assetManifest?.assets||[];
 const userAssets=(project.assets||[]).map((asset:any,index:number)=>{
  const relativePath=String(asset.relativePath||asset.name||'');
  const manifest=manifestAssets.find((item:any)=>item.relativePath===relativePath||item.relativePath?.endsWith('/'+relativePath)||relativePath.endsWith('/'+item.relativePath));
  const ext=(relativePath.split('.').pop()||'').toLowerCase();
  const type=manifest?.type||({png:'image',jpg:'image',jpeg:'image',webp:'image',gif:'image',svg:'image',bmp:'image',mp4:'video',mov:'video',webm:'video',m4v:'video',wav:'audio',mp3:'audio',m4a:'audio',aac:'audio',ogg:'audio',srt:'subtitle',vtt:'subtitle'}[ext]||'other');
  const keyframe=manifest?.keyframes?.[0];
  const thumb=type==='image'?`/project-input/${project.id}/${index}`:type==='video'&&keyframe?`/api/projects/${project.id}/asset-frame/${encodeURIComponent(String(keyframe).split('/').at(-1)||'')}`:'';
  return {...asset,index,relativePath,type,duration:manifest?.duration,description:manifest?.description||'',thumb};
 });
 const assetTypeOptions=Array.from(new Set(userAssets.map((asset:any)=>asset.type).filter(Boolean))) as string[];
 const filteredUserAssets=userAssets.filter((asset:any)=>{
  if(assetType&&asset.type!==assetType)return false;
  const query=assetQuery.trim().toLowerCase();
  if(!query)return true;
  return `${asset.name||''} ${asset.relativePath||''} ${asset.description||''} ${asset.type||''}`.toLowerCase().includes(query);
 });
 const addNoteAsset=(asset:any)=>{
  if(!asset||locked||viewingOld)return;
  const role=asset.type==='audio'?'audio':asset.type==='image'||asset.type==='video'?'visual':'reference';
  setNoteAssets(current=>current.some(item=>item.relativePath===asset.relativePath)?current:[...current,{...asset,role,startSeconds:null,endSeconds:null}]);
 };
 const updateNoteAsset=(relativePath:string,patch:any)=>setNoteAssets(current=>current.map(item=>item.relativePath===relativePath?{...item,...patch}:item));
 const removeNoteAsset=(relativePath:string)=>setNoteAssets(current=>current.filter(item=>item.relativePath!==relativePath));
 const openPicker=()=>{
  if(!motionLibrary||locked||viewingOld)return;
  setAssetPickerOpen(false);
  setPickerCard(noteCard||motionCards.find((card:any)=>sceneMotionRefs.includes(card.id))||motionCards[0]||null);
  setCardQuery('');setCardCategory('');setPickerOpen(true);
 };
 const openAssetPicker=()=>{
  if(!userAssets.length||locked||viewingOld)return;
  setPickerOpen(false);
  setAssetQuery('');setAssetType('');setAssetPickerOpen(true);
 };
 const applyCard=(card:any)=>{
  if(!card||locked||viewingOld)return;
  setNoteCard(card);setPickerOpen(false);setPickerCard(null);setAssetPickerOpen(false);
  requestAnimationFrame(()=>noteInputRef.current?.focus());
 };
 const dropAsset=(event:React.DragEvent)=>{
  if(locked||viewingOld)return;
  event.preventDefault();setDropActive(false);
  const raw=event.dataTransfer.getData('application/x-review-asset')||event.dataTransfer.getData('text/plain');
  let relativePath=raw;
  try{const parsed=JSON.parse(raw);relativePath=parsed?.relativePath||raw}catch{}
  const asset=userAssets.find((item:any)=>item.relativePath===relativePath);
  if(asset)addNoteAsset(asset);
  setDraggingAsset(null);
 };

 const syncVideo=(video:HTMLVideoElement|null,entry:any,time:number,shouldPlay:boolean)=>{
  if(!video||!entry||isKeyframeEntry(entry))return;
  const local=entry.id==='base'?time:clamp(time-sceneStart,0,Math.max(0,(scene.durationFrames-1)/fps));
  video.playbackRate=speed;
  if(video.readyState>=1&&Math.abs(video.currentTime-local)>1/(fps*2))video.currentTime=Math.max(0,local);
  if(shouldPlay){if(video.paused)video.play().catch(()=>{})}
  else if(!video.paused)video.pause();
 };
 const syncVisible=(time?:number)=>{
  const master=masterRef.current;
  const video=videoRef.current;
  const usingClip=clipClock&&playing&&Boolean(video)&&!video!.paused;
  const t=time!==undefined?time:(usingClip?sceneStart+video!.currentTime:playing&&master&&!master.paused?master.currentTime:currentTimeRef.current);
  if(!(usingClip&&time===undefined))syncVideo(video,mainEntry,t,playing);
  if(sideEntry)syncVideo(sideVideoRef.current,sideEntry,t,playing);
 };
 syncRef.current=()=>syncVisible();

 const resizeCanvas=()=>{
  const canvas=canvasRef.current,pane=mainPaneRef.current;if(!canvas||!pane)return;
  const rect=pane.getBoundingClientRect();if(!rect.width||!rect.height)return;
  const video=videoRef.current;
  const ratio=(video?.videoWidth||revision.artifact.width||1920)/(video?.videoHeight||revision.artifact.height||1080);
  const width=Math.min(rect.width,rect.height*ratio),height=width/ratio;
  Object.assign(canvas.style,{left:(rect.width-width)/2+'px',top:(rect.height-height)/2+'px',width:width+'px',height:height+'px'});
 };
 useEffect(()=>{
  if(!mainPaneRef.current)return;
  const observer=new ResizeObserver(()=>resizeCanvas());observer.observe(mainPaneRef.current);
  return()=>observer.disconnect();
 },[mainIsKeyframe,split]);
 useEffect(()=>{setMasterDuration(0);setMasterReady(false)},[fullPreviewUrl]);

 stateRef.current={playing,loopShot,scenes,fps,duration,selectedIndex,clipClock};
 useEffect(()=>{
  let raf=0,last=0;
  const step=(now:number)=>{
   const master=masterRef.current,video=videoRef.current,s=stateRef.current;
   const sc=s.scenes[s.selectedIndex];
   const start=sc?sc.startFrame/s.fps:0,end=sc?(sc.startFrame+sc.durationFrames)/s.fps:s.duration;
   if(s.playing&&s.clipClock&&video&&!video.paused){
    let local=video.currentTime;const maxLocal=Math.max(0,(end-start)-1/s.fps);
    if(s.loopShot&&local>=maxLocal-1/(s.fps*2)){video.currentTime=0;local=0}
    else if(!s.loopShot&&local>=maxLocal-1/(s.fps*2)){video.pause();setPlaying(false)}
    if(now-last>33){last=now;setCurrentTime(start+clamp(local,0,maxLocal))}
   }else if(master&&s.playing&&!master.paused){
    let t=master.currentTime;
    if(sc&&s.loopShot&&t>=end-1/(s.fps*2)){master.currentTime=start;t=start}
    if(t>=s.duration-1/(s.fps*2)){master.pause();setPlaying(false)}
    const nextIndex=s.scenes.findIndex((item:any)=>t>=item.startFrame/s.fps&&t<(item.startFrame+item.durationFrames)/s.fps);
    if(nextIndex>=0&&nextIndex!==s.selectedIndex)setSelectedIndex(nextIndex);
    if(now-last>33){last=now;setCurrentTime(master.currentTime)}
   }
   syncRef.current?.();
   raf=requestAnimationFrame(step);
  };
  raf=requestAnimationFrame(step);return()=>cancelAnimationFrame(raf);
 },[]);

 const goToTime=(time:number,{keepHover=false}:{keepHover?:boolean}={})=>{
  const clamped=clamp(time,0,duration-1/fps);
  const index=scenes.findIndex((item:any)=>clamped>=item.startFrame/fps&&clamped<(item.startFrame+item.durationFrames)/fps);
  const targetIndex=index>=0?index:scenes.length-1;
  const targetScene=scenes[targetIndex];
  const master=masterRef.current;
  if(stage==='storyboard'&&targetIndex>0){master?.pause();setPlaying(false)}
  if(master){
   const max=Number.isFinite(master.duration)&&master.duration>0?Math.max(0,master.duration-1/fps):clamped;
   master.currentTime=Math.min(clamped,max);
   if(!playing)master.pause();
  }
  setCurrentTime(clamped);
  if(targetIndex!==selectedIndex)setSelectedIndex(targetIndex);
  setStrokes([]);setDrawing(null);if(!keepHover)setHoverNoteId(null);
  syncVisible(clamped);
  // After a scene switch the visible entry is re-evaluated on the next render.
  requestAnimationFrame(()=>{syncVisible();resizeCanvas()});
  return targetScene;
 };
 const togglePlay=async()=>{
  const master=masterRef.current;if(!master)return;
  if(playing){master.pause();videoRef.current?.pause();sideVideoRef.current?.pause();setPlaying(false);syncVisible();return}
  if(mainIsKeyframe){toast('此镜只有关键帧，暂无动画样片');return}
  if(clipClock){
   const video=videoRef.current;
   if(!video||video.readyState<2){toast('当前镜头片段尚未载入');return}
   try{
    const maxLocal=Math.max(0,(scene.durationFrames-1)/fps);
    const local=clamp(currentTime-sceneStart,0,maxLocal);
    if(Math.abs(video.currentTime-local)>1/fps)video.currentTime=local;
    video.playbackRate=speed;await video.play();
    master.pause();setPlaying(true);
   }catch(e:any){toast(e.message||'播放失败')}
   return;
  }
  if(mediaError||!masterReady){toast('预览视频尚未生成或无法载入');return}
  try{
   if(Math.abs(master.currentTime-clamp(currentTime,0,duration-1/fps))>1/fps)master.currentTime=clamp(currentTime,0,Math.max(0,(master.duration||duration)-1/fps));
   master.playbackRate=speed;await master.play();setPlaying(true);syncVisible();
  }catch(e:any){toast(e.message||'播放失败')}
 };
 const pause=()=>{const master=masterRef.current;if(master&&!master.paused)master.pause();if(videoRef.current&&!videoRef.current.paused)videoRef.current.pause();if(sideVideoRef.current&&!sideVideoRef.current.paused)sideVideoRef.current.pause();setPlaying(false);syncVisible()};
 const frameStep=(delta:number)=>{pause();goToTime((Math.round(currentTime*fps)+delta)/fps)};
 const changeShot=(delta:number)=>{pause();const index=clamp(selectedIndex+delta,0,scenes.length-1);goToTime(scenes[index].startFrame/fps)};
 const seekFromTimeline=(event:React.PointerEvent<HTMLDivElement>)=>{
  const rect=event.currentTarget.getBoundingClientRect();if(!rect.width)return;
  goToTime(clamp((event.clientX-rect.left)/rect.width,0,1)*duration);
 };
 const timelineDrag=useRef(false);
 const timelineDown=(event:React.PointerEvent<HTMLDivElement>)=>{
  timelineDrag.current=true;event.currentTarget.setPointerCapture(event.pointerId);seekFromTimeline(event);
 };
 const timelineMove=(event:React.PointerEvent<HTMLDivElement>)=>{if(timelineDrag.current)seekFromTimeline(event)};
 const timelineUp=(event:React.PointerEvent<HTMLDivElement>)=>{timelineDrag.current=false;if(event.currentTarget.hasPointerCapture(event.pointerId))event.currentTarget.releasePointerCapture(event.pointerId)};
 const toggleLoop=()=>setLoopShot(value=>!value);
 const toggleCompare=()=>{if(!previousEntry)return;setCompareOld(value=>!value);requestAnimationFrame(()=>{syncVisible();resizeCanvas()})};
 const toggleSplit=()=>{if(!previousEntry)return;setSplit(value=>!value);requestAnimationFrame(()=>{syncVisible();resizeCanvas()})};
 const changeSpeed=(value:number)=>{setSpeed(value);if(masterRef.current)masterRef.current.playbackRate=value;if(videoRef.current)videoRef.current.playbackRate=value;if(sideVideoRef.current)sideVideoRef.current.playbackRate=value};

 // Annotation canvas, aligned to the contained video picture.
 const draw=()=>{
  const canvas=canvasRef.current;if(!canvas)return;const context=canvas.getContext('2d');if(!context)return;
  context.clearRect(0,0,canvas.width,canvas.height);
  if(!playing){
   const nearby=hoverNoteId?allNotes.find((note:any)=>note.id===hoverNoteId):allNotes.find((note:any)=>note.sceneId===scene.id&&Math.abs((note.timeSeconds||0)-currentTime)<=.5);
   if(nearby&&nearby.sceneId===scene.id&&(nearby.id===hoverNoteId||Math.abs((nearby.timeSeconds||0)-currentTime)<=.5))for(const shape of nearby.shapes||[])paintShape(context,shape,.38);
  }
  for(const shape of strokes)paintShape(context,shape);
  if(drawing)paintShape(context,drawing);
 };
 useEffect(()=>{draw()},[strokes,drawing,playing,currentTime,hoverNoteId,allNotes.length,scene.id,mainIsKeyframe]);
 useEffect(()=>{resizeCanvas();syncVisible()},[selectedVersion,selectedIndex,split,compareOld,scene.id]);
 const point=(event:React.PointerEvent<HTMLCanvasElement>)=>{
  const rect=event.currentTarget.getBoundingClientRect();
  return {x:clamp((event.clientX-rect.left)/rect.width,0,1),y:clamp((event.clientY-rect.top)/rect.height,0,1)};
 };
 const onCanvasDown=(event:React.PointerEvent<HTMLCanvasElement>)=>{
  if(!scene||busy||locked||viewingOld||mainIsKeyframe)return;
  pause();event.currentTarget.setPointerCapture(event.pointerId);
  const at=point(event);setDrawing({type:tool,points:[at,at]});event.preventDefault();
 };
 const onCanvasMove=(event:React.PointerEvent<HTMLCanvasElement>)=>{
  if(!drawing)return;const at=point(event);
  if(drawing.type==='pen')setDrawing({...drawing,points:[...drawing.points,at]});
  else setDrawing({...drawing,points:[drawing.points[0],at]});
 };
 const onCanvasUp=(event:React.PointerEvent<HTMLCanvasElement>)=>{
  if(drawing){if(drawing.points.length>1||drawing.type==='pen')setStrokes(current=>[...current,drawing]);setDrawing(null);noteInputRef.current?.focus()}
  if(event.currentTarget.hasPointerCapture(event.pointerId))event.currentTarget.releasePointerCapture(event.pointerId);
 };
 const undo=()=>setStrokes(current=>current.slice(0,-1));
 const clear=()=>{setStrokes([]);setDrawing(null);setHoverNoteId(null)};

 const runAction=async(name:string,data:any,message?:string)=>{
  if(busy)return false;
  setBusy(true);
  try{const ok=await action(name,data);if(!ok)throw Error('操作失败');if(message)toast(message);return true}
  catch(e:any){toast(e.message)}finally{setBusy(false)}
  return false;
 };
 const switchVersion=async(versionId:string)=>{
  const ok=await runAction(`review/versions/${encodeURIComponent(scene.id)}/${encodeURIComponent(versionId)}/current`,{},`已切换到 ${versionLabelFor(scene.id,versionId)}${versionId==='base'?'版本':''}`);
  if(ok)setSelectedVersion(versionId);
  return ok;
 };
 const sendNote=async()=>{
  if(busy||locked||viewingOld)return;
  if(!noteText.trim()&&!strokes.length&&!noteCard&&!noteAssets.length){toast('请写下意见、画圈注、选择动效卡或素材');return}
  pause();setBusy(true);
  const card=noteCard,selectedAssets=noteAssets;
  try{
   let markedImage:any=null,frameImage:any=null;const video=videoRef.current;
   if(video&&!mainIsKeyframe&&video.readyState>=2&&video.videoWidth){
    const out=document.createElement('canvas');out.width=video.videoWidth;out.height=video.videoHeight;
    const context=out.getContext('2d');
    if(context){context.drawImage(video,0,0,out.width,out.height);frameImage=out.toDataURL('image/png');for(const shape of strokes)paintShape(context,shape);markedImage=out.toDataURL('image/png')}
   }
   const time=currentTime;
   const fallbackParts=[];
   if(card)fallbackParts.push(`套用动效卡「${card.name||card.id}」`);
   if(selectedAssets.length)fallbackParts.push(`使用素材：${selectedAssets.map((asset:any)=>asset.name||fileName(asset.relativePath)).join('、')}`);
   const text=noteText.trim()||fallbackParts.join('；');
   const assignedAgent=['codex','claude'].includes(assignee)?assignee:'manual';
   const ok=await action('review/notes',{stage,sceneId:scene.id,text,timeSeconds:time,frame:Math.round(time*fps),markedImage,frameImage,shapes:strokes,scope:globalScope?'global':'shot',assignee:assignedAgent,dispatch:assignedAgent!=='manual',motionCard:card?{skill:motionLibrary?.skill||card.skill||'',id:card.id,name:card.name}:null,assets:selectedAssets.map((asset:any)=>({relativePath:asset.relativePath,role:asset.role,startSeconds:asset.startSeconds,endSeconds:asset.endSeconds}))});
   if(!ok)throw Error('发送审片意见失败');
   setNoteText('');setStrokes([]);setDrawing(null);setNoteCard(null);setPickerOpen(false);setPickerCard(null);
   setNoteAssets([]);setAssetPickerOpen(false);setDraggingAsset(null);setDropActive(false);
   const sentParts=[];
   if(card)sentParts.push(`动效卡「${card.name||card.id}」`);
   if(selectedAssets.length)sentParts.push(`${selectedAssets.length} 个素材`);
   const assigneeLabel=REVIEW_AGENT_NAMES[assignedAgent];
   toast(sentParts.length?`已发送${sentParts.join(' + ')}${assigneeLabel?` · 交给 ${assigneeLabel}`:''}`:'已发送审片意见'+(assigneeLabel?` · 交给 ${assigneeLabel}`:''));
  }catch(e:any){toast(e.message)}finally{setBusy(false)}
 };
 const respondNote=async(note:any,actionName:'approve'|'reopen',text='')=>{
  await runAction(`review/notes/${note.id}/respond`,{action:actionName,text},actionName==='approve'?`${note.id} 已通过`:'已标记再改');
  if(actionName==='reopen'){setReopenTarget(null);setReopenText('')}
 };
 const dispatchNote=async(note:any,agent:string='codex')=>{await runAction(`review/notes/${note.id}/dispatch`,{agent},`${note.id} 已交给 ${REVIEW_AGENT_NAMES[agent]||agent}`)};
 const approveShot=async()=>{await runAction(`review/shots/${scene.id}/status`,{stage,status:'通过'},`镜头 ${scene.id} 已通过`)};
 const startReopen=(target:{kind:'shot'|'note';id:string})=>{pause();setReopenTarget(target);setReopenText('');requestAnimationFrame(()=>reopenInputRef.current?.focus())};
 const submitReopen=async()=>{
  const text=reopenText.trim();if(!text){toast('请写补充要求');return}
  if(!reopenTarget)return;
  const ok=reopenTarget.kind==='note'
   ?await runAction(`review/notes/${reopenTarget.id}/respond`,{action:'reopen',text,autoDispatch:true},'已补充再改要求')
   :await runAction(`review/shots/${scene.id}/status`,{stage,status:'再改',text,timeSeconds:currentTime,frame:Math.round(currentTime*fps),assignee:['codex','claude'].includes(assignee)?assignee:'manual',autoDispatch:true},'已补充再改要求');
  if(ok){setReopenTarget(null);setReopenText('')}
 };
 const jumpToNote=(note:any)=>{
  pause();goToTime(note.timeSeconds||0,{keepHover:true});setHoverNoteId(note.id);screenRef.current?.focus();
  requestAnimationFrame(()=>{draw()});
 };

 const visibleNotes=allNotes.filter((note:any)=>filter==='all'||(filter==='open'?note.status!=='通过':note.status==='待看')).slice().sort((a:any,b:any)=>(a.timeSeconds||0)-(b.timeSeconds||0));

 // NMT-style shortcuts.
 keyHandlerRef.current=(event:KeyboardEvent)=>{
  if(locked||event.defaultPrevented||document.querySelector('[aria-modal="true"]'))return;
  const target=event.target as HTMLElement|null;
  if(target&&target!==document.body&&!target.closest('.nmt-review'))return;
  const isInput=Boolean(target?.matches?.('input,textarea,select,[contenteditable=true]'));
  if(event.key==='Escape'){if(pickerOpen){setPickerOpen(false);return}if(assetPickerOpen){setAssetPickerOpen(false);return}clear();(document.activeElement as HTMLElement|null)?.blur?.();screenRef.current?.focus();return}
  if(isInput||event.ctrlKey||event.metaKey||event.altKey)return;
  const key=event.key.toLowerCase();
  if([' ','arrowleft','arrowright','arrowup','arrowdown','l','c','1','2','3','4','z'].includes(key))event.preventDefault();
  if(key===' ')void togglePlay();
  else if(key==='arrowleft'||key==='arrowright')frameStep((key==='arrowleft'?-1:1)*(event.shiftKey?30:1));
  else if(key==='arrowup')changeShot(-1);
  else if(key==='arrowdown')changeShot(1);
  else if(key==='l')toggleLoop();
  else if(key==='c')toggleCompare();
  else if(['1','2','3','4'].includes(key))setTool((['ellipse','arrow','rect','pen'] as Tool[])[Number(key)-1]);
  else if(key==='z')undo();
 };
 useEffect(()=>{
  const listener=(event:KeyboardEvent)=>keyHandlerRef.current(event);
  window.addEventListener('keydown',listener);
  return()=>window.removeEventListener('keydown',listener);
 },[]);
 useEffect(()=>()=>{clearTimeout(toastTimer.current);clearTimeout(bannerTimer.current)},[]);

 const videoBadge=(entry:any)=>`${scene.id} · ${entry?.id==='base'?'原始版本':entry?.label||''}${compareOld&&!split&&entry?.id!==currentEntry?.id?' 上一版':''}`;
 const renderPaneVisual=(entry:any,ref:React.RefObject<HTMLVideoElement|null>,isMain:boolean)=>{
  if(isKeyframeEntry(entry)){
   return <div className="nmt-keyframes">{keyframes.length?keyframes.map((item:any,index:number)=><figure key={index}><a href={`/design-keyframe/${project.id}/${keyframeJobId}/${encodeURIComponent(scene.id)}/${index}`} target="_blank" rel="noreferrer"><img src={`/design-keyframe/${project.id}/${keyframeJobId}/${encodeURIComponent(scene.id)}/${index}`} alt={`${scene.id} 关键帧 ${index+1}`}/></a><figcaption>{typeof item==='string'?item.split('/').at(-1):item?.label||`关键帧 ${index+1}`}</figcaption></figure>):<div className="nmt-placeholder">{scene.id} 暂无关键帧</div>}</div>;
  }
  return <video key={`${entry?.id}:${entry?.videoUrl}`} ref={ref} src={entry?.videoUrl} muted playsInline preload="auto"
   onLoadedMetadata={()=>{resizeCanvas();syncVisible()}}
   onError={()=>{if(isMain)setMediaError(true)}}
   onEnded={()=>{if(isMain)setPlaying(false)}}/>;
 };

 const activeNotes=sceneNotes;
 const showReopenForm=Boolean(reopenTarget);
 const lockedNow=locked||viewingOld;

 return <div className="nmt-review">
  <div className="nmt-top">
   <strong>审片台</strong>
   <span className="nmt-stage">{stageLabel||(stage==='storyboard'?'分镜与首镜样片':'成片审片')}</span>
   <span className="nmt-rev-meta">{scenes.length} 镜 · {fmt(duration)} · {stage==='storyboard'?'首镜样片 + 关键帧':'完整动画'}</span>
   {pipelineText&&<span className={`nmt-pipeline ${pipeline?.counts?.stale||pipeline?.counts?.missing?'warn':''}`} title="按盘上片段与源码实时推导">{pipelineText}</span>}
   {history.length>0&&<select className="nmt-rev" aria-label="查看返修版本" value={viewingOld?viewJobId:''} onChange={event=>onSelectRevision?.(event.target.value)}><option value="">当前版本 · {revision.hash?.slice(0,8)}</option>{history.map((entry:any,index:number)=><option key={entry.revision.jobId} value={entry.revision.jobId}>历史版本 {index+1} · {entry.revision.hash.slice(0,8)}</option>)}</select>}
   <span className="nmt-banner" role="status">{banner}</span>
   <span className="nmt-hint">空格播放 · ← → 逐帧 · ↑ ↓ 换镜 · C 对比</span>
   {viewingOld?<span className="nmt-viewing-old">正在查看历史版本</span>:null}
   {onApprove?<button className="nmt-release" disabled={!canApprove||lockedNow||busy} onClick={onApprove}>{approveLabel}</button>:null}
  </div>
  {warnings.length>0&&<div className="nmt-warnings"><strong>审核提示（{warnings.length}）</strong><ul>{warnings.map((warning:string,index:number)=><li key={index}>{warning}</li>)}</ul></div>}
  {project.template?.style?.styleId&&<div className="nmt-style-ref"><img src={`/api/style-libraries/${encodeURIComponent(project.template.style.library)}/styles/${encodeURIComponent(project.template.style.styleId)}/poster`} alt={project.template.style.nameCn||project.template.style.name}/><div><strong>整片风格参考：{project.template.style.nameCn||project.template.style.name}{project.template.style.nameCn&&project.template.style.name?' · '+project.template.style.name:''}</strong><p className="muted">{project.template.style.libraryTitle||project.template.style.library} · 样片《{project.template.style.filmCn||project.template.style.film||'—'}》 · 左图是该风格样片的静帧，请对照审片画面检查材质、配色、字体与运动是否一致。</p></div></div>}
  <div className="nmt-main">
   <section className="nmt-workspace">
    <div id="nmt-screen" ref={screenRef} tabIndex={0} aria-label="审片画面，按空格播放或暂停" className={`nmt-screen ${split&&previousEntry?'nmt-split':''}`}>
     <div className="nmt-pane" ref={mainPaneRef}>
      {renderPaneVisual(mainEntry,videoRef,true)}
      {!mainIsKeyframe&&<canvas ref={canvasRef} width={1920} height={1080} className="nmt-annotation" onPointerDown={onCanvasDown} onPointerMove={onCanvasMove} onPointerUp={onCanvasUp} onPointerCancel={()=>setDrawing(null)}/>}
      <span className="nmt-badge">{videoBadge(mainEntry)}</span>
      {mediaError&&!mainIsKeyframe&&<div className="nmt-media-error">这一版暂无可用视频预览{revision.previewStale?'（全片预览尚未重新合成）':''}；可切到最新镜头版本，或等待后台渲染完成。</div>}
     </div>
     {split&&previousEntry&&<div className="nmt-pane">
      {renderPaneVisual(sideEntry,sideVideoRef,false)}
      <span className="nmt-badge">{videoBadge(sideEntry)}</span>
     </div>}
     {!masterReady&&!mediaError&&<div className="nmt-loading">载入片段…</div>}
    </div>
    <video ref={masterRef} className="nmt-master" src={fullPreviewUrl} preload="auto" playsInline
     onLoadedMetadata={event=>{setMasterReady(true);setMediaError(false);const master=event.currentTarget;setMasterDuration(Number.isFinite(master.duration)?master.duration:0);master.currentTime=clamp(currentTime,0,Math.max(0,(master.duration||duration)-1/fps));syncVisible();resizeCanvas()}}
     onError={()=>{setMediaError(true);setMasterReady(false);setMasterDuration(0)}}
     onEnded={()=>{setPlaying(false);syncVisible()}}/>
    <div className="nmt-transport">
     <button onClick={()=>void togglePlay()} disabled={lockedNow||mainIsKeyframe}>{playing?'暂停':'播放'}</button>
     <output className="nmt-clock">{fmt(currentTime)} / {fmt(duration)}</output>
     <button aria-pressed={loopShot} className={loopShot?'selected':''} onClick={toggleLoop}>L 循环当前镜</button>
     <span className="nmt-speeds">{SPEEDS.map(value=><button key={value} className={speed===value?'selected':''} onClick={()=>changeSpeed(value)}>{value}×</button>)}</span>
     <button disabled={!previousEntry||lockedNow} className={compareOld?'selected':''} onClick={toggleCompare}>C {compareOld?'当前版':'上一版'}</button>
     <button disabled={!previousEntry||lockedNow} className={split?'selected':''} onClick={toggleSplit}>并排</button>
    </div>
    <div id="nmt-timeline" className="nmt-timeline" tabIndex={0} aria-label="全片时间轴" onPointerDown={timelineDown} onPointerMove={timelineMove} onPointerUp={timelineUp} onPointerCancel={()=>{timelineDrag.current=false}}>
     <div className="nmt-chapters">{scenes.map((item:any,index:number)=><span key={item.id} className="nmt-chapter" style={{left:`${(item.startFrame/totalFrames)*100}%`}}>{item.id}</span>)}</div>
     <div className="nmt-segments">{scenes.map((item:any,index:number)=>{
      const status=statusOfScene(item),vers=project.review?.versions?.[item.id]||[];
      const shownVersion=project.review?.currentVersions?.[item.id]||vers.at(-1)?.id;
      const ps=pipelineShot(item.id);
      return <div key={item.id} className={`nmt-segment ${index===selectedIndex?'active':''} ${ps?.stale||ps?.missing?'stale':''}`} data-status={status} style={{width:`${(item.durationFrames/totalFrames)*100}%`}} title={`${item.id}  ${fmt(item.startFrame/fps)} ~ ${fmt((item.startFrame+item.durationFrames)/fps)}${ps?.stale?`\n⚠ 源码已改，当前 ${versionLabelFor(item.id,ps.current)} 可能过期，需重渲`:''}${ps?.missing?'\n⚠ 当前片段文件缺失':''}\n${item.narration||''}`}>{vers.length>0&&<small>{versionLabelFor(item.id,shownVersion)}</small>}</div>;
     })}</div>
     <div className="nmt-playhead" style={{left:`${(currentTime/duration)*100}%`}}/>
    </div>
    <div className="nmt-legend"><span data-status="none">未标记</span><span data-status="待改">待改</span><span data-status="改中">改中</span><span data-status="待看">待看</span><span data-status="通过">通过</span></div>
    <div className="nmt-tools" aria-label="圈注工具">
     {TOOLS.map(([value,label])=><button key={value} data-tool={value} className={tool===value?'selected':''} onClick={()=>setTool(value)}>{label}</button>)}
     <button onClick={undo}>Z 撤销</button>
     <button onClick={clear}>清空</button>
     <span className="nmt-tools-right">
      {userAssets.length>0&&<button type="button" className={`nmt-asset-toggle ${noteAssets.length?'selected':''}`} disabled={lockedNow} aria-expanded={assetPickerOpen} title="从项目素材选择或拖入意见框，要求这一镜使用这些素材" onClick={()=>{if(assetPickerOpen)setAssetPickerOpen(false);else openAssetPicker()}}>▤ 素材<em>{noteAssets.length?`已选 ${noteAssets.length}`:userAssets.length}</em></button>}
      {motionLibrary&&motionCards.length>0&&<button type="button" className={`nmt-motion-toggle ${noteCard?'selected':''}`} disabled={lockedNow} aria-expanded={pickerOpen} title={motionLibrary.labels?.cardTitle||'从当前 Skill 选择动效卡'} onClick={()=>{if(pickerOpen)setPickerOpen(false);else openPicker()}}>✦ 动效卡<em>{noteCard?'已选':motionCards.length}</em></button>}
      <label className="nmt-global"><input type="checkbox" checked={globalScope} onChange={event=>setGlobalScope(event.target.checked)}/>全片同类都改</label>
      <label className="nmt-assignee">交给 <select value={assignee} onChange={event=>{setAssignee(event.target.value);try{localStorage.setItem('studio-review-assignee',event.target.value)}catch{}}}><option value="manual">手动</option><option value="codex">Codex</option><option value="claude">Claude</option></select></label>
     </span>
    </div>
    {pickerOpen&&motionLibrary&&<div className="nmt-card-picker">
     <div className="nmt-card-picker-head">
      <div className="nmt-card-picker-title"><strong>{motionLibrary.labels?.cardTitle||'套用动效卡'}</strong><small>{motionLibrary.skill} · {motionCards.length} 张</small></div>
      <input className="nmt-card-search" value={cardQuery} onChange={event=>setCardQuery(event.target.value)} placeholder="搜索名称、分类或效果" aria-label="搜索动效卡"/>
      <select aria-label="动效卡分类" value={cardCategory} onChange={event=>setCardCategory(event.target.value)}><option value="">全部分类</option>{cardCategories.map(category=><option key={category} value={category}>{category}</option>)}</select>
      <button type="button" onClick={()=>setPickerOpen(false)}>收起</button>
     </div>
     <div className="nmt-card-picker-body">
      <div className="nmt-card-grid">
       {filteredCards.length===0&&<p className="nmt-hint-line">没有匹配的动效卡</p>}
       {filteredCards.map((card:any)=>{
        const applied=sceneMotionRefs.includes(card.id);
        return <button type="button" key={card.id} className={`nmt-card ${pickerCard?.id===card.id?'selected':''}`} title={card.description||card.name} onClick={()=>setPickerCard(card)} onDoubleClick={()=>applyCard(card)}>
         <span className="nmt-card-thumb">{card.thumb?<img loading="lazy" src={cardThumb(card)} alt={card.name||card.id}/>:<span>{card.category||'动效'}</span>}{applied&&<i>已用</i>}</span>
         <strong>{card.name||card.id}</strong>
         <small>{card.category||card.id}</small>
        </button>;
       })}
      </div>
      <div className="nmt-card-detail">
       {pickerCard?<>
        <div className="nmt-card-preview">{pickerCard.preview?(pickerCard.previewKind==='html'?<iframe sandbox="allow-scripts" loading="lazy" title={`${pickerCard.name||pickerCard.id} 演示`} src={cardPreview(pickerCard)}/>:<img loading="lazy" src={cardPreview(pickerCard)} alt={`${pickerCard.name||pickerCard.id} 预览`}/>):<div className="nmt-card-no-preview">暂无演示预览</div>}</div>
        <strong className="nmt-card-detail-name">{pickerCard.name||pickerCard.id}</strong>
        <p className="nmt-card-detail-desc">{pickerCard.description||'暂无说明'}</p>
        <div className="nmt-card-tags">{[...(pickerCard.category?[pickerCard.category]:[]),...(pickerCard.inputs||[])].slice(0,6).map((tag:any,index:number)=><span key={index}>{String(tag)}</span>)}</div>
        <button type="button" className="nmt-card-apply" disabled={lockedNow} onClick={()=>applyCard(pickerCard)}>{sceneMotionRefs.includes(pickerCard.id)?'重新套用此卡':'套用到当前镜'}</button>
       </>:<p className="nmt-hint-line">选择一张卡片查看演示与说明</p>}
      </div>
     </div>
    </div>}
    <div className={`nmt-composer ${dropActive?'nmt-drop-active':''}`}
     onDragOver={event=>{if(lockedNow||!Array.from(event.dataTransfer.types).includes('application/x-review-asset'))return;event.preventDefault();event.dataTransfer.dropEffect='copy';setDropActive(true)}}
     onDragLeave={event=>{if(!event.currentTarget.contains(event.relatedTarget as Node))setDropActive(false)}}
     onDrop={dropAsset}>
     {assetPickerOpen&&<div className="nmt-asset-popover">
      <div className="nmt-card-picker-head">
       <div className="nmt-card-picker-title"><strong>项目素材</strong><small>初始上传与补充素材 · {userAssets.length} 个</small></div>
       <input className="nmt-card-search" value={assetQuery} onChange={event=>setAssetQuery(event.target.value)} placeholder="搜索文件名、路径或说明" aria-label="搜索素材"/>
       <select aria-label="素材类型" value={assetType} onChange={event=>setAssetType(event.target.value)}><option value="">全部类型</option>{assetTypeOptions.map(type=><option key={type} value={type}>{assetTypeLabels[type]||type}</option>)}</select>
       <button type="button" onClick={()=>setAssetPickerOpen(false)}>收起</button>
      </div>
      <p className="nmt-asset-picker-tip">拖动素材到下方意见框，或点击卡片加入本条意见；发送后 Agent 会在当前镜真实使用这些素材。</p>
      <div className="nmt-asset-grid">
       {filteredUserAssets.length===0&&<p className="nmt-hint-line">没有匹配的素材</p>}
       {filteredUserAssets.map((asset:any)=>{
        const chosen=noteAssets.some(item=>item.relativePath===asset.relativePath);
        return <div key={asset.relativePath} role="button" tabIndex={0} draggable={!lockedNow} className={`nmt-asset ${chosen?'selected':''}`} title={asset.description||asset.relativePath}
         onClick={()=>{if(chosen)removeNoteAsset(asset.relativePath);else addNoteAsset(asset)}}
         onKeyDown={event=>{if(event.key==='Enter'||event.key===' '){event.preventDefault();if(chosen)removeNoteAsset(asset.relativePath);else addNoteAsset(asset)}}}
         onDragStart={event=>{if(lockedNow){event.preventDefault();return}event.dataTransfer.setData('application/x-review-asset',JSON.stringify({relativePath:asset.relativePath}));event.dataTransfer.setData('text/plain',asset.relativePath);event.dataTransfer.effectAllowed='copy';setDraggingAsset(asset)}}
         onDragEnd={()=>{setDraggingAsset(null);setDropActive(false)}}>
         <span className="nmt-asset-thumb">{asset.thumb?<img loading="lazy" src={asset.thumb} alt=""/>:<span>{assetTypeIcons[asset.type]||'▣'}</span>}{chosen&&<i>已选</i>}</span>
         <strong>{asset.name||fileName(asset.relativePath)}</strong>
         <small>{assetTypeLabels[asset.type]||asset.type||'文件'}{asset.duration?` · ${Number(asset.duration).toFixed(1)}s`:''}</small>
        </div>;
       })}
      </div>
     </div>}
     {dropActive&&<div className="nmt-drop-hint"><strong>松开以附加素材</strong><small>{draggingAsset?.name||fileName(draggingAsset?.relativePath)||'从素材库拖入'}</small></div>}
     {noteCard&&<div className="nmt-card-attachment">
      <span className="nmt-card-attachment-thumb">{noteCard.thumb?<img src={cardThumb(noteCard)} alt=""/>:'✦'}</span>
      <div><small>将套用动效卡</small><strong>{noteCard.name||noteCard.id}{noteCard.category?` · ${noteCard.category}`:''}</strong></div>
      <button type="button" disabled={lockedNow} onClick={()=>openPicker()}>更换</button>
      <button type="button" disabled={lockedNow} onClick={()=>setNoteCard(null)}>移除</button>
     </div>}
     {noteAssets.length>0&&<div className="nmt-asset-attachments">
      <span className="nmt-attachment-label">将使用素材 {noteAssets.length}</span>
      {noteAssets.map((asset:any)=><div key={asset.relativePath} className="nmt-asset-chip" title={asset.relativePath}>
       <b>{asset.thumb?<img src={asset.thumb} alt=""/>:(assetTypeIcons[asset.type]||'▤')}</b>
       <div className="nmt-asset-chip-main">
        <span>{asset.name||fileName(asset.relativePath)}</span>
        <div className="nmt-asset-chip-meta">
         <select aria-label={`素材用途 ${asset.name||fileName(asset.relativePath)}`} value={asset.role||'visual'} disabled={lockedNow} onChange={event=>updateNoteAsset(asset.relativePath,{role:event.target.value})}>{assetRoles.map(([id,label])=><option key={id} value={id}>{label}</option>)}</select>
         {(asset.type==='video'||asset.type==='audio')&&<>
          <input type="number" min={0} step={0.1} placeholder="起s" aria-label="片段开始秒" value={asset.startSeconds??''} disabled={lockedNow} onChange={event=>updateNoteAsset(asset.relativePath,{startSeconds:event.target.value===''?null:Number(event.target.value)})}/>
          <input type="number" min={0} step={0.1} placeholder="止s" aria-label="片段结束秒" value={asset.endSeconds??''} disabled={lockedNow} onChange={event=>updateNoteAsset(asset.relativePath,{endSeconds:event.target.value===''?null:Number(event.target.value)})}/>
         </>}
        </div>
       </div>
       <button type="button" aria-label={`移除素材 ${asset.name||asset.relativePath}`} disabled={lockedNow} onClick={()=>removeNoteAsset(asset.relativePath)}>✕</button>
      </div>)}
     </div>}
     <form className="nmt-note-form" onSubmit={event=>{event.preventDefault();void sendNote()}}>
      <textarea ref={noteInputRef} rows={3} value={noteText} onChange={event=>setNoteText(event.target.value)} placeholder={noteCard||noteAssets.length?'补充要求（可选）：例：把素材放到开头两秒，保留标题动效…':'写下修改要求，回车发送，Shift+回车换行'} aria-label="修改意见" disabled={lockedNow} onKeyDown={event=>{if(event.key==='Enter'&&!event.shiftKey&&!(event.nativeEvent as any).isComposing){event.preventDefault();void sendNote()}}}/>
      <button type="submit" disabled={busy||lockedNow}>{busy?'发送中…':noteCard?'套用并发送 ↵':noteAssets.length?'带素材发送 ↵':'发送意见 ↵'}</button>
     </form>
     <p className="nmt-hint-line">在画面上按下即可暂停圈注；可附加素材和动效卡让 Agent 套用到当前镜。意见发送后保持暂停，按空格继续。{lockedNow?' 当前任务进行中或正在查看历史版本，暂不可提交。':''}</p>
    </div>
   </section>
   <div className="nmt-side">
    <section className="nmt-shot-info">
     <h2>当前镜</h2>
     <div className="nmt-shot-heading"><span className="nmt-shot-id">{scene.id}</span><span className="nmt-shot-status" data-status={shotStatus}>{statusLabel}</span></div>
     <p className="nmt-shot-time">{fmt(sceneStart)} ~ {fmt(sceneEnd)} · {scene.durationFrames} 帧</p>
     {scenePipeline&&<p className={`nmt-freshness ${scenePipeline.missing||scenePipeline.stale?'stale':'ok'}`}>{scenePipeline.missing?'片段文件缺失：需要重渲':scenePipeline.stale?`源码已改${scenePipeline.changedSources?.length?`（${scenePipeline.changedSources.map((item:any)=>item.file).join('、')}）`:''}，当前 ${versionLabelFor(scene.id,scenePipeline.current)} 可能过期，需重渲`:'当前片段与源码一致'}</p>}
     <p className="nmt-shot-vo">{scene.narration||'（本镜无口播）'}</p>
     {sceneMotionRefs.length>0&&<div className="nmt-shot-motion"><span>当前动效卡</span>{sceneMotionRefs.map((id:string)=><em key={id} title={id}>{motionCardName(id)}</em>)}</div>}
     {scene.motionNote&&<p className="nmt-shot-motion-note">{scene.motionNote}</p>}
     {!isComp&&<div className="nmt-versions">{entries.map((entry:any)=><button key={entry.id} className={`${selectedVersion===entry.id?'selected':''} ${currentVersionId===entry.id?'current':''}`} title={`${entry.source}${currentVersionId===entry.id?'（当前版本）':''}`} onClick={()=>{setSelectedVersion(entry.id);requestAnimationFrame(()=>{syncVisible();resizeCanvas()})}}>{entry.id==='base'?'原始':entry.label}{currentVersionId===entry.id?' · 当前':''}</button>)}</div>}
     {!isComp&&selectedVersion!==currentVersionId&&!lockedNow&&<button type="button" className="nmt-rollback" disabled={busy} title="把这一版设为当前版本；之后可随时切回其他版本" onClick={()=>void switchVersion(selectedVersion)}>设为当前版本</button>}
     {!isComp&&selectedVersion!==currentVersionId&&<p className="nmt-hint-line">正在预览 {versionLabelFor(scene.id,selectedVersion)}{selectedVersion==='base'?'版本':''}；点击“设为当前版本”才会让成片使用这一版，当前版本为 {versionLabelFor(scene.id,currentVersionId)}{currentVersionId==='base'?'版本':''}。</p>}
     {shotStatus==='待看'&&!lockedNow&&!isComp&&<div className="nmt-review-actions"><button className="nmt-approve" disabled={busy} onClick={()=>void approveShot()}>通过</button><button className="nmt-revise" disabled={busy} onClick={()=>startReopen({kind:'shot',id:scene.id})}>再改</button></div>}
    </section>
    <section className="nmt-notes-panel">
     <div className="nmt-notes-heading"><h2>意见</h2><select aria-label="筛选意见" value={filter} onChange={event=>setFilter(event.target.value)}><option value="all">全部</option><option value="open">未完成</option><option value="review">待看</option></select></div>
     {showReopenForm&&<form className="nmt-reopen-form" onSubmit={event=>{event.preventDefault();void submitReopen()}}><textarea ref={reopenInputRef} rows={2} value={reopenText} onChange={event=>setReopenText(event.target.value)} placeholder="补充要求，回车发送" onKeyDown={event=>{if(event.key==='Enter'&&!event.shiftKey&&!(event.nativeEvent as any).isComposing){event.preventDefault();void submitReopen()}}}/><div className="nmt-reopen-actions"><button type="submit" disabled={busy}>发送补充</button><button type="button" onClick={()=>{setReopenTarget(null);setReopenText('')}}>取消</button></div></form>}
     <div className="nmt-notes-list">
      {visibleNotes.length===0&&<p className="nmt-hint-line">暂无意见</p>}
      {visibleNotes.map((note:any)=>{
       const displayStatus=noteDisplayStatus(note);
       return <article key={note.id} className="nmt-note" data-status={displayStatus} tabIndex={0} onClick={()=>jumpToNote(note)} onKeyDown={event=>{if(event.key==='Enter'){event.preventDefault();jumpToNote(note)}}}>
        <div className="nmt-note-head"><i className="nmt-status-dot"/><span>{note.id} · {note.sceneId} · {fmt(note.timeSeconds||0)} · {displayStatus}{note.scope==='global'?' · 全片同类':''}</span></div>
        {note.motionCard&&<div className="nmt-note-card"><span>✦ 动效卡</span><strong>{note.motionCard.name||note.motionCard.id}</strong>{note.motionCard.category&&<small>{note.motionCard.category}</small>}</div>}
        {note.assets?.length>0&&<div className="nmt-note-assets"><span>▤ 素材</span>{note.assets.map((asset:any)=><em key={asset.relativePath} title={asset.relativePath}>{asset.name||fileName(asset.relativePath)}{asset.role?` · ${assetRoleLabel(asset.role)}`:''}{asset.startSeconds!==null&&asset.startSeconds!==undefined||asset.endSeconds!==null&&asset.endSeconds!==undefined?` · ${asset.startSeconds??0}-${asset.endSeconds??'尾'}s`:''}</em>)}</div>}
        {noteProgress(note)&&<div className="nmt-progress">{noteProgress(note)}</div>}
        <p>{note.text||'（圈注）'}</p>
        {(note.replies||[]).map((reply:any,index:number)=><p className="nmt-reply" key={index}>{REVIEW_AGENT_NAMES[reply.from]?`${REVIEW_AGENT_NAMES[reply.from]}：`:reply.from==='user'?'补充：':'回复：'}{reply.text}</p>)}
        {note.markedImage&&<img src={mediaUrl(project.id,note.markedImage)} loading="lazy" alt={`${note.id} 带圈注截图`}/>}
        {note.originalImage&&<details className="nmt-note-original"><summary>查看同一帧未圈注原图</summary><img src={mediaUrl(project.id,note.originalImage)} loading="lazy" alt={`${note.id} 原图`}/></details>}
        {!lockedNow&&note.status==='待看'&&<div className="nmt-note-actions"><button onClick={event=>{event.stopPropagation();void respondNote(note,'approve')}}>通过</button><button onClick={event=>{event.stopPropagation();jumpToNote(note);startReopen({kind:'note',id:note.id})}}>再改</button></div>}
        {!lockedNow&&['改中','待处理','再改','失败'].includes(note.status)&&!noteWorking(note)&&<div className="nmt-note-actions">{Object.entries(REVIEW_AGENT_NAMES).map(([agentName,label])=><button key={agentName} onClick={event=>{event.stopPropagation();void dispatchNote(note,agentName)}}>转给 {label}</button>)}</div>}
       </article>;
      })}
     </div>
    </section>
   </div>
  </div>
  <div className={`nmt-toast ${toastText?'show':''}`} role="status">{toastText}</div>
 </div>;
}
