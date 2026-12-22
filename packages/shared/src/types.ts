import type {SoundEvent,NmtProject} from './sound.ts';
import type {ActivityEventInput} from './activity.ts';
export type Stage = 'plan' | 'keyframes' | 'storyboard' | 'production';
export type InteractionType='question'|'choice'|'approval'|'revision_request'|'clarification';
export interface AgentQuestion {
 /** Stable key used to match the answer; optional for legacy single-question records. */
 id?: string;
 question: string;
 /** Short context explaining why this matters (why the Agent cannot decide alone). */
 context?: string;
 /** choice → radios; multi → checkboxes; question/clarification → free text. */
 kind?: 'question' | 'choice' | 'multi';
 options?: { label: string; value: string }[];
 multiple?: boolean;
 placeholder?: string;
 /** The Agent may proceed with this default when the user skips the group. */
 allowAgentDefault?: boolean;
}
export interface AgentInteraction {
 type:InteractionType;interactionId:string;question:string;
 options?:{label:string;value:string}[];multiple?:boolean;
 /** Optional batch of distinct questions asked in one turn. Legacy records only carry question/options. */
 questions?: AgentQuestion[];
 artifactRefs:string[];projectId:string;taskId:string;stage:string;
 /** Explicit same-object confirmation, distinct from ordinary questions. */
 approvalScope?:'plan'|'storyboard'|'delivery';checkpointId?:string;expectedHash?:string;
 status:'pending'|'answered'|'invalidated';version:string;createdAt:string;updatedAt:string;
 answer?:string|string[]|Record<string,string|string[]>;
}
export interface VideoScene {id:string; startFrame:number; durationFrames:number; narration:string; design:string; assets:string[]; assetRefs?:string[]; assetRequests?:{kind:'image'|'video';description:string}[]; motionRefs?:MotionRef[]; motionSkill?:string; motionNote?:string; keyframes?:string[]|{path:string;label?:string}[]; implementation?:SceneImplementation}
/** Two real implementation paths: the long-lived timeline engine, or a Skill's
 *  own Remotion project (fallback kept for native-source Skills). */
export type SceneImplementation = {engine:'remotion';componentId:string;props?:Record<string,unknown>} | {engine:'timeline'};
/** A motion reference is either a bare recipe ID or an explicit {skill,id}. */
export type MotionRef = string | {skill:string; id:string};
export interface Storyboard {schemaVersion:1; fps:number; width:number; height:number; entry?:string; compositionId?:string; scenes:VideoScene[]; narrationAsset?:string; shotbook?:string}
export interface PlanScene {id:string; purpose:string; narration:string; visual:string; durationSeconds?:number; assets?:string[]; assetRefs?:string[]; assetNeeds?:string[]; motion?:PlanMotion[]}
export interface PlanMotion {kind:'motion_recipe'|'remotion_graphic'|'native_editor'|'none'; skill?:string; id?:string; note?:string}
export interface NeedSupply {text?:string; urls?:string[]; note?:string; at:string}
export interface AssetNeed {
  id:string;
  kind:'image'|'video'|'webpage'|'audio'|'graphic'|'document';
  description:string;
  purpose:string;
  scenes:string[];
  status:'existing'|'to_retrieve'|'to_generate'|'to_animate'|'unavailable'|'supplied';
  assetId?:string;
  providerHints?:string[];
  licenseNote?:string;
  acquiredAssetId?:string;
  supplied?:NeedSupply;
}
export interface PlanSentence {text:string;startSeconds?:number;endSeconds?:number;sceneId?:string}
/** What should appear on screen besides the spoken narration. Skills may add
 *  their own extra fields on paragraphs; these are the baseline content slots. */
export interface ScriptOnScreen {
  prompts?: string | string[];
  keywords?: string | string[];
  text?: string | string[];
  notes?: string;
  [key: string]: unknown;
}
/** A real material path with an optional source clip range. No asset IDs or
 *  relational model: scripts only reference the existing manifest paths. */
