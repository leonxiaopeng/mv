import {assert} from '../../../../packages/shared/src/contracts.ts';

export function approvalFor(project: any, stage: string, expectedHash?: string) {
  const revision = stage === 'delivery' ? project.revisions?.production : project.revisions?.[stage];
  const checkpoint = project.checkpoints?.[stage];
  assert(checkpoint?.status === 'approved', `${checkpoint?.title || stage} 尚未批准`);
  assert(revision && checkpoint.approvedHash === revision.hash, '批准后产物已变化，必须重新审核');
  if (expectedHash) assert(revision.hash === expectedHash, '产物版本已变化，请刷新后重新审核');
  return revision;
}

export function invalidateApprovals(project: any, stage: string, stages = ['plan', 'keyframes', 'storyboard', 'delivery']) {
  const index = stages.indexOf(checkpointIdFor(stage));
  if(index<0)return project;
  project.approvals = (project.approvals || []).filter((entry: any) => {const position=stages.indexOf(checkpointIdFor(entry.stage));return position>=0&&position<index});
  for (const id of stages.slice(index)) if (project.checkpoints?.[id]) {
    project.checkpoints[id] = {...project.checkpoints[id], status: 'pending', approvedHash: undefined, interactionId:undefined,expectedHash:undefined, invalidatedAt: new Date().toISOString()};
  }
  return project;
}

export function checkpointIdFor(stage: string) { return stage === 'production' ? 'delivery' : stage; }
