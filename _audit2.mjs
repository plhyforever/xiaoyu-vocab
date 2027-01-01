import { chromium } from 'playwright-core';
const browser = await chromium.launch({ executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true, args: ['--no-sandbox'] });
const page = await (await browser.newContext({ viewport: { width: 390, height: 780 } })).newPage();
const errors = [];
page.on('pageerror', e => errors.push(e.message));
await page.goto('http://127.0.0.1:8765/index.html', { waitUntil: 'load' });
await page.waitForTimeout(500);

// 1) 大批量导入的 id 冲突率
const dup = await page.evaluate(() => {
  const lines = [];
  for (let i = 0; i < 4000; i++) lines.push('zz' + i + ' 测试词' + i);
  XY.store.set('customWords', []);
  XY.store.set('progress', {});
  const added = XY.store.importWords(lines.join('\n'), true, { name: '压测词库' });
  const ids = new Set(added.map(w => w.id));
  return { added: added.length, unique: ids.size, dup: added.length - ids.size };
});
console.log('ID_DUP', JSON.stringify(dup));

// 2) TSV 第二列是词性时的解析
const pos = await page.evaluate(() => XY.store.parseWords('ability\tn.\t能力；才能\nabroad\t/ə\'brɔːd/\t到国外'));
console.log('TSV_POS', JSON.stringify(pos));

// 3) 识别失败时是否给「写对了」入口
await page.evaluate(() => {
  XY.store.set('customWords', []);
  localStorage.removeItem('xyv.progress');
  XY.store.setSettings({ defaultMode: 'hand', handOCR: true, autoSpeakNew: false, autoSpeak: false });
  XY.app.openStudy('learn');
  const s = XY.views.study.sessionState;
  s.recogResult = { error: '识别失败：引擎超时' };
  XY.app.render();
});
await page.waitForTimeout(150);
const errBtns = await page.evaluate(() => Array.from(document.querySelectorAll('button')).map(b => b.id || b.textContent.trim()));
console.log('RECOG_ERR_BTNS', JSON.stringify(errBtns.filter(x => /mark-ok|giveup/.test(x))));

// 4) 词库页「加载更多」是否重建搜索框
await page.evaluate(() => XY.app.navigate('words'));
await page.waitForTimeout(200);
const loadmore = await page.evaluate(() => {
  XY.store.setSettings({ shuffle: false });
  const search = document.getElementById('word-search');
  search.focus();
  const before = document.getElementById('word-search');
  const more = document.getElementById('load-more');
  if (!more) return { hasMore: false };
  more.click();
  const after = document.getElementById('word-search');
  return { hasMore: true, rebuilt: before !== after, focused: document.activeElement === after };
});
console.log('LOAD_MORE', JSON.stringify(loadmore));

// 5) 浏览器语音无兜底：模拟 start 后引擎卡死
const voiceStuck = await page.evaluate(async () => {
  const events = { start: [] };
  window.SpeechRecognition = class {
    constructor() { this.lang = ''; }
    start() { events.start.push(1); } // 永不回调 onend/onresult
    stop() {} abort() {}
  };
  let ended = null;
  XY.voice.start({ onEnd: (t, e) => { ended = { t, e }; } });
  return { active: XY.voice.isListening() };
});
console.log('VOICE_STUCK', JSON.stringify(voiceStuck));

console.log('PAGE_ERRORS', JSON.stringify(errors));
await browser.close();
