import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { THUMB_DIR, THUMB_SIZE } from './config.js';

sharp.cache({ memory: 64, files: 0 });
sharp.concurrency(1);

// 简单信号量：同时最多 4 个缩略图任务，避免大图库下 CPU/内存被打满
const MAX_JOBS = 4;
let active = 0;
const queue = [];

function acquire() {
  if (active < MAX_JOBS) {
    active++;
    return Promise.resolve();
  }
  return new Promise((resolve) => queue.push(resolve));
}

function release() {
  const next = queue.shift();
  if (next) next();
  else active--;
}

export async function getThumb(absPath, key) {
  const file = path.join(THUMB_DIR, `${key}.webp`);
  try {
    await fs.promises.access(file);
    return file;
  } catch { /* 未缓存，继续生成 */ }
  await acquire();
  try {
    try {
      await fs.promises.access(file);
      return file;
    } catch { /* 双重检查 */ }
    const tmp = `${file}.tmp-${process.pid}`;
    await sharp(absPath, { failOn: 'none' })
      .rotate()
      .resize(THUMB_SIZE, THUMB_SIZE, { fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 80 })
      .toFile(tmp);
    await fs.promises.rename(tmp, file);
    return file;
  } finally {
    release();
  }
}
