import {assert} from '../../../../packages/shared/src/contracts.ts';
import {flowFor,prevStage} from './flow.ts';

export function assertProductionGate(project: any, stage: string) {
  if (stage === 'plan') return;
  assert(project.checkpoints?.plan?.status === 'approved', '创作方案尚未批准，不能进入制作');
  assert(project.checkpoints.plan.approvedHash === project.revisions.plan?.hash, '创作方案已变化，必须重新审核');
  if (stage === 'production'||stage==='audio-review'||stage==='editor-apply'||stage==='review-repair') {
    const prev = prevStage(flowFor(project), 'production');
    if (prev && prev !== 'plan') {
      assert(project.checkpoints?.[prev]?.status === 'approved', '画面确认尚未批准，不能开始制作');
      assert(project.checkpoints[prev].approvedHash === project.revisions[prev]?.hash, '画面确认已变化，必须重新审核');
    }
  }
}
