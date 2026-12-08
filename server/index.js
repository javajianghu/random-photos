import path from 'node:path';
import fs from 'node:fs';
import { execFile } from 'node:child_process';
import express from 'express';
import trash from 'trash';
import {
  PORT, HOST, PASSWORD, DIST_DIR, IMAGE_EXTS, loadConfig, saveConfig,
} from './config.js';
import { authMiddleware, checkPassword, createToken, SESSION_COOKIE, SESSION_TTL_MS } from './auth.js';
import { resolveWithin, resolveWithinRoots, splitRel, statOrNull } from './safety.js';
import * as db from './db.js';
import { state, applyRoots } from './scanner.js';
import { getThumb } from './thumbs.js';

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '64kb' }));

let config = loadConfig();

const SORT_KEYS = new Set(['time_desc', 'time_asc', 'name_asc', 'name_desc']);

// 单目录时对外仍用裸相对路径（兼容旧前端/旧调用）；多目录时保留 "<序号>:" 前缀以区分来源。
function displayRel(rel) {
  if (state.roots.length <= 1) {
    const parts = splitRel(rel);
    return parts ? parts.inner : rel;
  }
  return rel;
}

function photoDto(row, rank) {
  const parts = splitRel(row.rel);
  const inner = parts ? parts.inner : row.rel;
  const rel = displayRel(row.rel);
  const innerDir = path.dirname(inner);
  return {
    rel,
    name: row.name,
    dir: innerDir === '.' ? '' : innerDir,
    root: parts ? (state.roots[parts.idx] || '') : '',
    size: row.size,
    mtime: row.mtime,
    rank,
    thumb: `/api/thumb/${db.thumbKey(row.rel, row.mtime, row.size)}`,
    full: `/api/file/${encodeURIComponent(rel)}`,
  };
}

// 把对外相对路径归一为内部带前缀形式：多目录原样；单目录补 "0:"（兼容裸路径）。
function toInternalRel(rel) {
  if (typeof rel !== 'string' || !rel) return null;
  if (state.roots.length <= 1) {
    const parts = splitRel(rel);
    if (parts) return parts.idx === 0 ? rel : null;
    return `0:${rel}`;
  }
  return splitRel(rel) ? rel : null;
}

function resolvePhotoPath(rel) {
  const internal = toInternalRel(rel);
  if (!internal) return null;
  return resolveWithinRoots(state.roots, internal);
}

function requirePhoto(rel, res) {
  const internal = toInternalRel(rel);
  const abs = internal ? resolveWithinRoots(state.roots, internal) : null;
  if (!abs) {
    res.status(400).json({ error: '非法路径' });
    return null;
  }
  const row = db.getByRel(internal);
  if (!row) {
    res.status(404).json({ error: '照片不在索引中，可能已被移除' });
    return null;
  }
  return { abs, row, internal };
}

app.post('/api/login', (req, res) => {
  if (!PASSWORD) return res.json({ ok: true, authRequired: false });
  const { password } = req.body || {};
  if (!checkPassword(password)) {
    return res.status(403).json({ error: '密码错误' });
  }
  const secure = req.secure || req.headers['x-forwarded-proto'] === 'https';
  res.setHeader('Set-Cookie',
    `${SESSION_COOKIE}=${createToken()}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}${secure ? '; Secure' : ''}`);
  res.json({ ok: true });
});

app.get('/api/auth-state', (req, res) => {
  res.json({ authRequired: Boolean(PASSWORD) });
});

app.use('/api', authMiddleware);

app.get('/api/config', (req, res) => {
  res.json({
    photoDirs: config.photoDirs,
    photoDir: config.photoDirs[0] || '',
    recursive: config.recursive,
    authRequired: Boolean(PASSWORD),
    platform: process.platform,
    sortDefault: 'time_desc',
    exts: [...IMAGE_EXTS],
  });
});

app.put('/api/config', async (req, res) => {
  const { photoDirs, photoDir, recursive } = req.body || {};
  let list;
  if (Array.isArray(photoDirs)) {
    list = photoDirs;
  } else if (typeof photoDir === 'string') {
    list = [photoDir];
  } else {
    return res.status(400).json({ error: '请填写至少一个照片目录的绝对路径' });
  }
  const dirs = [];
  const seen = new Set();
  for (const d of list) {
    if (typeof d !== 'string' || !d.trim()) continue;
    const dir = path.resolve(d.trim());
    if (seen.has(dir)) continue;
    const st = await statOrNull(dir);
    if (!st || !st.isDirectory()) {
      return res.status(400).json({ error: `目录不存在或不可读：${dir}` });
    }
    seen.add(dir);
    dirs.push(dir);
  }
  if (!dirs.length) {
    return res.status(400).json({ error: '请填写至少一个照片目录的绝对路径' });
  }
  config = { photoDirs: dirs, recursive: recursive !== false };
  saveConfig(config);
  try {
    await applyRoots(config.photoDirs, config.recursive);
    res.json({ ok: true, total: db.count() });
  } catch (err) {
    res.status(500).json({ error: `扫描失败：${err.message}` });
  }
});

