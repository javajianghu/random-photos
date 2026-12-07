// 无头浏览器端到端自检：node test/ui.mjs [baseUrl]
// 需要服务已启动（npm start），会真实执行重命名与删除（移入废纸篓）。
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const BASE = process.argv[2] || 'http://127.0.0.1:8321';

// 优先使用本机已缓存的 headless 浏览器，避免重复下载
function findCachedBrowser() {
  const cache = path.join(os.homedir(), 'Library/Caches/ms-playwright');
  if (!fs.existsSync(cache)) return null;
  for (const dir of fs.readdirSync(cache)) {
    if (!dir.startsWith('chromium_headless_shell-') && !dir.startsWith('chromium-')) continue;
    for (const sub of ['chrome-headless-shell-mac-arm64/chrome-headless-shell', 'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing', 'chrome-mac/Chromium.app/Contents/MacOS/Chromium']) {
      const p = path.join(cache, dir, sub);
      if (fs.existsSync(p)) return p;
    }
  }
  return null;
}
const results = [];
const errors = [];
let failed = false;

function check(name, ok, detail = '') {
  results.push(`${ok ? '✔' : '✖'} ${name}${detail ? ' — ' + detail : ''}`);
  if (!ok) failed = true;
}

const executablePath = process.env.CHROME_PATH || findCachedBrowser();
const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push(String(e)));

try {
  await page.goto(BASE, { waitUntil: 'networkidle' });
  await page.waitForSelector('#heroImg[src]', { timeout: 15000 });
  await page.waitForFunction(() => {
    const img = document.getElementById('heroImg');
    return img && img.complete && img.naturalWidth > 0;
  }, { timeout: 15000 });
  check('页面加载并显示照片', true);
  check('顶部状态显示照片总数', /24 张照片/.test(await page.textContent('#status')), await page.textContent('#status'));

  // 随机
  const name0 = await page.textContent('#photoName');
  let changed = false;
  for (let i = 0; i < 6 && !changed; i++) {
    await page.click('#randomBtn');
    await page.waitForTimeout(300);
    changed = (await page.textContent('#photoName')) !== name0;
  }
  check('随机按钮切换照片', changed);

  // 上一张 / 下一张：按时间排序编号相邻
  await page.click('#nextBtn');
  await page.waitForTimeout(300);
  const n1 = await page.textContent('#photoName');
  await page.click('#prevBtn');
  await page.waitForTimeout(300);
  const n2 = await page.textContent('#photoName');
  const num = (s) => Number((s.match(/photo-(\d+)/) || [])[1]);
  check('下一张/上一张相邻切换', Math.abs(num(n1) - num(n2)) === 1, `${n2} -> ${n1} -> ${n2}`);

  // 查看大图
  await page.click('#openBtn');
  await page.waitForSelector('.pswp--open', { timeout: 8000 });
  check('查看器打开', true);
  // DOM 中第一个 .pswp__img 可能是尚未设置 src 的预加载元素，需等待任一图片真正加载
  await page.waitForFunction(() =>
    [...document.querySelectorAll('.pswp--open .pswp__img')].some((i) => i.complete && i.naturalWidth > 0),
  { timeout: 10000 });
  check('查看器内图片加载', true);

  // 滚轮缩放：PhotoSwipe 放大时会提高渲染分辨率，scale 保持 1、位移变化；
  // 当前幻灯片容器不一定是 DOM 中第一个，需比较全部容器的变换
  const allTransforms = () => page.evaluate(() =>
    [...document.querySelectorAll('.pswp--open .pswp__zoom-wrap')].map((z) => z.style.transform).join(' || '));
  const zoomBefore = await allTransforms();
  await page.mouse.move(640, 450);
  await page.mouse.wheel(0, -600);
  await page.waitForTimeout(600);
  const zoomAfter = await allTransforms();
  check('滚轮放大生效', zoomBefore !== zoomAfter, `${zoomBefore} -> ${zoomAfter}`);
  await page.mouse.wheel(0, 600);
  await page.waitForTimeout(400);

  // 查看器内左右切换
  const capBefore = await page.textContent('.pswp__photo-caption');
  await page.keyboard.press('ArrowRight');
  await page.waitForTimeout(600);
  const capAfter = await page.textContent('.pswp__photo-caption');
  check('查看器内键盘切换', capBefore !== capAfter, `${capBefore} -> ${capAfter}`);

  // Esc 关闭
  await page.keyboard.press('Escape');
  await page.waitForSelector('.pswp--open', { state: 'detached', timeout: 8000 });
  check('Esc 关闭查看器', true);

  // 排序切换：锚点照片保持不变，但序号应变为它在新排序下的位置
  const nameBeforeSort = await page.textContent('#photoName');
  await page.selectOption('#sortSelect', 'name_asc');
  await page.waitForTimeout(600);
  const nameAfterSort = await page.textContent('#photoName');
  const locAfterSort = await page.textContent('#photoLoc');
  const expectedRank = nameAfterSort.startsWith('photo-')
    ? Number(nameAfterSort.match(/photo-(\d+)/)[1]) + 1
    : null;
  check('排序切换保持当前照片', nameBeforeSort === nameAfterSort, nameAfterSort);
  check('排序后序号正确', expectedRank !== null && locAfterSort.includes(`第 ${expectedRank} /`), locAfterSort);

  // 重命名
  await page.click('#renameBtn');
  await page.waitForSelector('#renameDialog[open]');
  await page.fill('#renameInput', 'photo-renamed.jpg');
  await page.click('#renameForm button[type=submit]');
  await page.waitForTimeout(600);
  check('重命名生效', (await page.textContent('#photoName')) === 'photo-renamed.jpg');

  // 删除（移入废纸篓）
  page.once('dialog', (d) => d.accept());
  await page.click('#deleteBtn');
  await page.waitForTimeout(800);
  const toastText = await page.textContent('#toast');
  const statusText = await page.textContent('#status');
  check('删除提示已移入废纸篓', /废纸篓/.test(toastText), toastText);
  check('删除后总数变为 23', /23 张照片/.test(statusText), statusText);

  check('页面无运行时错误', errors.length === 0, errors.join(' | ').slice(0, 500));
} catch (err) {
  check('执行异常', false, String(err).slice(0, 300));
  if (errors.length) results.push('页面错误: ' + errors.join(' | ').slice(0, 500));
} finally {
  await browser.close();
}

console.log(results.join('\n'));
process.exit(failed ? 1 : 0);
