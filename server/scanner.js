import path from 'node:path';
import fs from 'node:fs';
import chokidar from 'chokidar';
import { isImageFile, SCAN_BATCH, WATCH_DEBOUNCE_MS } from './config.js';
import * as db from './db.js';

export const state = {
  roots: [],
  recursive: true,
  scanning: false,
  scanned: 0,
  total: 0,
  lastError: '',
};

let watchers = [];

export async function* walk(dir, recursive) {
  let entries;
  try {
    entries = await fs.promises.readdir(dir, { withFileTypes: true });
  } catch (err) {
    state.lastError = `无法读取目录 ${dir}: ${err.message}`;
    return;
  }
  for (const ent of entries) {
    if (ent.name.startsWith('.')) continue;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      if (recursive) yield* walk(full, recursive);
    } else if (ent.isFile() && isImageFile(ent.name)) {
      yield full;
    }
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 首次全量扫描：分批写入，批间让出事件循环，10 万张也不会卡死服务。
// 多目录时 rel 带 "<目录序号>:" 前缀，保证不同目录的同名相对路径互不覆盖。
export async function fullScan(roots, recursive) {
  state.scanning = true;
  state.scanned = 0;
  state.lastError = '';
  db.clear();
  try {
    let batch = [];
    for (let i = 0; i < roots.length; i++) {
      const root = roots[i];
      for await (const full of walk(root, recursive)) {
        const rel = `${i}:${path.relative(root, full)}`;
        try {
          const st = await fs.promises.stat(full);
          batch.push([rel, st]);
        } catch { /* 扫描瞬间被移走的文件，跳过 */ }
        if (batch.length >= SCAN_BATCH) {
          for (const [r, st] of batch) db.upsert(r, st);
          state.scanned += batch.length;
          batch = [];
          await sleep(0);
        }
      }
    }
    for (const [r, st] of batch) db.upsert(r, st);
    state.scanned += batch.length;
    state.total = db.count();
  } finally {
    state.scanning = false;
  }
  return state.total;
}

function startWatchers(roots, recursive) {
  stopWatcher();
  for (let i = 0; i < roots.length; i++) {
    const root = roots[i];
    const watcher = chokidar.watch(root, {
      ignored: (p) => path.basename(p).startsWith('.'),
      ignoreInitial: true,
      depth: recursive ? undefined : 0,
      awaitWriteFinish: { stabilityThreshold: WATCH_DEBOUNCE_MS, pollInterval: 100 },
    });
    const onFile = async (full) => {
      if (!isImageFile(path.basename(full))) return;
      const rel = `${i}:${path.relative(root, full)}`;
      try {
        const st = await fs.promises.stat(full);
        db.upsert(rel, st);
      } catch {
        db.remove(rel);
      }
      state.total = db.count();
    };
    const onRemove = (full) => {
      db.remove(`${i}:${path.relative(root, full)}`);
      state.total = db.count();
    };
    const onDirRemove = (full) => {
      db.removeDir(`${i}:${path.relative(root, full)}`);
      state.total = db.count();
    };
    watcher
      .on('add', onFile)
      .on('change', onFile)
      .on('unlink', onRemove)
      .on('unlinkDir', onDirRemove)
      .on('error', (err) => { state.lastError = String(err && err.message || err); });
    watchers.push(watcher);
  }
}

export function stopWatcher() {
  for (const w of watchers) w.close().catch(() => {});
  watchers = [];
}

export async function applyRoots(roots, recursive) {
  stopWatcher();
  state.roots = roots;
  state.recursive = recursive;
  if (!roots.length) {
    db.clear();
    state.total = 0;
    return;
  }
  await fullScan(roots, recursive);
  startWatchers(roots, recursive);
}