// 由 resources/icon.png 生成：安卓桌面图标（方形 / 圆形 / 自适应前景）、启动图以及应用内 logo 与 favicon
// 用法：node scripts/make-icons.mjs（无 android 目录时只生成 www/img）
import fs from 'fs';
import sharp from 'sharp';

const SRC = ['resources/icon.png', 'resources/icon.jpg'].find(p => fs.existsSync(p));
if (!SRC) {
  console.log('[make-icons] 未找到 resources/icon.png，跳过图标生成');
  process.exit(0);
}

const SIZES = { mdpi: 48, hdpi: 72, xhdpi: 96, xxhdpi: 144, xxxhdpi: 192 };
const FG_SIZES = { mdpi: 108, hdpi: 162, xhdpi: 216, xxhdpi: 324, xxxhdpi: 432 };
const RES = 'android/app/src/main/res';

// 1) 找出 logo 实际内容的外接框（去掉四周白边）
const { data, info } = await sharp(SRC).flatten({ background: '#ffffff' }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
let minX = info.width, minY = info.height, maxX = -1, maxY = -1;
for (let y = 0; y < info.height; y++) {
  for (let x = 0; x < info.width; x++) {
    const i = (y * info.width + x) * 3;
    const lum = data[i] * 0.3 + data[i + 1] * 0.59 + data[i + 2] * 0.11;
    if (lum < 235) {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
}
if (maxX < 0) {
  console.error('[make-icons] 图标图片为空');
  process.exit(1);
}
const pad = Math.round(Math.max(maxX - minX, maxY - minY) * 0.02);
const left = Math.max(0, minX - pad);
const top = Math.max(0, minY - pad);
const right = Math.min(info.width - 1, maxX + pad);
const bottom = Math.min(info.height - 1, maxY + pad);
const box = { left, top, width: right - left + 1, height: bottom - top + 1 };
const logoBuffer = await sharp(SRC).flatten({ background: '#ffffff' }).extract(box).png().toBuffer();
const logoAspect = box.width / box.height;

// 2) 在 size×size 画布上居中绘制 logo：ratio 为 logo 宽度占比；bg: white（白底方形）| circle（白底圆形，圆外透明）| transparent
async function renderIcon(size, ratio, bg) {
  const targetW = Math.max(1, Math.round(size * ratio));
  const targetH = Math.max(1, Math.round(targetW / logoAspect));
  const logo = await sharp(logoBuffer)
    .resize({ width: targetW, height: targetH, fit: 'inside', background: { r: 255, g: 255, b: 255, alpha: 0 } })
    .png().toBuffer();
  const lm = await sharp(logo).metadata();
  const layers = [];
  if (bg === 'circle') {
    layers.push({
      input: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="' + size + '" height="' + size + '"><circle cx="' + (size / 2) + '" cy="' + (size / 2) + '" r="' + (size / 2) + '" fill="#ffffff"/></svg>'),
      left: 0, top: 0
    });
  }
  layers.push({ input: logo, left: Math.round((size - lm.width) / 2), top: Math.round((size - lm.height) / 2) });
  const bgColor = bg === 'transparent'
    ? { r: 0, g: 0, b: 0, alpha: 0 }
    : { r: 255, g: 255, b: 255, alpha: 1 };
  return sharp({ create: { width: size, height: size, channels: 4, background: bgColor } })
    .composite(layers).png().toBuffer();
}

// 3) 安卓图标
if (fs.existsSync(RES)) {
  for (const [k, size] of Object.entries(SIZES)) {
    const dir = RES + '/mipmap-' + k;
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(dir + '/ic_launcher.png', await renderIcon(size, 0.78, 'white'));
    fs.writeFileSync(dir + '/ic_launcher_round.png', await renderIcon(size, 0.66, 'circle'));
  }
  for (const [k, size] of Object.entries(FG_SIZES)) {
    const dir = RES + '/mipmap-' + k;
    fs.mkdirSync(dir, { recursive: true });
    // 自适应图标安全区约为 66/108，这里取 0.56 留出余量
    fs.writeFileSync(dir + '/ic_launcher_foreground.png', await renderIcon(size, 0.56, 'transparent'));
  }
  // 启动图：白底居中 logo
  for (const dirName of fs.readdirSync(RES)) {
    const f = RES + '/' + dirName + '/splash.png';
    if (!fs.existsSync(f)) continue;
    try {
      const m = await sharp(f).metadata();
      const w = m.width || 480, h = m.height || 320;
      const logoW = Math.round(Math.min(w, h) * 0.42);
      const logoH = Math.max(1, Math.round(logoW / logoAspect));
      const logo = await sharp(logoBuffer).resize({ width: logoW, height: logoH, fit: 'inside' }).png().toBuffer();
      const lm = await sharp(logo).metadata();
      await sharp({ create: { width: w, height: h, channels: 3, background: { r: 255, g: 255, b: 255 } } })
        .composite([{ input: logo, left: Math.round((w - lm.width) / 2), top: Math.round((h - lm.height) / 2) }])
        .png().toFile(f);
    } catch (e) { console.warn('[make-icons] splash 处理失败', dirName, e.message); }
  }
  console.log('[make-icons] 安卓图标与启动图已生成');
}

// 4) 应用内 logo / favicon（白底圆形）
fs.mkdirSync('www/img', { recursive: true });
fs.writeFileSync('www/img/logo.png', await renderIcon(256, 0.64, 'circle'));
fs.writeFileSync('www/img/favicon.png', await renderIcon(64, 0.64, 'circle'));
console.log('[make-icons] www/img/logo.png、www/img/favicon.png 已生成');
