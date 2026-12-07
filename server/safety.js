import path from 'node:path';
import fs from 'node:fs';

// 所有文件操作必须落在已配置的照片根目录内，防止路径穿越
export function resolveWithin(root, rel) {
  if (!root || typeof rel !== 'string' || rel.length === 0) return null;
  if (path.isAbsolute(rel)) return null;
  const abs = path.resolve(root, rel);
  const normRoot = path.resolve(root);
  if (abs !== normRoot && !abs.startsWith(normRoot + path.sep)) return null;
  if (rel.split(/[/\\]/).some((seg) => seg === '..' || seg === '')) return null;
  return abs;
}

// 多目录：内部相对路径形如 "<目录序号>:<目录内相对路径>"。
// 按序号定位对应根目录后，复用单根校验防穿越；序号非法或越界一律拒绝。
export function splitRel(rel) {
  if (typeof rel !== 'string') return null;
  const i = rel.indexOf(':');
  if (i <= 0) return null;
  const idx = Number(rel.slice(0, i));
  if (!Number.isInteger(idx) || idx < 0) return null;
  const inner = rel.slice(i + 1);
  if (!inner) return null;
  return { idx, inner };
}

export function resolveWithinRoots(roots, rel) {
  const parts = splitRel(rel);
  if (!parts || !Array.isArray(roots) || parts.idx >= roots.length) return null;
  const root = roots[parts.idx];
  if (!root) return null;
  return resolveWithin(root, parts.inner);
}

export async function statOrNull(p) {
  try {
    return await fs.promises.stat(p);
  } catch {
    return null;
  }
}
