// 准备离线依赖（npm install 的 postinstall 自动执行，也可手动 `node scripts/fetch-vendor.mjs`）
// 把 JSZip、Tesseract.js 浏览器端脚本、WASM 核心从 node_modules 复制到 www/vendor，
// 并下载英文快速语言模型 eng.traineddata.gz（约 1.9MB）——这些二进制/大文件不打进 git 仓库，克隆后安装即可复现全离线运行。
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { fileURLToPath } from 'url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const nm = path.join(root, 'node_modules');

function copy(src, dest) {
  const s = path.join(root, src);
  const d = path.join(root, dest);
  if (!fs.existsSync(s)) { console.warn('[vendor] 缺少源文件（请先 npm install）:', src); return false; }
  fs.mkdirSync(path.dirname(d), { recursive: true });
  fs.copyFileSync(s, d);
  return true;
}

// 1) JSZip
copy('node_modules/jszip/dist/jszip.min.js', 'www/vendor/jszip.min.js');

// 2) Tesseract.js 浏览器端脚本与 LSTM 核心（SIMD + 普通两套，供低版本 WebView 回退）
const ocrFiles = [
  ['node_modules/tesseract.js/dist/tesseract.min.js', 'www/vendor/ocr/tesseract.min.js'],
  ['node_modules/tesseract.js/dist/worker.min.js', 'www/vendor/ocr/worker.min.js'],
  ['node_modules/tesseract.js-core/tesseract-core-simd-lstm.wasm.js', 'www/vendor/ocr/tesseract-core-simd-lstm.wasm.js'],
  ['node_modules/tesseract.js-core/tesseract-core-simd-lstm.wasm', 'www/vendor/ocr/tesseract-core-simd-lstm.wasm'],
  ['node_modules/tesseract.js-core/tesseract-core-lstm.wasm.js', 'www/vendor/ocr/tesseract-core-lstm.wasm.js'],
  ['node_modules/tesseract.js-core/tesseract-core-lstm.wasm', 'www/vendor/ocr/tesseract-core-lstm.wasm']
];
for (const [a, b] of ocrFiles) copy(a, b);

// 3) 英文快速模型（tessdata_fast 4.0.0）——以「未压缩」的 eng.traineddata 保存
//    注意：Android AAPT 会把 assets 里的 .gz 自动解压并去掉扩展名，因此运行时统一按 gzip:false 读取 eng.traineddata，
//    Tesseract worker 自身也会根据文件魔数自动识别是否 gzip，不受源文件是 .gz 还是未压缩影响。
const tessDir = path.join(root, 'www/vendor/tessdata');
const modelDest = path.join(tessDir, 'eng.traineddata');
fs.mkdirSync(tessDir, { recursive: true });
try { fs.unlinkSync(path.join(tessDir, 'eng.traineddata.gz')); } catch (e) {}
let needDownload = true;
if (fs.existsSync(modelDest)) {
  const st = fs.statSync(modelDest);
  needDownload = st.size < 900 * 1024;
}
if (needDownload) {
  // 前两个是 gzip 压缩的快速模型；第三个是未压缩的 tessdata_fast（tessdata_fast 约 4MB）
  const urls = [
    'https://tessdata.projectnaptha.com/4.0.0_fast/eng.traineddata.gz',
    'https://cdn.jsdelivr.net/npm/@tesseract.js-data/eng/4.0.0_fast/eng.traineddata.gz',
    'https://raw.githubusercontent.com/tesseract-ocr/tessdata_fast/main/eng.traineddata'
  ];
  let ok = false;
  for (const url of urls) {
    try {
      console.log('[vendor] 下载语言模型:', url);
      const res = await fetch(url, { redirect: 'follow' });
      if (!res.ok) { console.warn('  HTTP', res.status); continue; }
      let buf = Buffer.from(await res.arrayBuffer());
      if (buf.length < 500 * 1024) { console.warn('  文件过小，忽略 (' + buf.length + ' bytes)'); continue; }
      if (buf[0] === 0x1f && buf[1] === 0x8b) buf = zlib.gunzipSync(buf);
      fs.writeFileSync(modelDest, buf);
      console.log('[vendor] 模型已就绪:', (buf.length / 1048576).toFixed(2) + ' MB (未压缩，离线加载)');
      ok = true;
      break;
    } catch (e) {
      console.warn('  下载失败:', e.message);
    }
  }
  if (!ok) console.warn('[vendor] 语言模型下载失败：应用仍可运行，但手写识别不可用；可手动下载并解压 eng.traineddata 放到 www/vendor/tessdata/');
} else {
  console.log('[vendor] 语言模型已存在，跳过下载');
}