export interface ScriptMaterial {
  path: string;
  startSeconds?: number;
  endSeconds?: number;
  note?: string;
  [key: string]: unknown;
}
/** A semantic paragraph of the creative script. */
export interface ScriptParagraph {
  id?: string;
  narration: string;
  startSeconds?: number;
  endSeconds?: number;
  sceneId?: string;
  onScreen?: ScriptOnScreen;
  visualIntent?: string;
  visualAction?: string;
  rhythm?: string;
  materials?: (string | ScriptMaterial)[];
  questions?: string[];
  notes?: string;
  [key: string]: unknown;
}
export interface PlanScript {
  source?: string;
  format?: string;
  text?: string;
  sentences?: PlanSentence[];
  paragraphs?: ScriptParagraph[];
  questions?: string[];
  notes?: string;
  [key: string]: unknown;
}
export interface CreativePlan {
  schemaVersion:2;
  preset?:string;
  understanding:{summary:string; narrationAsset?:string; assetNotes?:{path:string;note:string}[]};
  /** Organized narration/subtitle/script produced by the Skill, used as the
   *  source of truth for shot timing and display in the preproduction review. */
  script?:PlanScript;
  style:{direction:string; references?:string[]; notes?:string; tokens?:Record<string,unknown>};
  assets:{existing:string[]; needs:AssetNeed[]};
  scenes:PlanScene[];
  skillSources:string[];
  capabilityUse?:{capability:string; sources:string[]; note?:string}[];
  openQuestions?:string[];
}
export interface VideoPlan {
  schemaVersion:1;
  understanding:{summary:string; narrationAsset?:string; assetNotes?:{path:string;note:string}[]};
  style:{direction:string; references?:string[]; notes?:string};
  scenes:PlanScene[];
  skillSources:string[];
  openQuestions?:string[];
}
export type AnyPlan = VideoPlan | CreativePlan;
export interface VideoTask {renderTarget?:'nmt'|'native'|'comp'|'timeline'|null;skillIds?:string[];id:string;stage:Stage;sceneId?:string;targetSceneId?:string;focusScene?:VideoScene;skillId?:string;brief:string;assets:string[];approvedPlan?:AnyPlan;approvedStoryboard?:Storyboard;script?:PlanScript|null;feedback:{stage:Stage;text:string;at:string;sceneId?:string|null;visualNotes?:string;assets?:string[]}[];model?:string;assetManifest?:AssetManifest;skillManifest?:SkillManifest;preset?:ProductionPreset;planTemplate?:string}
export interface AgentResult {workDir:string;summary?:string;interaction?:Partial<AgentInteraction>;sessionId?:string;usage?:Record<string,unknown>}
export interface ExecutionContext {cwd:string;prompt:string;signal:AbortSignal;onLog:(text:string)=>void;readDirs?:string[];onEvent?:(event:ActivityEventInput)=>void}
export interface AgentAdapter {id:string;check():Promise<unknown>;execute(task:VideoTask,context:ExecutionContext):Promise<AgentResult>}
export interface SkillAdapter {id:string;check():Promise<unknown>;readDirs?():Promise<string[]>;validateOutput(result:Storyboard,stage:Stage):Storyboard;validatePlan?(result:AnyPlan):AnyPlan;describe?():Promise<SkillManifest>;motionLibrary?():Promise<MotionRecipe[]>;motionPreview?(id:string):Promise<{file:string;mime:string}>;motionAsset?(parts:string[]):Promise<{file:string;mime:string}>;phases?():Promise<SkillPhase[]>;compatibility?(target:SkillManifest):Promise<CompatibilityReport>}
export interface RenderManifest {artifact:Storyboard;cwd:string;jobId:string;hash:string;provenance:{agentId:string;skillId:string};createdAt:string}
export interface RendererAdapter {id:string;check():Promise<unknown>;render(cwd:string,artifact:Storyboard,output:string,quality?:'pilot'|'preview'|'final'):Promise<void>;styleFrames?(video:string,firstSceneFrames:number,fps:number,outputDir:string):Promise<string[]>}
export interface VideoEditorAdapter {id:string;forSkills:string[];check():Promise<unknown>;checkCompatibility(projectDir:string):Promise<{compatible:boolean;report:string}>;open(projectId:string,projectDir:string):Promise<{url:string;token:string}>;collectChanges(projectDir:string):Promise<{path:string;size:number}[]>;close(projectId:string):Promise<void>;renderPreview?(project:any):Promise<string>;verify?(projectId:string,token:string,project:any):unknown}
export interface Artifact {path:string;type:string;sha256:string}
export interface VideoProjectManifest {nmt?:NmtProject;engine?:string;schemaVersion:1;artifacts:Artifact[];storyboard:Storyboard;workDir:string;stage:Stage;source?:{root:string;entry:string;componentModule?:string;componentExport?:string;compositionId:string};preview?:string;shotbook?:string;motionSources?:Record<string,string>;adapterId?:string}
export interface ArtifactAdapter {id:string;check():Promise<unknown>;discover(workDir:string):Promise<Artifact[]>;normalize(artifacts:Artifact[],context:{workDir:string;stage:Stage}):Promise<VideoProjectManifest>;validate(manifest:VideoProjectManifest):Promise<VideoProjectManifest>;collect(workDir:string,stage:Stage):Promise<VideoProjectManifest>;verify(manifest:VideoProjectManifest):Promise<boolean>}

