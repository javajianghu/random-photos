import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const PROJECT_ROOT = path.resolve(__dirname, '..');

// 运行期数据（配置、索引、缩略图缓存）统一放在 data/，已在 .gitignore 中排除
export const DATA_DIR = process.env.RP_DATA_DIR
  ? path.resolve(process.env.RP_DATA_DIR)
  : path.join(PROJECT_ROOT, 'data');
export const THUMB_DIR = path.join(DATA_DIR, 'thumbs');
export const DB_PATH = path.join(DATA_DIR, 'index.db');
export const CONFIG_PATH = path.join(DATA_DIR, 'config.json');
export const DIST_DIR = path.join(PROJECT_ROOT, 'dist');

fs.mkdirSync(THUMB_DIR, { recursive: true });

export const PORT = Number(process.env.PORT || 8321);
export const HOST = process.env.HOST || '0.0.0.0';
export const PASSWORD = process.env.RP_PASSWORD || '';

export const IMAGE_EXTS = new Set([
  '.jpg', '.jpeg', '.png', '.webp', '.gif', '.bmp', '.tif', '.tiff', '.avif',
]);
export const THUMB_SIZE = Number(process.env.RP_THUMB_SIZE || 512);
export const SCAN_BATCH = 500;
export const WATCH_DEBOUNCE_MS = 300;

// 读取照片目录列表：优先 photoDirs 数组；兼容旧的单目录 photoDir 字段。
// 统一去空白、去重，保持用户填写顺序（顺序决定内部路径前缀）。
export function loadConfig() {
  let raw = null;
  try {
    raw = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
  } catch { /* 无配置文件时回退环境变量 */ }
  let dirs;
  let recursive = true;
  if (raw) {
    recursive = raw.recursive !== false;
    if (Array.isArray(raw.photoDirs)) {
      dirs = raw.photoDirs;
    } else if (typeof raw.photoDir === 'string' && raw.photoDir.trim()) {
      dirs = [raw.photoDir];
    } else {
      dirs = [];
    }
  } else {
    const env = process.env.RP_PHOTO_DIR || '';
    dirs = env ? env.split(path.delimiter) : [];
  }
  const seen = new Set();
  const photoDirs = [];
  for (const d of dirs) {
    if (typeof d !== 'string') continue;
    const t = d.trim();
    if (!t || seen.has(t)) continue;
    seen.add(t);
    photoDirs.push(t);
  }
  return { photoDirs, recursive };
}

export function saveConfig(cfg) {
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(cfg, null, 2));
}

export function isImageFile(name) {
  return IMAGE_EXTS.has(path.extname(name).toLowerCase());
}
