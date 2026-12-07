import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { DB_PATH } from './config.js';

// 只存元数据（路径/文件名/大小/时间），不读图片内容；
// 10 万行约几十 MB，随机与排序都在 SQL 层完成，内存占用与目录大小无关。
const db = new DatabaseSync(DB_PATH);
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA synchronous = NORMAL;
  CREATE TABLE IF NOT EXISTS photos (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    rel TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    dir TEXT NOT NULL,
    size INTEGER NOT NULL DEFAULT 0,
    mtime INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS idx_photos_time ON photos (mtime DESC, name COLLATE NOCASE DESC, id DESC);
  CREATE INDEX IF NOT EXISTS idx_photos_name ON photos (name COLLATE NOCASE ASC, id ASC);
`);

const q = {
  count: db.prepare('SELECT COUNT(*) AS n FROM photos'),
  randomId: db.prepare('SELECT id FROM photos LIMIT 1 OFFSET ?'),
  randomIdExclude: db.prepare('SELECT id FROM photos WHERE rel != ? LIMIT 1 OFFSET ?'),
  byId: db.prepare('SELECT * FROM photos WHERE id = ?'),
  byRel: db.prepare('SELECT * FROM photos WHERE rel = ?'),
  upsert: db.prepare(`
    INSERT INTO photos (rel, name, dir, size, mtime) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(rel) DO UPDATE SET name = excluded.name, dir = excluded.dir,
      size = excluded.size, mtime = excluded.mtime
  `),
  remove: db.prepare('DELETE FROM photos WHERE rel = ?'),
  removeDir: db.prepare("DELETE FROM photos WHERE rel = ? OR rel LIKE ? ESCAPE '\\'"),
  clear: db.prepare('DELETE FROM photos'),
  rankTime: db.prepare(`
    SELECT COUNT(*) AS n FROM photos
    WHERE mtime > ? OR (mtime = ? AND name > ? COLLATE NOCASE)
       OR (mtime = ? AND name = ? COLLATE NOCASE AND id > ?)
  `),
  rankTimeAsc: db.prepare(`
    SELECT COUNT(*) AS n FROM photos
    WHERE mtime < ? OR (mtime = ? AND name < ? COLLATE NOCASE)
       OR (mtime = ? AND name = ? COLLATE NOCASE AND id < ?)
  `),
  rankName: db.prepare(`
    SELECT COUNT(*) AS n FROM photos
    WHERE name > ? COLLATE NOCASE OR (name = ? COLLATE NOCASE AND id > ?)
  `),
  rankNameDesc: db.prepare(`
    SELECT COUNT(*) AS n FROM photos
    WHERE name < ? COLLATE NOCASE OR (name = ? COLLATE NOCASE AND id < ?)
  `),
};

const SORTS = {
  time_desc: {
    order: 'mtime DESC, name COLLATE NOCASE DESC, id DESC',
    rank: (row) => q.rankTime.get(row.mtime, row.mtime, row.name, row.mtime, row.name, row.id).n,
  },
  time_asc: {
    order: 'mtime ASC, name COLLATE NOCASE ASC, id ASC',
    rank: (row) => q.rankTimeAsc.get(row.mtime, row.mtime, row.name, row.mtime, row.name, row.id).n,
  },
  name_asc: {
    order: 'name COLLATE NOCASE ASC, id ASC',
    rank: (row) => q.rankName.get(row.name, row.name, row.id).n,
  },
  name_desc: {
    order: 'name COLLATE NOCASE DESC, id DESC',
    rank: (row) => q.rankNameDesc.get(row.name, row.name, row.id).n,
  },
};

const windowStmts = new Map();
function windowStmt(sort, hasDir) {
  const key = `${sort}|${hasDir ? 1 : 0}`;
  if (!windowStmts.has(key)) {
    const where = hasDir ? "WHERE rel = ? OR rel LIKE ? ESCAPE '\\'" : '';
    windowStmts.set(
      key,
      db.prepare(`SELECT * FROM photos ${where} ORDER BY ${SORTS[sort].order} LIMIT ? OFFSET ?`)
    );
  }
  return windowStmts.get(key);
}

function countStmt(hasDir) {
  return hasDir
    ? db.prepare("SELECT COUNT(*) AS n FROM photos WHERE rel = ? OR rel LIKE ? ESCAPE '\\'")
    : q.count;
}

export function escapeLike(s) {
  return s.replace(/[\\%_]/g, (c) => '\\' + c);
}

function dirArgs(rel) {
  return [rel, escapeLike(rel) + '/%'];
}

export function count(dir) {
  return dir ? countStmt(true).get(...dirArgs(dir)).n : q.count.get().n;
}

export function upsert(rel, stat) {
  q.upsert.run(rel, path.basename(rel), path.dirname(rel), stat.size, Math.floor(stat.mtimeMs));
}

export function remove(rel) {
  q.remove.run(rel);
}

export function removeDir(rel) {
  q.removeDir.run(rel, escapeLike(rel) + '/%');
}

export function clear() {
  q.clear.run();
}

export function getByRel(rel) {
  return q.byRel.get(rel) || null;
}

// 按行号均匀抽样：每张照片概率相同（旧的按 id 阈值取「下一张」会严重偏向大 id 段），
// excludeRel 用于避免随机到当前这张；只有一张照片时排除后为空，仍返回它。
export function randomPhoto(excludeRel = null) {
  const n = q.count.get().n;
  if (!n) return null;
  if (excludeRel != null && n > 1) {
    const hit = q.randomIdExclude.get(excludeRel, Math.floor(Math.random() * (n - 1)));
    if (hit) return q.byId.get(hit.id) || null;
  }
  const hit = q.randomId.get(Math.floor(Math.random() * n));
  return hit ? q.byId.get(hit.id) || null : null;
}

export function rankOf(row, sort) {
  const s = SORTS[sort];
  return s ? s.rank(row) : 0;
}

// 以某张照片为锚点取前后窗口：向前/向后各取 limit 条，按排序拼接。
// anchorOverride 用于「按序号取窗口」，避免虚拟锚点参与排序比较产生边界错误。
export function windowAround(row, sort, limit, dir, anchorOverride = null) {
  const anchor = anchorOverride !== null ? anchorOverride : rankOf(row, sort);
  const total = count(dir);
  const start = Math.max(0, anchor - limit);
  const end = Math.min(total, anchor + limit + 1);
  const stmt = windowStmt(SORTS[sort] ? sort : 'time_desc', Boolean(dir));
  const rows = dir
    ? stmt.all(...dirArgs(dir), end - start, start)
    : stmt.all(end - start, start);
  return { rows, anchor, total };
}

// 按排序后的序号直接取行（用于「跳转到第 N 张」）
const atStmts = new Map();
export function rowsAt(sort, offset, limit, dir) {
  const key = `${sort}|${dir ? 1 : 0}`;
  if (!atStmts.has(key)) {
    const s = SORTS[sort] || SORTS.time_desc;
    const where = dir ? "WHERE rel = ? OR rel LIKE ? ESCAPE '\\'" : '';
    atStmts.set(key, db.prepare(`SELECT * FROM photos ${where} ORDER BY ${s.order} LIMIT ? OFFSET ?`));
  }
  const stmt = atStmts.get(key);
  return dir ? stmt.all(...dirArgs(dir), limit, offset) : stmt.all(limit, offset);
}

// 缩略图缓存键：路径 + 修改时间 + 大小，文件一变缓存自动失效
export function thumbKey(rel, mtime, size) {
  return crypto.createHash('sha1').update(`${rel}|${mtime}|${size}`).digest('hex').slice(0, 24);
}