// —— 素材 ——
export type AssetKind = 'audio'|'video'|'image'|'font'|'subtitle'|'code'|'document'|'other';
export type AnalysisStatus = 'pending'|'probed'|'unreadable'|'described';
export type LicenseStatus = 'unknown'|'clear'|'pending_review'|'accepted'|'user_owned';
export interface AssetSource {
  kind:'user_upload'|'user_revision'|'provider'|'generated'|'manual';
  provider?:string;
  url?:string;
  fetchedAt?:string;
  query?:string;
  pageUrl?:string;
  author?:string;
  iconify?:string;
}
export interface AssetLicense {status:LicenseStatus; note?:string; url?:string; attribution?:string}
export interface AssetInference {text:string; by:'agent'|'user'; evidence:string; verified:boolean; at:string; planHash?:string}
export interface AssetMetadata {
  size:number;
  mime?:string;
  probe?:any;
  width?:number;
  height?:number;
  durationSeconds?:number;
  sampleRate?:number;
  channels?:number;
  codec?:string;
  subtitleCues?:number;
  textPreview?:string;
  textTruncated?:boolean;
  language?:string;
  relativePath?:string;
  title?:string;
  query?:string;
  author?:string;
  iconify?:string;
  vectorSource?:boolean;
  libraryAssetId?:string;
  font?:{family:string;ext:string};
}
export interface AssetRecord {
  id:string;
  type:AssetKind;
  relativePath:string;
  duration:number|null;
  metadata:AssetMetadata;
  description:string;
  inference?:AssetInference|null;
  source:AssetSource;
  license:AssetLicense;
  analysisStatus:AnalysisStatus;
  analysisError?:string;
  /** Uploaded file location on the controller; never exposed to the agent. */
  path?:string;
  addedAt?:string;
  sceneId?:string|null;
  needId?:string|null;
  keyframes?:string[];
}
export interface AssetManifest {schemaVersion:1; assets:AssetRecord[]; generatedAt:string; note:string}

// —— Skill ——
export interface SkillCapability {available:boolean; sources:string[]; detail:string; kind?:string; count?:number}
export type SkillCapabilities = Record<'workflow'|'visual_design'|'storyboard'|'asset_guidance'|'motion_recipes'|'sound_design'|'sound_sourcing'|'native_editor', SkillCapability>;
export interface SkillResource {path:string; kind:string; title?:string; phases?:string[]}
export interface SkillPhase {id:string; title:string; reads:string[]; outputs?:string[]; checkpoint?:string; description?:string; kind?:'auto'|'approval'; platform?:string}
export interface SkillCheckpoint {id:string; title:string; stage:Stage; description:string}
/** A Skill's optional long-running services and tools. Declared as data so the
 * workflow navigates the initialisation order without naming any Skill. */
export interface SkillRuntimeInfo {
  /** Title for the delivery-stage fine-tuning workbench, when the Skill ships one. */
  workbenchLabel?: string;
  /** Returns the Skill's own workbench session for a project working directory. */
  openWorkbench?(cwd:string):Promise<{url:string;openUrl?:string;editorId?:string}>;
  /** Public browser capture CLI bundled next to the task workspace, if any. */
  captureCommand?:string;
  /** True when the Skill ships Freesound SFX sourcing (search/get/analyze). */
  sfxSourcing?:boolean;
  /** Creative modes the Skill defines, with whether this platform supports them. */
  modes?:{id:string;label:string;supported:boolean;note?:string}[];
}
export interface SkillManifest {
  id:string;
  name:string;
  version:string;
  fingerprint:string;
  root:string;
  capabilities:SkillCapabilities;
  resources:SkillResource[];
  phases:SkillPhase[];
  checkpoints:SkillCheckpoint[];
  detail?:string;
  verifiedAt?:string;
  requiresRevalidation?:boolean;
  upgradedFrom?:string;
  checkedAt?:string;
  sourceUpdatedAt?:string;
  runtime?:SkillRuntimeInfo;
}
export interface MotionRecipe {id:string; name:string; category:string; description?:string; source:string; preview?:boolean; previewKind?:'image'|'html'; thumb?:boolean; license?:string; inputs?:string[]}
export interface CompatibilityCheck {id:string; ok:boolean; detail:string}
export interface CompatibilityReport {compatible:boolean; verified:boolean; checks:CompatibilityCheck[]; report:string; generatedAt:string}

