import path from 'node:path';
import {hash} from '../../../../packages/shared/src/contracts.ts';
import {projectDirectoryName} from '../artifacts/workspace.ts';
import {platformRuntimeDir,registerRuntimeRoot} from './runtime-registry.ts';
import {runJob} from './job-runner.ts';
import {watchLiveWorkbench,runWorkbenchApply} from './workbench-apply.ts';
import {runReviewRepair} from './review-repair.ts';
import {migrateProjectDirectories,prepareAgentAssets,create,enqueue,start,updateCreationSettings,approve,revise,replan,invalidate,retry,postMessage,postScriptParagraph,submitDraftFeedback,answerInteraction,supplyNeed,saveEditor,cancel,remove,addStyleReference,startAudioReview} from './project-ops.ts';
import {scriptFor,scriptState,writePlanFiles,persistScript,editScript,ingestStageScript,ingestStagePlan} from './script-ops.ts';
import {initReview,sanitizeReviewShapes,createReviewNote,dispatchReviewNote,respondReviewNote,setReviewShotStatus,refreshPreview,rollbackReviewVersion,reviewMutableFiles,saveVersionChanges,restoreSceneVersionFiles,setReviewVersion,syncWorkbench,reviewCodeFiles,reviewPipeline} from './review-notes.ts';
import {normalizeAgentInteraction,pauseForInteraction,storyboardFilePath,refreshAssetManifest,refreshAssetManifestFile,writeAgentManifest,openCheckpoint,requireCheckpoint} from './interaction.ts';
import {verifyRevisionHash} from './revision-hash.ts';
import {effectiveCreationConfig} from './creative-context.ts';

// Creative stages map to the project's frozen user-confirmation flow. Skill
// methods and tools remain behind the registry and the shared Agent protocol.