app.post('/api/rescan', async (req, res) => {
  if (!state.roots.length) return res.status(400).json({ error: '尚未设置照片目录' });
  try {
    await applyRoots(state.roots, state.recursive);
    res.json({ ok: true, total: db.count() });
  } catch (err) {
    res.status(500).json({ error: `扫描失败：${err.message}` });
  }
});

app.get('/api/status', (req, res) => {
  res.json({
    photoDirs: state.roots,
    photoDir: state.roots.join('、'),
    recursive: state.recursive,
    scanning: state.scanning,
    scanned: state.scanned,
    total: db.count(),
    lastError: state.lastError,
  });
});

app.get('/api/random', (req, res) => {
  const sort = SORT_KEYS.has(req.query.sort) ? req.query.sort : 'time_desc';
  const exclude = typeof req.query.exclude === 'string' && req.query.exclude ? req.query.exclude : null;
  const row = db.randomPhoto(toInternalRel(exclude));
  if (!row) return res.status(404).json({ error: '目录里没有照片，请先在设置中指定照片目录' });
  res.json({ photo: photoDto(row, db.rankOf(row, sort)), total: db.count(), sort });
});

app.get('/api/window', (req, res) => {
  const sort = SORT_KEYS.has(req.query.sort) ? req.query.sort : 'time_desc';
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 20));
  const dir = typeof req.query.dir === 'string' && req.query.dir ? toInternalRel(req.query.dir) : null;
  let anchor = null;
  let anchorOverride = null;
  if (typeof req.query.rel === 'string' && req.query.rel) {
    anchor = db.getByRel(toInternalRel(req.query.rel));
    if (!anchor) return res.status(404).json({ error: '锚点照片不在索引中' });
  } else if (req.query.index !== undefined) {
    // 按序号精确切片：从 index 开始、最多返回 limit 条。
    // 不能复用 windowAround 的锚点语义（起点会被钳到 0、尾部多取一条），
    // 否则翻页延伸时返回的片段与已有窗口重叠，拼接后出现重复照片。
    const idx = Math.max(0, Number(req.query.index) || 0);
    const total = db.count(dir);
    if (idx >= total) return res.status(404).json({ error: '序号超出范围' });
    const rows = db.rowsAt(sort, idx, Math.min(limit, total - idx), dir);
    return res.json({
      sort,
      total,
      anchorIndex: idx,
      startIndex: idx,
      photos: rows.map((r, i) => photoDto(r, idx + i)),
    });
  } else {
    anchor = db.randomPhoto();
  }
  if (!anchor && anchorOverride === null) return res.status(404).json({ error: '目录里没有照片' });
  const { rows, anchor: rank, total } = db.windowAround(anchor, sort, limit, dir, anchorOverride);
  const startIndex = Math.max(0, rank - limit);
  res.json({
    sort,
    total,
    anchorIndex: rank,
    startIndex,
    photos: rows.map((r, i) => photoDto(r, startIndex + i)),
  });
});

app.get('/api/thumb/:key', async (req, res) => {
  const key = req.params.key;
  if (!/^[a-f0-9]{24}$/.test(key)) return res.status(400).end();
  const rel = typeof req.query.rel === 'string' ? req.query.rel : '';
  const internal = toInternalRel(rel);
  const abs = internal ? resolveWithinRoots(state.roots, internal) : null;
  if (!abs) return res.status(400).json({ error: '非法路径' });
  const st = await statOrNull(abs);
  if (!st || !st.isFile()) return res.status(404).json({ error: '文件不存在' });
  const expect = db.thumbKey(internal, Math.floor(st.mtimeMs), st.size);
  if (expect !== key) return res.status(410).json({ error: '缩略图已过期，请刷新' });
  try {
    const file = await getThumb(abs, key);
    res.setHeader('Cache-Control', 'private, max-age=86400');
    res.sendFile(file);
  } catch (err) {
    res.status(500).json({ error: `缩略图生成失败：${err.message}` });
  }
});

