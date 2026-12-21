/** Planned intent is allowed before pictures exist. Only resolved events enter a mix. */
export interface SoundEvent {
 id:string; sceneId:string; description?:string; role?:string;
 eventId?:string; plannedFrame?:number; frame?:number; localFrame?:number;
 alignment?:'onset'|'peak'|'end'; anchorOffsetFrames?:number;
 file?:string; gainDb?:number; durationFrames?:number; sourceOffsetSeconds?:number;
 source?:{kind:'library'|'generated'|'user';id?:string;url?:string;license?:string;tool?:string;parameters?:Record<string,unknown>};
 status?:'planned'|'resolved'|'missing';
}
export interface AudioTrack {file:string;startFrame?:number;durationFrames?:number;sourceOffsetSeconds?:number;gainDb?:number;loop?:boolean;kind?:'voice'|'music'|'sfx'}
export interface NmtProject {
 entry:string; dependencies?:string[];
 scenes?:Record<string,{entry:string;dependencies?:string[];timeOrigin?:'scene'|'global'}>;
 audioTracks?:AudioTrack[];
 /** Defaults to 1. More samples require an explicit request. */
 motionBlurSamples?:number;
}
