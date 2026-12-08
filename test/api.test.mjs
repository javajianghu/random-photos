import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 8399;
const BASE = `http://127.0.0.1:${PORT}`;

let photosDir;
let dataDir;
let child;

async function req(method, url, body, cookie) {
  const res = await fetch(BASE + url, {
    method,
    headers: {
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try { data = await res.json(); } catch { /* 二进制响应 */ }
  return { status: res.status, data, headers: res.headers };
}

async function waitReady(timeoutMs = 30000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try {
      const r = await req('GET', '/api/status');
      if (r.status === 200) return;
    } catch { /* 尚未启动 */ }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('服务启动超时');
}

before(async () => {
  photosDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rp-photos-'));
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rp-data-'));
  const sharp = (await import('sharp')).default;
  const now = Date.now();
  for (let i = 0; i < 12; i++) {
    const svg = `<svg width="120" height="90" xmlns="http://www.w3.org/2000/svg"><rect width="120" height="90" fill="hsl(${i * 30},60%,50%)"/></svg>`;
    const file = path.join(photosDir, `img-${String(i).padStart(2, '0')}.jpg`);
    await sharp(Buffer.from(svg)).jpeg().toFile(file);
    const t = new Date(now - i * 60000);
    fs.utimesSync(file, t, t);
  }
  child = spawn(process.execPath, [path.join(ROOT, 'server/index.js')], {
    env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', RP_DATA_DIR: dataDir, RP_PHOTO_DIR: photosDir },
    stdio: 'ignore',
  });
  await waitReady();
});

after(() => {
  if (child) child.kill();
  fs.rmSync(photosDir, { recursive: true, force: true });
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('状态与总数', async () => {
  const r = await req('GET', '/api/status');
  assert.equal(r.status, 200);
  assert.equal(r.data.total, 12);
  assert.equal(r.data.scanning, false);
});

test('随机返回有效照片', async () => {
  const seen = new Set();
  for (let i = 0; i < 30; i++) {
    const r = await req('GET', '/api/random?sort=time_desc');
    assert.equal(r.status, 200);
    assert.ok(r.data.photo.rel.startsWith('img-'));
    assert.ok(r.data.photo.rank >= 0 && r.data.photo.rank < 12);
    seen.add(r.data.photo.rel);
  }
  assert.ok(seen.size >= 5, '30 次随机应覆盖多张不同照片');
});

test('随机排除当前照片：多张时绝不返回同一张', async () => {
  let prev = null;
  for (let i = 0; i < 40; i++) {
    const url = prev
      ? `/api/random?sort=time_desc&exclude=${encodeURIComponent(prev)}`
      : '/api/random?sort=time_desc';
    const r = await req('GET', url);
    assert.equal(r.status, 200);
    if (prev) assert.notEqual(r.data.photo.rel, prev, '排除后不应返回同一张');
    prev = r.data.photo.rel;
  }
});

test('时间排序窗口：最新在前且连续', async () => {
  const r = await req('GET', '/api/window?rel=img-05.jpg&sort=time_desc&limit=3');
  assert.equal(r.status, 200);
  assert.equal(r.data.total, 12);
  assert.equal(r.data.anchorIndex, 5);
  assert.deepEqual(r.data.photos.map((p) => p.rel), [
    'img-02.jpg', 'img-03.jpg', 'img-04.jpg', 'img-05.jpg', 'img-06.jpg', 'img-07.jpg', 'img-08.jpg',
  ]);
  assert.equal(r.data.startIndex, 2);
});

test('名称排序与按序号取窗口', async () => {
  const r = await req('GET', '/api/window?index=0&sort=name_asc&limit=2');
  assert.equal(r.status, 200);
  assert.equal(r.data.photos[0].rel, 'img-00.jpg');
  assert.equal(r.data.photos.length, 2);
  assert.equal(r.data.startIndex, 0);
});

test('按序号取窗口为精确切片：起点与条数一致，相邻窗口不重叠', async () => {
  const a = await req('GET', '/api/window?index=0&sort=time_desc&limit=5');
  const b = await req('GET', '/api/window?index=5&sort=time_desc&limit=5');
  const c = await req('GET', '/api/window?index=10&sort=time_desc&limit=5');
  assert.equal(a.data.startIndex, 0);
  assert.equal(b.data.startIndex, 5);
  assert.equal(c.data.startIndex, 10);
  assert.equal(a.data.photos.length, 5);
  assert.equal(b.data.photos.length, 5);
  assert.equal(c.data.photos.length, 2); // 尾部不足 limit 时只返回剩余
  const all = [...a.data.photos, ...b.data.photos, ...c.data.photos];
  assert.equal(new Set(all.map((p) => p.rel)).size, 12, '拼接完整列表不应有重复照片');
  all.forEach((p, i) => assert.equal(p.rank, i, '序号应连续'));
  // 中间切片：起点必须是请求的 index，而不是被钳到 0
  const mid = await req('GET', '/api/window?index=8&sort=time_desc&limit=3');
  assert.equal(mid.data.startIndex, 8);
  assert.deepEqual(mid.data.photos.map((p) => p.rel), ['img-08.jpg', 'img-09.jpg', 'img-10.jpg']);
});

test('缩略图与原图可访问', async () => {
  const r = await req('GET', '/api/random');
  const p = r.data.photo;
  const thumb = await fetch(`${BASE}${p.thumb}?rel=${encodeURIComponent(p.rel)}`);
  assert.equal(thumb.status, 200);
  assert.ok((await thumb.arrayBuffer()).byteLength > 100);
  const full = await fetch(BASE + p.full);
  assert.equal(full.status, 200);
});

test('路径穿越被拒绝', async () => {
  const r = await req('GET', '/api/file/..%2F..%2Fetc%2Fpasswd');
  assert.ok(r.status === 400 || r.status === 404);
});

test('重命名：成功、同扩展名校验、冲突', async () => {
  const ok = await req('POST', '/api/rename', { rel: 'img-11.jpg', newName: 'renamed.jpg' });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.photo.rel, 'renamed.jpg');
  assert.ok(fs.existsSync(path.join(photosDir, 'renamed.jpg')));

  const badExt = await req('POST', '/api/rename', { rel: 'renamed.jpg', newName: 'x.png' });
  assert.equal(badExt.status, 400);

  const conflict = await req('POST', '/api/rename', { rel: 'renamed.jpg', newName: 'img-00.jpg' });
  assert.equal(conflict.status, 409);

  const back = await req('POST', '/api/rename', { rel: 'renamed.jpg', newName: 'img-11.jpg' });
  assert.equal(back.status, 200);
});

test('删除：移入废纸篓并从索引移除', async () => {
  // 等待目录监听把重命名产生的事件同步完（awaitWriteFinish 300ms + 余量），
  // 否则旧路径可能被重新插入索引导致总数断言偏差
  await new Promise((r) => setTimeout(r, 900));
  const r = await req('POST', '/api/delete', { rel: 'img-10.jpg' });
  assert.equal(r.status, 200);
  assert.equal(r.data.trashed, true);
  assert.equal(r.data.total, 11);
  assert.ok(!fs.existsSync(path.join(photosDir, 'img-10.jpg')));
  const again = await req('POST', '/api/delete', { rel: 'img-10.jpg' });
  assert.equal(again.status, 404);
});