app.get('/api/file/*', async (req, res) => {
  const rel = decodeURIComponent(req.params[0] || '');
  const abs = resolvePhotoPath(rel);
  if (!abs) return res.status(400).json({ error: '非法路径' });
  const st = await statOrNull(abs);
  if (!st || !st.isFile()) return res.status(404).json({ error: '文件不存在' });
  res.setHeader('Cache-Control', 'private, max-age=3600');
  res.sendFile(abs);
});

app.post('/api/rename', async (req, res) => {
  const { rel, newName } = req.body || {};
  const hit = requirePhoto(rel, res);
  if (!hit) return;
  if (typeof newName !== 'string' || !newName.trim()) {
    return res.status(400).json({ error: '新文件名不能为空' });
  }
  const name = newName.trim();
  if (/[/\\]/.test(name) || name === '.' || name === '..' || name.startsWith('.')) {
    return res.status(400).json({ error: '文件名不能包含路径分隔符，也不能以点开头' });
  }
  const oldExt = path.extname(hit.row.name).toLowerCase();
  const newExt = path.extname(name).toLowerCase();
  if (newExt !== oldExt) {
    return res.status(400).json({ error: `为保持格式一致，扩展名必须仍是 ${oldExt}` });
  }
  const colon = hit.internal.indexOf(':');
  const newRel = `${hit.internal.slice(0, colon)}:${path.join(path.dirname(hit.internal.slice(colon + 1)), name)}`;
  const newAbs = resolveWithinRoots(state.roots, newRel);
  if (!newAbs) return res.status(400).json({ error: '非法路径' });
  if (await statOrNull(newAbs)) {
    return res.status(409).json({ error: '同一目录下已存在同名文件' });
  }
  try {
    await fs.promises.rename(hit.abs, newAbs);
    db.remove(hit.internal);
    const st = await fs.promises.stat(newAbs);
    db.upsert(newRel, st);
    const row = db.getByRel(newRel);
    res.json({ ok: true, photo: photoDto(row, db.rankOf(row, 'time_desc')) });
  } catch (err) {
    res.status(500).json({ error: `重命名失败：${err.message}` });
  }
});

app.post('/api/delete', async (req, res) => {
  const { rel } = req.body || {};
  const hit = requirePhoto(rel, res);
  if (!hit) return;
  try {
    await trash(hit.abs);
    db.remove(hit.internal);
    res.json({ ok: true, trashed: true, total: db.count() });
  } catch (err) {
    res.status(500).json({ error: `移入废纸篓失败：${err.message}` });
  }
});

app.post('/api/reveal', (req, res) => {
  const { rel } = req.body || {};
  const hit = requirePhoto(rel, res);
  if (!hit) return;
  if (process.platform !== 'darwin') {
    return res.status(400).json({ error: '在访达中显示仅支持照片目录位于 macOS 本机的情况' });
  }
  execFile('open', ['-R', hit.abs], (err) => {
    if (err) return res.status(500).json({ error: `打开访达失败：${err.message}` });
    res.json({ ok: true });
  });
});

if (fs.existsSync(path.join(DIST_DIR, 'index.html'))) {
  app.use(express.static(DIST_DIR));
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api/')) return next();
    res.sendFile(path.join(DIST_DIR, 'index.html'));
  });
}

app.use((err, req, res, next) => {
  console.error(err);
  if (res.headersSent) return next(err);
  res.status(500).json({ error: '服务内部错误' });
});

async function main() {
  const valid = [];
  for (const dir of config.photoDirs) {
    const st = await statOrNull(dir);
    if (st && st.isDirectory()) {
      valid.push(dir);
    } else {
      console.warn(`[random-photos] 配置的照片目录不存在：${dir}`);
    }
  }
  if (valid.length) {
    await applyRoots(valid, config.recursive);
    console.log(`[random-photos] 索引完成：${db.count()} 张照片（${valid.join('、')}）`);
  } else {
    // 没有有效目录时清掉上次运行残留的索引，避免页面显示无法访问的旧照片
    await applyRoots([], true);
  }
  const server = app.listen(PORT, HOST, () => {
    console.log(`[random-photos] 服务已启动：http://localhost:${PORT}`);
    if (!PASSWORD) console.log('[random-photos] 未设置 RP_PASSWORD，当前无需登录（部署到服务器时建议设置）');
  });
  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      console.error(`[random-photos] 端口 ${PORT} 已被占用：可能已有一个实例在运行。`);
      console.error(`  查看占用进程：lsof -i:${PORT}`);
      console.error(`  或换端口启动：PORT=8322 npm start`);
    } else {
      console.error('[random-photos] 启动失败：', err);
    }
    process.exit(1);
  });
}

main().catch((err) => {
  console.error('启动失败：', err);
  process.exit(1);
});