// The timeline is the portable middle layer between "what the video should
// say" (creative plan / storyboard) and "how it is rendered" (one long-lived
// Remotion engine). It contains no React, no file-system paths outside the
// project public folder, and no Skill-specific structure, so a lightweight
// project folder (assets + storyboard.json + timeline.json) is enough to
// render without copying motion code or installing dependencies per video.
export const TIMELINE_SCHEMA_VERSION=1 as const;

export type SceneTransitionKind='cut'|'fade'|'wipe-left'|'slide-up';

/** Entry animation for one layer, in frames relative to the layer start. */
export interface LayerAnimation {
  kind:'none'|'fade'|'slide-up'|'slide-left'|'zoom-in'|'ken-burns'|'typewriter'|'count-up';
  delayFrames?:number;
  durationFrames?:number;
  distance?:number;
  scale?:number;
}

export interface LayerBase {
  id?:string;
  /** Frames relative to the scene start. Defaults to 0. */
  startFrame?:number;
  /** Defaults to the rest of the scene. */
  durationFrames?:number;
  animation?:LayerAnimation;
  opacity?:number;
}

export interface LayerPosition {x?:number;y?:number;width?:number;height?:number}

export interface TextStyle {
  fontSize?:number;
  weight?:number|string;
  color?:string;
  align?:'left'|'center'|'right';
  lineHeight?:number;
  letterSpacing?:number;
  maxWidth?:number;
  x?:number;
  y?:number;
  variant?:'title'|'body'|'kicker';
}

export interface TextLayer extends LayerBase {kind:'text';text:string;style?:TextStyle}
export interface ImageLayer extends LayerBase {kind:'image';src:string;fit?:'cover'|'contain';position?:LayerPosition;borderRadius?:number;caption?:string}
export interface VideoLayer extends LayerBase {kind:'video';src:string;fit?:'cover'|'contain';position?:LayerPosition;volume?:number;startFrom?:number;muted?:boolean;borderRadius?:number}
export interface CalloutLayer extends LayerBase {kind:'callout';title?:string;text:string;variant?:'lower-third'|'card'|'badge';accent?:string;position?:'top-left'|'top-right'|'bottom-left'|'bottom-right'|'center'}
export interface ChartDatum {label:string;value:number;color?:string}
export interface ChartLayer extends LayerBase {kind:'chart';variant:'bar'|'progress';title?:string;data:ChartDatum[];max?:number;unit?:string;position?:LayerPosition}
export interface CodeLayer extends LayerBase {kind:'code';code:string;language?:string;filename?:string;fontSize?:number;highlightLines?:number[];position?:LayerPosition}
export interface MotionLayer extends LayerBase {kind:'motion';component:string;props?:Record<string,unknown>}

export type TimelineLayer=TextLayer|ImageLayer|VideoLayer|CalloutLayer|ChartLayer|CodeLayer|MotionLayer;

export interface SceneBackground {
  kind?:'color'|'image'|'video';
  color?:string;
  src?:string;
  /** Optional brand gradient direction for color backgrounds. */
  gradient?:'none'|'diagonal'|'vertical';
}

export interface TimelineScene {
  id:string;
  purpose?:string;
  narration?:string;
  design?:string;
  durationFrames:number;
  background?:SceneBackground;
  layers:TimelineLayer[];
  transitionIn?:{kind:SceneTransitionKind;frames?:number};
  /** Relative paths (under the project public/assets folder) used by this scene. */
  assets?:string[];
  /** True when the layer list is a structural placeholder generated from a
   *  storyboard that carried no visual layers. The UI must label it as such
   *  instead of presenting it as finished design. */
  placeholder?:boolean;
}

export interface TimelineAudioTrack {
  src:string;
  startFrame?:number;
  endFrame?:number;
  volume?:number;
  loop?:boolean;
  fadeInFrames?:number;
  fadeOutFrames?:number;
}

export interface SubtitleCue {startFrame:number;endFrame:number;text:string}

export interface TimelineSubtitles {
  /** Original subtitle file, relative to public (for provenance). */
  src?:string;
  cues:SubtitleCue[];
  style?:{fontSize?:number;color?:string;background?:string;bottom?:number;maxWidth?:number};
}

export interface TimelineTheme {
  /** Named theme from packages/themes, e.g. "studio" or "ink-press". */
  id?:string;
  /** Token overrides on top of the named theme. */
  tokens?:Record<string,unknown>;
}

export interface Timeline {
  schemaVersion:typeof TIMELINE_SCHEMA_VERSION;
  fps:number;
  width:number;
  height:number;
  theme?:TimelineTheme;
  scenes:TimelineScene[];
  audio?:TimelineAudioTrack[];
  subtitles?:TimelineSubtitles;
  /** Default transition between scenes when a scene does not override it. */
  transition?:{kind:SceneTransitionKind;frames:number};
  /** Provenance: which plan/storyboard revision this timeline came from. */
  source?:{planHash?:string;storyboardHash?:string;preset?:string;skillId?:string};
}
