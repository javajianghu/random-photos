import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 8397;
const BASE = `http://127.0.0.1:${PORT}`;

let dirA;
let dirB;
let dataDir;
let child;

async function req(method, url, body) {
  const res = await fetch(BASE + url, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try { data = await res.json(); } catch { /* 二进制响应 */ }
  return { status: res.status, data };
}

async function waitReady(timeoutMs = 30000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try { const r = await req('GET', '/api/status'); if (r.status === 200) return; } catch { /* 尚未启动 */ }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('服务启动超时');
}

async function makePhoto(file, hue) {
  const sharp = (await import('sharp')).default;
  const svg = `<svg width="120" height="90" xmlns="http://www.w3.org/2000/svg"><rect width="120" height="90" fill="hsl(${hue},60%,50%)"/></svg>`;
  await sharp(Buffer.from(svg)).jpeg().toFile(file);
}

before(async () => {
  dirA = fs.mkdtempSync(path.join(os.tmpdir(), 'rp-multi-a-'));
  dirB = fs.mkdtempSync(path.join(os.tmpdir(), 'rp-multi-b-'));
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rp-multi-data-'));
  // 两个目录故意放同名相对路径 dup.jpg，验证多目录唯一键不互相覆盖
  await makePhoto(path.join(dirA, 'dup.jpg'), 0);
  await makePhoto(path.join(dirA, 'a-only.jpg'), 60);
  await makePhoto(path.join(dirB, 'dup.jpg'), 120);
  await makePhoto(path.join(dirB, 'b-only.jpg'), 180);
  fs.mkdirSync(path.join(dirB, 'sub'));
  await makePhoto(path.join(dirB, 'sub', 'nested.jpg'), 240);
  child = spawn(process.execPath, [path.join(ROOT, 'server/index.js')], {
    env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', RP_DATA_DIR: dataDir, RP_PHOTO_DIR: `${dirA}${path.delimiter}${dirB}` },
    stdio: 'ignore',
  });
  await waitReady();
});

after(() => {
  if (child) child.kill();
  for (const d of [dirA, dirB, dataDir]) fs.rmSync(d, { recursive: true, force: true });
});

test('多目录启动：总数为两目录之和且同名路径不冲突', async () => {
  const r = await req('GET', '/api/status');
  assert.equal(r.status, 200);
  assert.equal(r.data.total, 5);
  assert.deepEqual(r.data.photoDirs, [dirA, dirB]);
});

test('多目录 DTO 保留前缀并返回所属根目录', async () => {
  const r = await req('GET', '/api/window?index=0&sort=name_asc&limit=10');
  assert.equal(r.status, 200);
  const rels = r.data.photos.map((p) => p.rel);
  assert.ok(rels.includes('0:dup.jpg'));
  assert.ok(rels.includes('1:dup.jpg'));
  for (const p of r.data.photos) {
    const idx = Number(p.rel.split(':')[0]);
    assert.equal(p.root, [dirA, dirB][idx]);
  }
});

test('跨目录原图与缩略图可访问', async () => {
  for (const rel of ['0:dup.jpg', '1:dup.jpg', '1:sub/nested.jpg']) {
    const full = await fetch(`${BASE}/api/file/${encodeURIComponent(rel)}`);
    assert.equal(full.status, 200, rel);
    assert.ok((await full.arrayBuffer()).byteLength > 100);
  }
  const r = await req('GET', '/api/random');
  const p = r.data.photo;
  const thumb = await fetch(`${BASE}${p.thumb}?rel=${encodeURIComponent(p.rel)}`);
  assert.equal(thumb.status, 200);
});

test('多目录路径穿越被拒绝', async () => {
  const r = await req('GET', `/api/file/${encodeURIComponent('0:../../etc/passwd')}`);
  assert.ok(r.status === 400 || r.status === 404);
  const bad = await req('GET', `/api/file/${encodeURIComponent('9:x.jpg')}`);
  assert.ok(bad.status === 400 || bad.status === 404);
});

test('多目录重命名保留来源前缀', async () => {
  const ok = await req('POST', '/api/rename', { rel: '1:b-only.jpg', newName: 'b-renamed.jpg' });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.photo.rel, '1:b-renamed.jpg');
  assert.ok(fs.existsSync(path.join(dirB, 'b-renamed.jpg')));
  assert.ok(!fs.existsSync(path.join(dirA, 'b-renamed.jpg')));
});

test('PUT 多目录配置：去重并重新扫描', async () => {
  const r = await req('PUT', '/api/config', { photoDirs: [dirA, dirB, dirA], recursive: true });
  assert.equal(r.status, 200);
  const cfg = await req('GET', '/api/config');
  assert.deepEqual(cfg.data.photoDirs, [dirA, dirB]);
});

test('PUT 兼容旧单目录字段', async () => {
  const r = await req('PUT', '/api/config', { photoDir: dirA, recursive: true });
  assert.equal(r.status, 200);
  const cfg = await req('GET', '/api/config');
  assert.deepEqual(cfg.data.photoDirs, [dirA]);
  const st = await req('GET', '/api/status');
  assert.equal(st.data.total, 2);
  // 单目录时对外恢复裸相对路径
  const w = await req('GET', '/api/window?index=0&sort=name_asc&limit=5');
  assert.ok(w.data.photos.every((p) => !p.rel.includes(':')));
});

test('PUT 空目录列表被拒绝', async () => {
  const r = await req('PUT', '/api/config', { photoDirs: [], recursive: true });
  assert.equal(r.status, 400);
});

test('PUT 不存在的目录被拒绝', async () => {
  const r = await req('PUT', '/api/config', { photoDirs: [path.join(dataDir, 'no-such-dir')], recursive: true });
  assert.equal(r.status, 400);
});