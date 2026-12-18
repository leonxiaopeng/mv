import {assert} from '../../../../packages/shared/src/contracts.ts';

export function assertProductionGate(project: any, stage: string) {
  if (stage === 'plan') return;
  assert(project.checkpoints?.plan?.status === 'approved', '创作方案尚未批准，不能进入制作');
  assert(project.checkpoints.plan.approvedHash === project.revisions.plan?.hash, '创作方案已变化，必须重新审核');
  if (stage === 'production') {
    assert(project.checkpoints?.storyboard?.status === 'approved', '首镜样片尚未批准，不能开始制作');
    assert(project.checkpoints.storyboard.approvedHash === project.revisions.storyboard?.hash, '首镜样片已变化，必须重新审核');
  }
}
