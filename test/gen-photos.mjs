// 生成一组带时间差的测试照片：node test/gen-photos.mjs <目录> [数量]
import path from 'node:path';
import fs from 'node:fs';
import sharp from 'sharp';

const dir = process.argv[2] || path.resolve('data/test-photos');
const n = Number(process.argv[3] || 24);
fs.mkdirSync(path.join(dir, 'sub'), { recursive: true });

const now = Date.now();
for (let i = 0; i < n; i++) {
  const hue = (i * 37) % 360;
  const svg = `<svg width="800" height="600" xmlns="http://www.w3.org/2000/svg">
    <rect width="800" height="600" fill="hsl(${hue},60%,45%)"/>
    <circle cx="${120 + (i * 53) % 560}" cy="${100 + (i * 97) % 400}" r="90" fill="hsl(${(hue + 120) % 360},70%,65%)"/>
    <text x="40" y="560" font-size="48" fill="#fff" font-family="sans-serif">photo-${String(i).padStart(3, '0')}</text>
  </svg>`;
  const sub = i % 5 === 4 ? 'sub/' : '';
  const file = path.join(dir, sub, `photo-${String(i).padStart(3, '0')}.jpg`);
  await sharp(Buffer.from(svg)).jpeg({ quality: 85 }).toFile(file);
  const t = new Date(now - i * 3600 * 1000);
  fs.utimesSync(file, t, t);
}
console.log(`已生成 ${n} 张测试照片 → ${dir}`);
