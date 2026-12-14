export type Stage = 'storyboard' | 'production';
export interface VideoScene {id:string; startFrame:number; durationFrames:number; narration:string; design:string; assets:string[]; implementation?:{engine:'remotion';componentId:string;props?:Record<string,unknown>}}
export interface Storyboard {schemaVersion:1; fps:number; width:number; height:number; entry:string; compositionId:string; scenes:VideoScene[]}
export interface VideoTask {id:string;stage:Stage;brief:string;assets:string[];approvedStoryboard?:Storyboard;feedback:{stage:Stage;text:string;at:string}[];model?:string}
export interface AgentResult {workDir:string;summary?:string}
export interface ExecutionContext {cwd:string;prompt:string;signal:AbortSignal;onLog:(text:string)=>void}
export interface AgentAdapter {id:string;check():Promise<unknown>;execute(task:VideoTask,context:ExecutionContext):Promise<AgentResult>}
export interface SkillAdapter {id:string;check():Promise<unknown>;prepareTask(task:VideoTask):Promise<string>;validateOutput(result:Storyboard,stage:Stage):Storyboard}
export interface RenderManifest {artifact:Storyboard;cwd:string;jobId:string;hash:string;provenance:{agentId:string;skillId:string};createdAt:string}
export interface RendererAdapter {id:string;check():Promise<unknown>;render(cwd:string,artifact:Storyboard,output:string,quality?:'preview'|'final'):Promise<void>}
export interface Artifact {path:string;type:string;sha256:string}
export interface VideoProjectManifest {schemaVersion:1;artifacts:Artifact[];storyboard:Storyboard;workDir:string;stage:Stage;source?:{root:string;entry:string;componentModule?:string;componentExport?:string;compositionId:string};preview?:string;adapterId?:string}
export interface ArtifactAdapter {id:string;check():Promise<unknown>;discover(workDir:string):Promise<Artifact[]>;normalize(artifacts:Artifact[],context:{workDir:string;stage:Stage}):Promise<VideoProjectManifest>;validate(manifest:VideoProjectManifest):Promise<VideoProjectManifest>;collect(workDir:string,stage:Stage):Promise<VideoProjectManifest>;verify(manifest:VideoProjectManifest):Promise<boolean>}