// 4) 课标 1600 词：若仓库未带词表（.gitignore 忽略 data/words-1600.json），从上游开源词表重新解析生成
function parseWordTable(md) {
  const words = [];
  for (const line of md.split(/\r?\n/)) {
    if (!line.startsWith('|')) continue;
    const cells = line.trim().replace(/^\||\|$/g, '').split('|').map(c => c.trim());
    if (cells.length < 4 || !/^\d+$/.test(cells[0])) continue;
    const idx = parseInt(cells[0], 10);
    let w = cells[1], ipa = cells[2], defn = cells[3];
    if (!w || !defn) continue;
    ipa = ipa.replace(/^\[|\]$/g, '').replace(']([', ' / [').replace(/[\[\]]/g, '').replace(/\s+/g, ' ').trim();
    if ((ipa.match(/\(/g) || []).length !== (ipa.match(/\)/g) || []).length) ipa = ipa.replace(/[()]/g, '');
    defn = defn.replace(/\s+/g, ' ').trim();
    const m = /^([a-zA-Z./& ]+?\.)/.exec(defn);
    words.push({ id: idx, word: w, phonetic: ipa, pos: m ? m[1].trim() : '', meaning: defn });
  }
  words.sort((a, b) => a.id - b.id);
  return words;
}
async function ensureWords() {
  const destRoot = path.join(root, 'data/words-1600.json');
  const destWww = path.join(root, 'www/data/words-1600.json');
  fs.mkdirSync(path.dirname(destRoot), { recursive: true });
  fs.mkdirSync(path.dirname(destWww), { recursive: true });
  if (!fs.existsSync(destRoot) || fs.statSync(destRoot).size < 50000) {
    const rel = encodeURIComponent('深圳中考英语词汇表.md');
    const urls = [
      'https://cdn.jsdelivr.net/gh/phenixluo/math-visualization@HEAD/dictionary/' + rel,
      'https://raw.githubusercontent.com/phenixluo/math-visualization/HEAD/dictionary/' + rel,
      'https://api.github.com/repos/phenixluo/math-visualization/contents/dictionary/' + rel + '?ref=HEAD'
    ];
    let md = '';
    for (const url of urls) {
      try {
        console.log('[vendor] 下载词表来源:', url);
        const res = await fetch(url, { headers: { 'User-Agent': 'xiaoyu-vocab-build', Accept: 'application/vnd.github.raw, text/markdown, text/plain, */*' } });
        if (!res.ok) { console.warn('  HTTP', res.status); continue; }
        const t = await res.text();
        if (t.length > 50000 && t.includes('|')) { md = t; break; }
      } catch (e) { console.warn('  下载失败:', e.message); }
    }
    if (!md) throw new Error('课标 1600 词下载失败，请检查网络后重试 npm run vendor');
    const words = parseWordTable(md);
    if (words.length < 1500) throw new Error('词表解析数量异常: ' + words.length);
    fs.writeFileSync(destRoot, JSON.stringify(words, null, 1));
    console.log('[vendor] 词表已生成:', words.length, '词');
  }
  fs.copyFileSync(destRoot, destWww);
}
await ensureWords();
