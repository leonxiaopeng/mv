import {accessSync, statSync, realpathSync} from 'node:fs';
import path from 'node:path';
import {assert} from '../../../../packages/shared/src/contracts.ts';
import {relativeAssetPath} from '../../../../packages/shared/src/assets.ts';

/** Validate newly added material against the project's allowed roots: the
 *  shared uploads directory and, for a user-picked workspace, that folder. */
export function validateUploadedMaterials(assets: any[], uploadsRoot: string | string[], known = new Set<string>()) {
  if (!assets?.length) return known;
  const roots = (Array.isArray(uploadsRoot) ? uploadsRoot : [uploadsRoot]).map(root => realpathSync(root));
  for (const asset of assets || []) {
    const relative = relativeAssetPath(asset);
    assert(typeof asset?.name === 'string' && path.basename(asset.name) === asset.name, '新增素材格式错误');
    assert(!known.has(relative), '重复素材路径：' + relative);
    const file = realpathSync(String(asset.path || ''));
    assert(roots.some(root => file.startsWith(root + path.sep)), '素材必须来自项目工作目录或工作台上传');
    assert(statSync(file).isFile(), '素材必须是普通文件');
    accessSync(file);
    known.add(relative);
  }
  return known;
}