export class Workflow {
 store:any;root:string;uploadsRoot:string;providers:any;agents:any;skills:any;editors:any;renderer:any;prepareWorkspace:any;defaults:any;artifacts:any;library:any;breakdown:any;previewServer:any;liveWorkbenches:Map<string,any>;busy=false;current:any;abort:any;
 constructor({store,root,agents,skills,editors={},renderer,artifacts={},prepareWorkspace=async(_cwd:string)=>{},defaults=null,uploadsRoot=path.resolve(root,'../data/uploads'),providers=null,library=null,breakdown=null}:any){
  Object.assign(this,{store,root,uploadsRoot,agents,skills,editors,renderer,artifacts,prepareWorkspace,defaults,providers,library,breakdown});
  this.liveWorkbenches=new Map();
  this.busy=false;
 }
 // Project artifacts and the shared Agent workdir live under projects/<id>
 // (as documented in AGENTS.md). The user's uploaded folder stays clean under
 // data/uploads/<sourceFolder>: only user files and confirmed/accepted material
 // are written there; plans, scripts, previews and Agent scratch files never
 // pollute the upload directory.
 projectDirFor(project:any){
  // A user-picked folder is the workspace itself; produced files live beside
  // the material there. Legacy projects keep projects/<name>.
  if(project?.workspace?.external&&project.workspace.path){
   const workspace=String(project.workspace.path);
   registerRuntimeRoot(workspace,project.runtimeDir||platformRuntimeDir(project.id,this.root));
   return workspace;
  }
  return path.join(this.root,projectDirectoryName(project));
 }
 // Older projects were stored under projects/<projectId>. Move that directory
 // once to projects/<user material folder> without deleting any of its contents.
 async migrateProjectDirectories(){return migrateProjectDirectories(this)}
 // Expose the project's real assets under <workdir>/public/assets/... for the
 // Agent and Remotion. The workdir is a separate project workspace, so files are
 // copied once per stage (not per job snapshot) from the uploaded folder and
 // from confirmed/found materials that the platform placed there.
 async prepareAgentAssets(project:any,_cwd:string){return prepareAgentAssets(this, project, _cwd)}
 create(input){return create(this, input)}
 enqueue(project,stage,extra:any={}){return enqueue(this, project, stage, extra)}
 start(id){return start(this, id)}
 updateCreationSettings(id:string,input:any={}){return updateCreationSettings(this, id, input)}
 // Approval binds the artifact hash to the checkpoint the Skill declared. A
 // stale plan or a changed revision cannot piggyback on an old approval.
 approve(id,stage,expectedHash,options:any={}){return approve(this, id, stage, expectedHash, options)}
 // Editing material or direction invalidates every downstream approval and the
 // plan itself when material changes. Approval is never granted on the user's
 // behalf here.
 revise(id,stage,feedback,details:any={}){return revise(this, id, stage, feedback, details)}
 // "Re-plan" is a revision of the plan itself: it invalidates the plan approval
 // and all downstream work without touching uploaded material.
 replan(id,feedback){return replan(this, id, feedback)}
 supplyNeed(id,input){return supplyNeed(this, id, input)}
 invalidate(project,stage){return invalidate(this, project, stage)}
 startAudioReview(id:string){return startAudioReview(this, id)}
 retry(id){return retry(this, id)}
 postMessage(id,text){return postMessage(this, id, text)}
 postScriptParagraph(id:string,{index,paragraphId,sceneId,instruction}:{index:number;paragraphId?:string;sceneId?:string;instruction:string}){return postScriptParagraph(this, id, {index,paragraphId,sceneId,instruction})}
 submitDraftFeedback(id:string,input:any){return submitDraftFeedback(this, id, input)}
 answerInteraction(id,interactionId,version,answer){return answerInteraction(this, id, interactionId, version, answer)}
 editorFor(project:any){const skills=effectiveCreationConfig(project).skillIds||[];return Object.values(this.editors).find((editor:any)=>Array.isArray(editor.forSkills)&&editor.forSkills.some((id:string)=>skills.includes(id))) as any}
 liveWorkbenchFor(id:string){return this.liveWorkbenches?.get(id)||null}
 // SKILL.md ⑤-2: the workbench link/dev-server must be opened once the
 // skeleton exists. Agent sandboxes may only write the task directory, so the
 // platform owns link-project.sh + dev server lifecycle and keeps it alive
 // while the agent keeps saving files (the Skill workbench auto-syncs tracks).
 async watchLiveWorkbench(project:any,cwd:string,onLog:(text:string)=>void){return watchLiveWorkbench(this, project, cwd, onLog)}
 saveEditor(id:string,editor:any,token:string,project:any){return saveEditor(this, id, editor, token, project)}
 cancel(id:string){return cancel(this, id)}
 async remove(id:string){return remove(this, id)}
 // —— 动态创作脚本 ——
 // The script is one live document shared by planning, dialogue and every
 // later stage. It is not a separate approval gate: pending plans bind the
 // latest script by hash, while approved plans keep their snapshot and later
 // stages receive the live script through project.script / creative-script.json.
 scriptFor(project:any){return scriptFor(this, project)}
 scriptState(project:any){return scriptState(this, project)}
 async writePlanFiles(projectDir:string,cwd:string|null,plan:any){return writePlanFiles(this, projectDir, cwd, plan)}
 async persistScript(project:any,projectDir:string,script:any){return persistScript(this, project, projectDir, script)}
 async editScript(id:string,incoming:any){return editScript(this, id, incoming)}
 async ingestStageScript(project:any,cwd:string,projectDir:string,onLog=(_text:string)=>{},options:any={}){return ingestStageScript(this, project, cwd, projectDir, onLog, options)}
 async ingestStagePlan(project:any,cwd:string,projectDir:string,skill:any,onLog=(_text:string)=>{}){return ingestStagePlan(this, project, cwd, projectDir, skill, onLog)}
 async syncWorkspace(projectDir:string,project:any,_onLog=(_text:string)=>{}){
  const folder=path.basename(projectDir),updatedAt=new Date().toISOString();
  if(project?.workspace?.external&&project.workspace.path){
   // The user's folder stays the workspace; a relative path into projects/
   // does not apply to it.
   project.workspace={folder,path:String(project.workspace.path),external:true,updatedAt};
   this.store.save(project);
   return {folder,root:projectDir,relativePath:null,updatedAt};
  }
  const relativePath=path.relative(path.dirname(this.root),projectDir).replace(/\\/g,'/');
  project.workspace={folder,path:projectDir,relativePath,updatedAt};
  this.store.save(project);
  return {folder,root:projectDir,relativePath,updatedAt};
 }
 // —— 审片台：圈注意见、交给本机 Codex 修复、单镜重渲与版本留存 ——
 initReview(project:any){return initReview(this, project)}
 sanitizeReviewShapes(input:any){return sanitizeReviewShapes(this, input)}
 async createReviewNote(id:string,input:any={}){return createReviewNote(this, id, input)}
 dispatchReviewNote(id:string,noteId:string,agentId?:string){return dispatchReviewNote(this, id, noteId, agentId)}
 respondReviewNote(id:string,noteId:string,action:string,text=''){return respondReviewNote(this, id, noteId, action, text)}
 setReviewShotStatus(id:string,sceneId:string,input:any={}){return setReviewShotStatus(this, id, sceneId, input)}
 refreshPreview(id:string,input:any={}){return refreshPreview(this, id, input)}
 rollbackReviewVersion(id:string,sceneId:string,versionId:string){return rollbackReviewVersion(this, id, sceneId, versionId)}
 // Snapshot text/code/data files that a targeted repair can change. Media and
 // generated render outputs are excluded; scene data and source files are
 // enough to reconstruct or switch a per-shot version later.
 reviewMutableFiles(cwd:string){return reviewMutableFiles(this, cwd)}
 saveVersionChanges(projectDir:string,sceneId:string,versionId:string,pre:Map<string,string>,post:Map<string,string>){return saveVersionChanges(this, projectDir, sceneId, versionId, pre, post)}
 restoreSceneVersionFiles(projectDir:string,cwd:string,sceneId:string,targetId:string,versions:any[],skipPaths:Set<string>){return restoreSceneVersionFiles(this, projectDir, cwd, sceneId, targetId, versions, skipPaths)}
 // Per-shot version switching (NMT review-desk style): pick any recorded
 // version (or the original "base") as current at any time, and switch back and
 // forth without deleting older versions.
 async setReviewVersion(id:string,sceneId:string,versionId:string){return setReviewVersion(this, id, sceneId, versionId)}
 syncWorkbench(id:string){return syncWorkbench(this, id)}
 reviewCodeFiles(cwd:string,sceneId:string){return reviewCodeFiles(this, cwd, sceneId)}
 // NMT-style read-only pipeline derivation: per-shot review status plus whether
 // its current clip is newer than the source files that define that shot, and
 // whether the clip file is missing. Never mutates state or triggers renders.
 reviewPipeline(project:any){return reviewPipeline(this, project)}
 // A workbench that exports its edit state instead of rendering (Shotcraft):
 // the saved timeline project is a declared override. An Agent applies only
 // those changes to the approved Remotion source, then the platform re-collects
 // the artifact, re-renders the preview and invalidates the delivery approval.
 async runWorkbenchApply(project:any,job:any,projectDir:string,onLog:(text:string)=>void){return runWorkbenchApply(this, project, job, projectDir, onLog)}
 async runReviewRepair(project:any,job:any,onLog:(text:string)=>void,projectDir:string){return runReviewRepair(this, project, job, onLog, projectDir)}
 async tick(){return runJob(this)}
 normalizeAgentInteraction(input:any){return normalizeAgentInteraction(this, input)}
 pauseForInteraction(project:any,job:any,input:any,sessionId?:string,link?:any){return pauseForInteraction(this, project, job, input, sessionId,link)}
 async addStyleReference(id:string,image:any){return addStyleReference(this, id, image)}
 async storyboardFilePath(cwd:string){return storyboardFilePath(this, cwd)}
 // Analyze every uploaded file, extract real frames, keep the manifest at the
 // project root, and keep the agent-visible copy free of controller paths.
 async refreshAssetManifest(project:any,projectDir:string){return refreshAssetManifest(this, project, projectDir)}
 async refreshAssetManifestFile(project:any,projectDir:string,manifest=project.assetManifest){return refreshAssetManifestFile(this, project, projectDir, manifest)}
 async writeAgentManifest(cwd:string,manifest:any){return writeAgentManifest(this, cwd, manifest)}
 // The checkpoint title/description come from the Skill manifest the preset
 // detected; the platform never invents a vendor-specific step name.
 openCheckpoint(project:any,stage:string){return openCheckpoint(this, project, stage)}
 requireCheckpoint(project:any,stage:string){return requireCheckpoint(this, project, stage)}
 async fingerprint(_cwd:string,artifact:any,manifest:any){const collector=this.artifacts[manifest.adapterId];await collector.verify(manifest);return hash({a:artifact,files:manifest.artifacts})}
 async verifyRevision(revision:any){return verifyRevisionHash(this,revision)}
}
