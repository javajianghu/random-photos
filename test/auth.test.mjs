import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 8398;
const BASE = `http://127.0.0.1:${PORT}`;
const PASSWORD = 'test-pass-123';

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
  try { data = await res.json(); } catch { /* 忽略 */ }
  return { status: res.status, data, headers: res.headers };
}

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rp-auth-'));
  child = spawn(process.execPath, [path.join(ROOT, 'server/index.js')], {
    env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', RP_DATA_DIR: dataDir, RP_PASSWORD: PASSWORD },
    stdio: 'ignore',
  });
  const t0 = Date.now();
  while (Date.now() - t0 < 30000) {
    try {
      const r = await req('GET', '/api/auth-state');
      if (r.status === 200) return;
    } catch { /* 尚未启动 */ }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('服务启动超时');
});

after(() => {
  if (child) child.kill();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('未登录访问接口被拦截', async () => {
  const r = await req('GET', '/api/status');
  assert.equal(r.status, 401);
});

test('错误密码被拒绝', async () => {
  const r = await req('POST', '/api/login', { password: 'wrong' });
  assert.equal(r.status, 403);
});

test('正确登录后放行', async () => {
  const r = await req('POST', '/api/login', { password: PASSWORD });
  assert.equal(r.status, 200);
  const setCookie = r.headers.get('set-cookie');
  assert.ok(setCookie && setCookie.includes('rp_session='));
  const cookie = setCookie.split(';')[0];
  const s = await req('GET', '/api/status', null, cookie);
  assert.equal(s.status, 200);
});