// —— 制作预设 ——
export type PresetId='talkcraft-complete'|'shotcraft-complete'|'table-sop-complete'|'table-sop-talkcraft-motion'|'chaipian-remake'|'onetake-complete';
export interface StyleTheme {id:string; name:string; colors:Record<string,string>}
export interface ProductionPreset {
  id:PresetId;
  title:string;
  skillId:string;
  experimental:boolean;
  description:string;
  requires:string[];
  optional?:string[];
  motionSkillId?:string;
  nativeEditor:'preferred'|'generic';
  /** Creative stage order this preset uses. Missing means the full default chain plan → keyframes → storyboard → production → export. */
  flow?:Stage[];
  /** When set, creating a project with this preset requires an existing
   *  finished breakdown (拆片复刻) as the study reference. */
  requiresReference?:boolean;
  /** Offer optional breakdown study context without requiring it. */
  referenceMode?:boolean;
  styleLibrary?:string|null;
  guidance:string[];
}
export interface CapabilityReport {
  presetId:PresetId;
  skillId:string;
  presets?:PresetId;
  available:boolean;
  checks:CompatibilityCheck[];
  manifest?:SkillManifest;
  motionSkill?:SkillManifest|null;
  generatedAt:string;
}

// —— Asset Provider ——
export interface ProviderCandidate {
  id:string;
  provider:string;
  kind:'image'|'video'|'webpage'|'audio'|'document';
  title:string;
  description?:string;
  url:string;
  pageUrl?:string;
  previewUrl?:string;
  license?:{status:LicenseStatus; note?:string; url?:string; attribution?:string};
  author?:string;
  metadata?:Record<string,unknown>;
  /** Quality hint from the provider: vector originals, native resolution. */
  quality?:{vector?:boolean;width?:number;height?:number;durationSeconds?:number};
  validation?:{ok:boolean;detail:string};
}
export interface AssetProvider {
  id:string;
  title:string;
  description:string;
  capabilities:string[];
  available():Promise<{ok:boolean;detail:string}>;
  search(query:{q:string;kind?:string;scene?:string;needId?:string;limit?:number;projectId?:string}):Promise<ProviderCandidate[]>;
  preview(candidate:ProviderCandidate,context?:{projectId:string}):Promise<{kind:'image'|'video'|'html'|'text';url?:string;text?:string;mime?:string}>;
  acquire(candidate:ProviderCandidate,context:{projectId:string;needId?:string;uploadsRoot:string}):Promise<AssetRecord>;
  validate(candidate:ProviderCandidate):Promise<{ok:boolean;detail:string}>;
}
export interface AssetNeedState extends AssetNeed {matchedAssetId?:string; gap?:string}

// —— 公共素材库 ——
export type LibraryKind='image'|'video'|'audio'|'music'|'sfx'|'font'|'motion'|'document'|'other';
export type LibraryStatus='candidate'|'approved'|'rejected';
export interface LibrarySource {
  origin:'generated'|'upload'|'provider'|'manual';
  /** Where the working copy lives: project uploads, library cache, task workspace or project folder. */
  store?:'project'|'library'|'workspace'|'project_dir';
  provider?:string;
  url?:string;
  pageUrl?:string;
  query?:string;
  author?:string;
  needId?:string;
  /** License note observed at the source (e.g. an Iconify icon set). */
  licenseNote?:string;
  /** Absolute path of a workspace/project copy that a later task can reuse. */
  sourceFile?:string;
  projectId?:string;
  projectTitle?:string;
  jobId?:string;
  stage?:string;
  sceneId?:string;
  agentId?:string;
  skillId?:string;
  relativePath?:string;
  at:string;
}
export interface LibraryAsset {
  id:string;
  sha256:string;
  kind:LibraryKind;
  title:string;
  description:string;
  tags:string[];
  status:LibraryStatus;
  license:{status:LicenseStatus;note?:string};
  /** File path relative to the library root (never an absolute path). */
  file:string;
  size:number;
  mime?:string;
  durationSeconds?:number;
  width?:number;
  height?:number;
  metadata?:Record<string,unknown>;
  sources:LibrarySource[];
  /** Which project page/source an image came from (merged across records). */
  provenance?:Record<string,unknown>;
  usageCount:number;
  createdAt:string;
  updatedAt:string;
  approvedAt?:string;
  /** Best available copy among same-resource records (SVG over raster, …). */
  quality?:{width?:number|null;height?:number|null;vector?:boolean;transparent?:boolean|null;best?:any};
  /** @font-face rule for font assets. */
  css?:string;
}
