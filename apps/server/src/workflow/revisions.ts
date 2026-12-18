import {assert} from '../../../../packages/shared/src/contracts.ts';
import {invalidateApprovals} from './domain.ts';

export function prepareRevision(project: any, stage: string, feedback: string, sceneId: string | null, visualNotes: string, assets: any[]) {
  assert(feedback.trim() || visualNotes || assets.length, '请填写修改意见或添加素材');
  const effectiveStage = (stage === 'storyboard' || stage === 'production') && (visualNotes || assets.length) ? 'keyframes' : stage;
  if (effectiveStage === 'plan') delete project.materialStrategy;
  invalidateApprovals(project, effectiveStage);
  delete project.outputJob;
  project.feedback.push({stage: effectiveStage, text: feedback || '', sceneId, visualNotes, assets, at: new Date().toISOString()});
  project.status = 'REVISION_REQUIRED';
  return effectiveStage;
}
