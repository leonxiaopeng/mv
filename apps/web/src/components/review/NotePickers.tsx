import React from 'react';
import {assetRoles,assetTypeIcons,assetTypeLabels,fileName} from './shared';

// Motion-card picker for the review composer: browse the active Skill's cards
// with search/category filters and a detail pane.
export function MotionPicker({motionLibrary,motionCards,filteredCards,cardCategories,cardQuery,setCardQuery,cardCategory,setCardCategory,pickerCard,setPickerCard,sceneMotionRefs,cardThumb,cardPreview,lockedNow,onApply,onClose}:{
 motionLibrary:{skill:string;cards:any[];labels:Record<string,string>};
 motionCards:any[];
 filteredCards:any[];
 cardCategories:string[];
 cardQuery:string;setCardQuery:(value:string)=>void;
 cardCategory:string;setCardCategory:(value:string)=>void;
 pickerCard:any;setPickerCard:(card:any)=>void;
 sceneMotionRefs:string[];cardThumb:(card:any)=>string;cardPreview:(card:any)=>string;
 lockedNow:boolean;onApply:(card:any)=>void;onClose:()=>void;
}){
 return <div className="nmt-card-picker">
  <div className="nmt-card-picker-head">
   <div className="nmt-card-picker-title"><strong>{motionLibrary.labels?.cardTitle||'套用动效卡'}</strong><small>{motionLibrary.skill} · {motionCards.length} 张</small></div>
   <input className="nmt-card-search" value={cardQuery} onChange={event=>setCardQuery(event.target.value)} placeholder="搜索名称、分类或效果" aria-label="搜索动效卡"/>
   <select aria-label="动效卡分类" value={cardCategory} onChange={event=>setCardCategory(event.target.value)}><option value="">全部分类</option>{cardCategories.map(category=><option key={category} value={category}>{category}</option>)}</select>
   <button type="button" onClick={onClose}>收起</button>
  </div>
  <div className="nmt-card-picker-body">
   <div className="nmt-card-grid">
    {filteredCards.length===0&&<p className="nmt-hint-line">没有匹配的动效卡</p>}
    {filteredCards.map((card:any)=>{
     const applied=sceneMotionRefs.includes(card.id);
     return <button type="button" key={card.id} className={`nmt-card ${pickerCard?.id===card.id?'selected':''}`} title={card.description||card.name} onClick={()=>setPickerCard(card)} onDoubleClick={()=>onApply(card)}>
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
     <button type="button" className="nmt-card-apply" disabled={lockedNow} onClick={()=>onApply(pickerCard)}>{sceneMotionRefs.includes(pickerCard.id)?'重新套用此卡':'套用到当前镜'}</button>
    </>:<p className="nmt-hint-line">选择一张卡片查看演示与说明</p>}
   </div>
  </div>
 </div>;
}

// Project material picker: click or drag assets into the review note.
export function AssetPicker({userAssets,filteredUserAssets,assetTypeOptions,assetQuery,setAssetQuery,assetType,setAssetType,noteAssets,lockedNow,onToggle,onDragStart,onDragEnd,onClose}:{
 userAssets:any[];filteredUserAssets:any[];assetTypeOptions:string[];
 assetQuery:string;setAssetQuery:(value:string)=>void;
 assetType:string;setAssetType:(value:string)=>void;
 noteAssets:any[];lockedNow:boolean;
 onToggle:(asset:any,chosen:boolean)=>void;
 onDragStart:(event:React.DragEvent,asset:any)=>void;onDragEnd:()=>void;onClose:()=>void;
}){
 return <div className="nmt-asset-popover">
  <div className="nmt-card-picker-head">
   <div className="nmt-card-picker-title"><strong>项目素材</strong><small>初始上传与补充素材 · {userAssets.length} 个</small></div>
   <input className="nmt-card-search" value={assetQuery} onChange={event=>setAssetQuery(event.target.value)} placeholder="搜索文件名、路径或说明" aria-label="搜索素材"/>
   <select aria-label="素材类型" value={assetType} onChange={event=>setAssetType(event.target.value)}><option value="">全部类型</option>{assetTypeOptions.map(type=><option key={type} value={type}>{assetTypeLabels[type]||type}</option>)}</select>
   <button type="button" onClick={onClose}>收起</button>
  </div>
  <p className="nmt-asset-picker-tip">拖动素材到下方意见框，或点击卡片加入本条意见；发送后 Agent 会在当前镜真实使用这些素材。</p>
  <div className="nmt-asset-grid">
   {filteredUserAssets.length===0&&<p className="nmt-hint-line">没有匹配的素材</p>}
   {filteredUserAssets.map((asset:any)=>{
    const chosen=noteAssets.some(item=>item.relativePath===asset.relativePath);
    return <div key={asset.relativePath} role="button" tabIndex={0} draggable={!lockedNow} className={`nmt-asset ${chosen?'selected':''}`} title={asset.description||asset.relativePath}
     onClick={()=>onToggle(asset,chosen)}
     onKeyDown={event=>{if(event.key==='Enter'||event.key===' '){event.preventDefault();onToggle(asset,chosen)}}}
     onDragStart={event=>onDragStart(event,asset)}
     onDragEnd={onDragEnd}>
     <span className="nmt-asset-thumb">{asset.thumb?<img loading="lazy" src={asset.thumb} alt=""/>:<span>{assetTypeIcons[asset.type]||'▣'}</span>}{chosen&&<i>已选</i>}</span>
     <strong>{asset.name||fileName(asset.relativePath)}</strong>
     <small>{assetTypeLabels[asset.type]||asset.type||'文件'}{asset.duration?` · ${Number(asset.duration).toFixed(1)}s`:''}</small>
    </div>;
   })}
  </div>
 </div>;
}

// Attachments already chosen for the current note + the note form itself.
export function NoteComposer({noteCard,noteAssets,noteText,setNoteText,placeholder,busy,lockedNow,noteInputRef,cardThumb,onChangeCard,onRemoveCard,onUpdateAsset,onRemoveAsset,onSubmit}:{
 noteCard:any;noteAssets:any[];noteText:string;setNoteText:(value:string)=>void;placeholder:string;
 busy:boolean;lockedNow:boolean;noteInputRef:React.RefObject<HTMLTextAreaElement|null>;
 cardThumb:(card:any)=>string;
 onChangeCard:()=>void;onRemoveCard:()=>void;
 onUpdateAsset:(relativePath:string,patch:any)=>void;onRemoveAsset:(relativePath:string)=>void;
 onSubmit:()=>void;
}){
 return <>
  {noteCard&&<div className="nmt-card-attachment">
   <span className="nmt-card-attachment-thumb">{noteCard.thumb?<img src={cardThumb(noteCard)} alt=""/>:'✦'}</span>
   <div><small>将套用动效卡</small><strong>{noteCard.name||noteCard.id}{noteCard.category?` · ${noteCard.category}`:''}</strong></div>
   <button type="button" disabled={lockedNow} onClick={onChangeCard}>更换</button>
   <button type="button" disabled={lockedNow} onClick={onRemoveCard}>移除</button>
  </div>}
  {noteAssets.length>0&&<div className="nmt-asset-attachments">
   <span className="nmt-attachment-label">将使用素材 {noteAssets.length}</span>
   {noteAssets.map((asset:any)=><div key={asset.relativePath} className="nmt-asset-chip" title={asset.relativePath}>
    <b>{asset.thumb?<img src={asset.thumb} alt=""/>:(assetTypeIcons[asset.type]||'▤')}</b>
    <div className="nmt-asset-chip-main">
     <span>{asset.name||fileName(asset.relativePath)}</span>
     <div className="nmt-asset-chip-meta">
      <select aria-label={`素材用途 ${asset.name||fileName(asset.relativePath)}`} value={asset.role||'visual'} disabled={lockedNow} onChange={event=>onUpdateAsset(asset.relativePath,{role:event.target.value})}>{assetRoles.map(([id,label])=><option key={id} value={id}>{label}</option>)}</select>
      {(asset.type==='video'||asset.type==='audio')&&<>
       <input type="number" min={0} step={0.1} placeholder="起s" aria-label="片段开始秒" value={asset.startSeconds??''} disabled={lockedNow} onChange={event=>onUpdateAsset(asset.relativePath,{startSeconds:event.target.value===''?null:Number(event.target.value)})}/>
       <input type="number" min={0} step={0.1} placeholder="止s" aria-label="片段结束秒" value={asset.endSeconds??''} disabled={lockedNow} onChange={event=>onUpdateAsset(asset.relativePath,{endSeconds:event.target.value===''?null:Number(event.target.value)})}/>
      </>}
     </div>
    </div>
    <button type="button" aria-label={`移除素材 ${asset.name||asset.relativePath}`} disabled={lockedNow} onClick={()=>onRemoveAsset(asset.relativePath)}>✕</button>
   </div>)}
  </div>}
  <form className="nmt-note-form" onSubmit={event=>{event.preventDefault();onSubmit()}}>
   <textarea ref={noteInputRef} rows={3} value={noteText} onChange={event=>setNoteText(event.target.value)} placeholder={placeholder} aria-label="修改意见" disabled={lockedNow} onKeyDown={event=>{if(event.key==='Enter'&&!event.shiftKey&&!(event.nativeEvent as any).isComposing){event.preventDefault();onSubmit()}}}/>
   <button type="submit" disabled={busy||lockedNow}>{busy?'发送中…':noteCard?'套用并发送 ↵':noteAssets.length?'带素材发送 ↵':'发送意见 ↵'}</button>
  </form>
 </>;
}
