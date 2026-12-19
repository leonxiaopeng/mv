import {fmt,versionLabel} from './shared';

// Current-shot info: status, timing, narration, motion cards and (for
// scene-based artifacts) repair version controls.
export function ShotInfo({scene,sceneStart,sceneEnd,shotStatus,statusLabel,scenePipeline,isComp,motionCardName,sceneMotionRefs,entries,selectedVersion,currentVersionId,lockedNow,busy,project,onSelectVersion,onSwitchVersion,onApproveShot,onStartReopen}:{
 scene:any;sceneStart:number;sceneEnd:number;shotStatus:string;statusLabel:string;scenePipeline:any;
 isComp:boolean;motionCardName:(id:string)=>string;sceneMotionRefs:string[];
 entries:any[];selectedVersion:string;currentVersionId:string;lockedNow:boolean;busy:boolean;project:any;
 onSelectVersion:(versionId:string)=>void;onSwitchVersion:(versionId:string)=>void;
 onApproveShot:()=>void;onStartReopen:()=>void;
}){
 return <section className="nmt-shot-info">
  <h2>当前镜</h2>
  <div className="nmt-shot-heading"><span className="nmt-shot-id">{scene.id}</span><span className="nmt-shot-status" data-status={shotStatus}>{statusLabel}</span></div>
  <p className="nmt-shot-time">{fmt(sceneStart)} ~ {fmt(sceneEnd)} · {scene.durationFrames} 帧</p>
  {scenePipeline&&<p className={`nmt-freshness ${scenePipeline.missing||scenePipeline.stale?'stale':'ok'}`}>{scenePipeline.missing?'片段文件缺失：需要重渲':scenePipeline.stale?`源码已改${scenePipeline.changedSources?.length?`（${scenePipeline.changedSources.map((item:any)=>item.file).join('、')}）`:''}，当前 ${versionLabel(project,scene.id,scenePipeline.current)} 可能过期，需重渲`:'当前片段与源码一致'}</p>}
  <p className="nmt-shot-vo">{scene.narration||'（本镜无口播）'}</p>
  {sceneMotionRefs.length>0&&<div className="nmt-shot-motion"><span>当前动效卡</span>{sceneMotionRefs.map((id:string)=><em key={id} title={id}>{motionCardName(id)}</em>)}</div>}
  {scene.motionNote&&<p className="nmt-shot-motion-note">{scene.motionNote}</p>}
  {!isComp&&<div className="nmt-versions">{entries.map((entry:any)=><button key={entry.id} className={`${selectedVersion===entry.id?'selected':''} ${currentVersionId===entry.id?'current':''}`} title={`${entry.source}${currentVersionId===entry.id?'（当前版本）':''}`} onClick={()=>onSelectVersion(entry.id)}>{entry.id==='base'?'原始':entry.label}{currentVersionId===entry.id?' · 当前':''}</button>)}</div>}
  {!isComp&&selectedVersion!==currentVersionId&&!lockedNow&&<button type="button" className="nmt-rollback" disabled={busy} title="把这一版设为当前版本；之后可随时切回其他版本" onClick={()=>onSwitchVersion(selectedVersion)}>设为当前版本</button>}
  {!isComp&&selectedVersion!==currentVersionId&&<p className="nmt-hint-line">正在预览 {versionLabel(project,scene.id,selectedVersion)}{selectedVersion==='base'?'版本':''}；点击“设为当前版本”才会让成片使用这一版，当前版本为 {versionLabel(project,scene.id,currentVersionId)}{currentVersionId==='base'?'版本':''}。</p>}
  {shotStatus==='待看'&&!lockedNow&&!isComp&&<div className="nmt-review-actions"><button className="nmt-approve" disabled={busy} onClick={onApproveShot}>通过</button><button className="nmt-revise" disabled={busy} onClick={onStartReopen}>再改</button></div>}
 </section>;
}
