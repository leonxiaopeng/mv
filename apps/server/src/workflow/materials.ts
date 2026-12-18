import {accessSync, statSync, realpathSync} from 'node:fs';
import path from 'node:path';
import {assert} from '../../../../packages/shared/src/contracts.ts';
import {relativeAssetPath} from '../../../../packages/shared/src/assets.ts';

export function validateUploadedMaterials(assets: any[], uploadsRoot: string, known = new Set<string>()) {
  if (!assets?.length) return known;
  const root = realpathSync(uploadsRoot);
  for (const asset of assets || []) {
    const relative = relativeAssetPath(asset);
    assert(typeof asset?.name === 'string' && path.basename(asset.name) === asset.name, '新增素材格式错误');
    assert(!known.has(relative), '重复素材路径：' + relative);
    const file = realpathSync(String(asset.path || ''));
    assert(file.startsWith(root + path.sep), '素材必须通过工作台上传');
    assert(statSync(file).isFile(), '素材必须是普通文件');
    accessSync(file);
    known.add(relative);
  }
  return known;
}
