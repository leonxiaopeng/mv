import {assert} from '../../../../packages/shared/src/contracts.ts';
import {approvalFor} from './domain.ts';

export function assertExportable(project: any) {
  const revision = approvalFor(project, 'delivery');
  assert(revision.artifact, '成片尚未生成');
  return revision;
}
