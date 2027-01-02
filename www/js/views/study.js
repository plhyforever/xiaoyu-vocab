(function () {
  const XY = window.XY = window.XY || {};
  const ui = XY.ui;
  const TITLES = { learn: '学习新词', review: '复习', dictation: '默写', shaky: '不熟词加练', cram: '总复习' };
  const MODES = [['card', '卡片记忆'], ['en2cn', '看英说中'], ['cn2en', '看中拼英'], ['hand', '手写默写'], ['voice', '语音拼写']];
  const state = {
    kind: null,          // 'learn' | 'review' | 'dictation' | 'shaky'
    extraCount: null,    // 本轮额外学习的新词数量（“再学 10 个”）
    cramWords: null,     // 总复习：由词库页随机抽取好的单词列表
    queue: [],
    idx: 0,
    revealed: false,
    sessionReviewed: 0,
    sessionCorrect: 0,
    repeatCount: {},   // 本轮每个词的重排次数，避免同一个词一直答错导致队列无限增长
    _completedFired: false, // 本轮 onReviewComplete 是否已触发（只触发一次）
    _sessionId: 0,     // 会话序号：每次 startSession 递增，用于丢弃跨会话的异步 OCR / 语音回调
    _epoch: 0,         // 渲染纪元：每次渲染 +1，用于丢弃旧 DOM 上的过期点击
    input: '',
    lastFeedback: null,  // 上一词判定反馈；下一张卡片顶部展示，不打断流程
    // 手写模式状态：笔画用 0-1 归一化坐标保存，旋转/缩放后仍能重绘，不丢笔迹
    strokes: [],
    recognizing: false,
    recogStatus: '',
    recogResult: null,
    judge: null,         // 手写/语音判分结果 { ok, got, target, rating, type }；展示判定并等待点「下一词」
    voice: { listening: false, status: '', text: '', raw: '', level: 0, error: '', diag: '' }, // 语音拼写状态
    mode: null,          // 本轮手动选择的模式（null = 用设置里的默认模式）
    handOrient: null,    // 'landscape' | 'portrait'
    _orientApplied: null,
    _spokenKey: null,
    engine: 'idle',      // 'idle' | 'loading' | 'ready'
    engineStatus: '',
    _skipRestart: false
  };
  let canvasRef = null;
  let resizeObs = null;

  function currentMode() {
    if (state.kind === 'dictation') return state.mode === 'voice' ? 'voice' : 'hand';
    return state.mode || XY.store.getSettings().defaultMode || 'card';
  }
  function answerText(word, mode) { return mode === 'en2cn' ? meaningText(word) : word.word; }
  // 释义本身带了词性前缀（如 "n.能力；才能"），展示时去掉前缀、由词性标签单独呈现
  function meaningText(word) {
    let m = String(word.meaning || '');
    const p = String(word.pos || '');
    if (p && m.startsWith(p)) m = m.slice(p.length).trim();
    else m = m.replace(/^[a-zA-Z./& ]+\.\s*/, '');
    return m || String(word.meaning || '');
  }

  // ===== 横屏 / 竖屏（Capacitor ScreenOrientation 原生插件，浏览器环境自动降级） =====
  function getOrientationPlugin() {
    const cap = window.Capacitor;
    if (!cap) return null;
    try {
      if (cap.Plugins && cap.Plugins.ScreenOrientation) return cap.Plugins.ScreenOrientation;
      if (typeof cap.registerPlugin === 'function') return cap.registerPlugin('ScreenOrientation');
    } catch (e) {}
    return null;
  }
  async function orient(target) { // 'landscape' | 'portrait' | 'auto'
    try {
      const plugin = getOrientationPlugin();
      if (plugin && typeof plugin.lock === 'function') {
        if (target === 'auto') { if (typeof plugin.unlock === 'function') await plugin.unlock(); }
        else await plugin.lock({ orientation: target });
        return true;
      }
    } catch (e) { console.warn('[orientation] native failed', e); }
    try {
      if (target === 'auto') {
        if (screen.orientation && screen.orientation.unlock) screen.orientation.unlock();
        return true;
      }
      if (screen.orientation && screen.orientation.lock) { await screen.orientation.lock(target); return true; }
    } catch (e) { /* 浏览器未全屏时会被拒绝，忽略；布局仍由 CSS 自适应 */ }
    return false;
  }
  function syncOrientation(mode) {
    if (mode === 'hand') {
      if (state._orientApplied === 'hand') return;
      state._orientApplied = 'hand';
      const s = XY.store.getSettings();
      state.handOrient = s.handLandscape ? 'landscape' : 'portrait';
      orient(state.handOrient);
    } else if (state._orientApplied) {
      state._orientApplied = null;
      state.handOrient = null;
      orient('auto');
    }
  }

  // ===== 答案校验 =====
  function normalize(s) { return String(s || '').toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]/g, ''); }

  // 「看英说中」中文释义候选：去词性标记、按义项拆分、展开括号（到(在)国外 → 到国外 / 在国外）
  function cnVariants(meaning) {
    const out = new Set();
    const push = s => { const n = normalize(s); if (n) out.add(n); };
    let text = String(meaning || '').toLowerCase()
      .replace(/[a-z]{1,6}\s*[.．]\s*/g, ' ')
      .replace(/[&＆]/g, ' ');
    // 括号内的顿号/逗号先保护起来，避免义项拆分时把括号内容切断
    text = text.replace(/[\(（]([^\)）]*)[\)）]/g, (m, c) => '(' + c.replace(/[;；,，、\/\s]+/g, '') + ')');
    text.split(/[\s;；,，、\/]+/).filter(Boolean).forEach(seg => {
      const parens = [];
      const mark = '\u0001';
      const masked = seg.replace(/[\(（]([^\)）]*)[\)）]/g, (m, c) => { parens.push(c); return mark; });
      push(masked.split(mark).join(''));                          // 去掉括号内容：到国外 / 接受
      push(masked.split(mark).join(parens.join('')));             // 保留括号内容：接受建议邀请等
      if (parens.length === 1) {
        const cn = normalize(parens[0]);
        if (cn.length >= 1 && cn.length <= 2) {
          const pos = masked.indexOf(mark);
          if (pos > 0) push(masked.slice(0, pos - 1) + cn + masked.slice(pos + 1)); // 括号内容替换前一字：在国外
        }
      }
    });
    // 整句释义（去标点）也作为候选：如「在……上面 adv.在上面」→ 在上面在上面、「袋；包」→ 袋包
    push(text);
    return Array.from(out);
  }
  function isSubseq(short, long) {
    if (!short) return false;
    let i = 0;
    for (const ch of long) {
      if (ch === short[i]) i++;
      if (i === short.length) return true;
    }
    return false;
  }
  // 中文作答判定：与任一义项相同、互为包含，或用户所写是某个义项按顺序的缩写（在……上面 写「在上」也算对）
  function matchCnMeaning(word, val) {
    const raw = normalize(val);
    if (!raw) return false;
    // 用户可能用「和 / 与 / 或 / 及」把几个义项连起来写（如「能力和才能」），去掉连词再比一次
    const tries = [raw];
    const joined = raw.replace(/[和与或及]/g, '');
    if (joined && joined !== raw) tries.push(joined);
    const variants = cnVariants(word.meaning);
    for (const u of tries) {
      for (const t of variants) {
        if (t === u) return true;
        if (u.length >= 2 && t.includes(u)) return true;
        if (t.length >= 2 && u.length - t.length <= 1 && u.includes(t)) return true;
        if (u.length >= 2 && isSubseq(u, t)) return true;
      }
    }
    return false;
  }
  function checkAnswer(word, text, mode) {
    const val = String(text || '').trim();
    if (!val) return false;
    if (mode === 'en2cn') return matchCnMeaning(word, val);
    if (mode === 'cn2en') {
      const raw = String(word.word || '');
      const target = normalize(raw.replace(/\(.*?\)/g, ''));
      const alt = normalize(raw);
      const got = normalize(val);
      return !!target && (got === target || got === alt);
    }
    return false;
  }

  function startSession() {
    state._sessionId++;
    const kind = state.kind || 'review';
    if (kind === 'cram') {
      // 总复习：使用词库页随机抽好的词表（不受到期时间与启用开关限制）
      state.queue = (state.cramWords || []).slice();
      XY.srs._surprise = new Set();
    } else {
      const opts = { scope: kind };
      if (kind === 'learn' && state.extraCount != null) opts.count = state.extraCount;
      state.queue = XY.srs.buildQueue(opts);
    }
    state.idx = 0;
    state.revealed = false;
    state.sessionReviewed = 0;
    state.sessionCorrect = 0;
    state.repeatCount = {};
    state._completedFired = false;
    state.input = '';
    state.lastFeedback = null;
    state._spokenKey = null;
    resetHandState();
  }
  function resetVoiceState() {
    if (XY.voice && state.voice && state.voice.listening) XY.voice.cancel();
    state.voice = { listening: false, status: '', text: '', raw: '', level: 0, error: '', diag: '' };
  }
  function resetHandState() {
    state.strokes = [];
    state.recognizing = false;
    state.recogStatus = '';
    state.recogResult = null;
    state.judge = null;
    resetVoiceState();
  }

  function rate(rating, epoch) {
    // 渲染纪元守卫：卡片渲染序号递增，旧 DOM 上残留的点击（如快速双击）会被判定过期并忽略，
    // 避免误把下一张卡直接评分
    if (epoch != null && epoch !== state._epoch) return;
    const word = state.queue[state.idx];
    if (!word) return;
    const settings = XY.store.getSettings();
    const prev = XY.store.getRecord(word.id);
    const rec = XY.srs.rate(word.id, rating);
    if (!rec) return;
    state.sessionReviewed++;
    if (rating === 'known') state.sessionCorrect++;
    state.revealed = false;
    state.input = '';
    resetHandState();
    state.idx++;
    // 记忆类流程（学习/复习/不熟词加练）在本轮内趁热重复；默写与总复习保持用户选定的词数，不在本轮重复插词
    // 同一个词本轮最多重排 2 次，避免一直答错时队列无限增长、永远走不完
    const repeatable = state.kind === 'learn' || state.kind === 'review' || state.kind === 'shaky';
    const repeats = state.repeatCount[word.id] || 0;
    if (repeatable && repeats < 2) {
      let again = false;
      if (rating === 'forgot') {
        // 忘了：本轮末尾再出现一次，之后按短时步骤复查
        state.queue.push(word);
        again = true;
      } else if (rating === 'fuzzy') {
        state.queue.splice(Math.min(state.idx + 2, state.queue.length), 0, word);
        again = true;
      } else if (rec.learning) {
        // 处于短时巩固：隔几张卡再出现，趁热反复
        state.queue.splice(Math.min(state.idx + 4, state.queue.length), 0, word);
        again = true;
      }
      if (again) state.repeatCount[word.id] = repeats + 1;
    }
    if (prev && prev.shaky && !rec.shaky) {
      ui.toast('连续答对 ' + settings.shakyGraduate + ' 次，已移出不熟单词集：' + word.word);
    } else if (rec.shaky && (!prev || !prev.shaky)) {
      ui.toast('已加入不熟单词集：' + word.word);
    }
    if (state.idx >= state.queue.length || (state.kind !== 'cram' && state.sessionReviewed >= settings.dailyReviewLimit)) {
      // 每轮只通知一次完成（达到上限或队列走完先到者为准），避免超过上限后每评一词都重复触发
      if (!state._completedFired) {
        state._completedFired = true;
        XY.plugins.callHook('onReviewComplete', { reviewed: state.sessionReviewed, kind: state.kind });
      }
    }
    XY.app.render();
  }

  function open(kind, opts) {
    opts = opts || {};
    state.kind = TITLES[kind] ? kind : 'review';
    state.extraCount = opts.count != null ? opts.count : null;
    state.cramWords = (state.kind === 'cram' && Array.isArray(opts.words)) ? opts.words.slice() : null;
    state.mode = null;
    state._spokenKey = null;
    state._skipRestart = true;
    startSession();
    XY.app.navigate('study');
  }

  function exitStudy() {
    const remaining = state.queue.length - state.idx;
    if (state.sessionReviewed > 0 && remaining > 0) {
      ui.confirm('退出本次' + (TITLES[state.kind] || '学习') + '？已完成的进度会保留。', () => XY.app.navigate('home'));
    } else {
      XY.app.navigate('home');
    }
  }

  // ===== 判定反馈条 =====
  function feedbackHTML() {
    const f = state.lastFeedback;
    if (!f) return '';
    let text;
    if (f.type === 'hand') {
      text = f.ok
        ? '✓ 识别正确：<b>' + ui.esc(f.got) + '</b>'
        : (f.got
          ? '✗ 识别为 <b>' + ui.esc(f.got) + '</b>，答案 <b>' + ui.esc(f.target) + '</b> · 已记为忘了'
          : '✗ 没写出来，答案 <b>' + ui.esc(f.target) + '</b> · 已记为忘了');
    } else if (f.type === 'typed') {
      text = f.ok
        ? '✓ 正确：<b>' + ui.esc(f.got) + '</b>'
        : '✗ 你的答案 <b>' + ui.esc(f.got) + '</b>，答案 <b>' + ui.esc(f.target) + '</b> · 已记为忘了';
    } else if (f.type === 'voice') {
      const spaced = String(f.got || '').split('').join(' ');
      text = f.ok
        ? '✓ 拼读正确：<b>' + ui.esc(f.got) + '</b>'
        : (f.got
          ? '✗ 拼读为 <b>' + ui.esc(spaced) + '</b>，答案 <b>' + ui.esc(f.target) + '</b> · 已记为忘了'
          : '✗ 没拼出字母，答案 <b>' + ui.esc(f.target) + '</b> · 已记为忘了');
    } else if (f.type === 'manual') {
      text = '✓ 已按写对处理：<b>' + ui.esc(f.target) + '</b>';
    } else {
      text = '答案 <b>' + ui.esc(f.target) + '</b> · 已记为忘了';
    }
    return '<div class="feedback-banner ' + (f.ok ? 'ok' : 'bad') + '" data-dismiss-feedback title="点击关闭">' + text + '</div>';
  }

  // ===== 手写画布（支持竖屏/横屏、旋转后不丢笔画） =====
  const INK = '#1f2933';
  function inkWidth(canvas) {
    const rect = canvas.getBoundingClientRect();
    return 3.2 * (canvas.width / Math.max(1, rect.width));
  }
  function redrawStrokes(canvas) {
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.strokeStyle = INK;
    ctx.fillStyle = INK;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = inkWidth(canvas);
    const W = canvas.width, H = canvas.height;
    for (const stroke of state.strokes) {
      if (!stroke.length) continue;
      if (stroke.length === 1) {
        ctx.beginPath();
        ctx.arc(stroke[0].x * W, stroke[0].y * H, Math.max(1, ctx.lineWidth / 2), 0, Math.PI * 2);
        ctx.fill();
        continue;
      }
      ctx.beginPath();
      ctx.moveTo(stroke[0].x * W, stroke[0].y * H);
      for (let i = 1; i < stroke.length; i++) ctx.lineTo(stroke[i].x * W, stroke[i].y * H);
      ctx.stroke();
    }
  }
  function fitCanvas(canvas) {
    const rect = canvas.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    const w = Math.max(1, Math.round(rect.width * dpr));
    const h = Math.max(1, Math.round(rect.height * dpr));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    redrawStrokes(canvas);
  }
  function bindCanvas(canvas) {
    canvasRef = canvas;
    fitCanvas(canvas);
    if (resizeObs) { try { resizeObs.disconnect(); } catch (e) {} }
    if (typeof ResizeObserver === 'function' && canvas.parentElement) {
      resizeObs = new ResizeObserver(() => {
        if (canvasRef === canvas && canvas.isConnected) fitCanvas(canvas);
      });
      resizeObs.observe(canvas.parentElement);
    }

    let drawing = false;
    let activeId = null;
    function pos(e) {
      const r = canvas.getBoundingClientRect();
      return { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height };
    }
    function drawSeg(a, b) {
      const ctx = canvas.getContext('2d');
      ctx.strokeStyle = INK;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.lineWidth = inkWidth(canvas);
      ctx.beginPath();
      ctx.moveTo(a.x * canvas.width, a.y * canvas.height);
      ctx.lineTo(b.x * canvas.width, b.y * canvas.height);
      ctx.stroke();
    }
    canvas.addEventListener('pointerdown', e => {
      e.preventDefault();
      if (state.recognizing || state.judge) return;
      drawing = true;
      activeId = e.pointerId;
      try { canvas.setPointerCapture(e.pointerId); } catch (err) {}
      state.strokes.push([pos(e)]);
    });
    canvas.addEventListener('pointermove', e => {
      if (!drawing || e.pointerId !== activeId) return;
      e.preventDefault();
      const stroke = state.strokes[state.strokes.length - 1];
      const p = pos(e);
      const last = stroke[stroke.length - 1];
      if (Math.abs(p.x - last.x) + Math.abs(p.y - last.y) < 0.0015) return;
      drawSeg(last, p);
      stroke.push(p);
    });
    function finish() {
      if (!drawing) return;
      drawing = false;
      activeId = null;
      redrawStrokes(canvas);
    }
    canvas.addEventListener('pointerup', finish);
    canvas.addEventListener('pointercancel', finish);
    canvas.addEventListener('pointerleave', e => { if (drawing && e.buttons === 0) finish(); });
    canvas.addEventListener('contextmenu', e => e.preventDefault());
  }
  function releaseCanvas() {
    if (resizeObs) { try { resizeObs.disconnect(); } catch (e) {} resizeObs = null; }
    canvasRef = null;
  }

  // 提前在后台加载识别引擎，避免首次点“识别”时干等模型加载
  function ensureEngine() {
    if (!XY.handwriting || state.engine === 'loading' || state.engine === 'ready') return;
    state.engine = 'loading';
    state.engineStatus = '识别引擎准备中…';
    XY.handwriting.setProgressHandler(p => {
      state.engineStatus = (p && p.status) || state.engineStatus;
      const es = document.getElementById('engine-status');
      if (es && !state.recognizing) es.textContent = state.engineStatus;
    });
    XY.handwriting.preload().then(() => {
      state.engine = 'ready';
      state.engineStatus = '';
      const es = document.getElementById('engine-status');
      if (es && !state.recognizing) es.textContent = '';
    }).catch(() => {
      state.engine = 'idle';
      state.engineStatus = '';
    });
  }

  function handResultHTML(word) {
    if (state.recognizing) {
      return '<span class="muted">' + ui.esc(state.recogStatus || '正在识别…') + '</span>';
    }
    const j = state.judge;
    if (j) {
      return '<div class="judge-result ' + (j.ok ? 'ok' : 'bad') + '">' +
        '<div class="judge-line">' + (j.got
          ? '识别为 <span class="recog-text">' + ui.esc(j.got) + '</span> '
          : '') +
        (j.ok ? '<span class="recog-ok">✓ 拼写正确</span>' : (j.got ? '<span class="recog-bad">✗ 与答案不一致</span>' : '<span class="recog-bad">✗ 没写出来，正确答案如下</span>')) + '</div>' +
        (j.ok ? '' : '<div class="judge-ans">正确答案：<b>' + ui.esc(j.target) + '</b></div>') +
        '</div>';
    }
    const r = state.recogResult;
    if (r) {
      if (r.error) return '<span class="recog-bad">' + ui.esc(r.error) + '</span>';
      if (r.text) {
        return '<span class="recog-text">' + ui.esc(r.text) + '</span> <span class="' + (r.ok ? 'recog-ok' : 'recog-bad') + '">' +
          (r.ok ? '✓' : '✗') + '</span> <span class="muted small">答案 ' + ui.esc(word.word) + '</span>';
      }
      return '<span class="recog-bad">未识别出字母，请写得更大、更工整一些</span>';
    }
    if (state.revealed) {
      return '<div>答案：<strong style="font-size:18px">' + ui.esc(word.word) + '</strong></div>' +
        (word.phonetic ? '<div class="word-ipa">/' + ui.esc(word.phonetic) + '/</div>' : '');
    }
    return '';
  }

  function updateHandDom() {
    const word = state.queue[state.idx];
    const res = document.getElementById('hand-result');
    if (res && word) res.innerHTML = handResultHTML(word);
    const rb = document.getElementById('recognize-btn');
    if (rb) {
      rb.disabled = !!state.recognizing;
      rb.textContent = state.recognizing ? '识别中…' : '识别手写';
    }
    const es = document.getElementById('engine-status');
    if (es && state.engine === 'loading' && !state.recognizing) es.textContent = state.engineStatus || '识别引擎准备中…';
  }

  function voiceErrText(code) {
    const map = {
      // 原生 Android 语音识别错误码
      'network': '系统语音识别服务连不上（语音服务需要联网，或设备缺少离线英语语音包）',
      'network_timeout': '系统语音识别服务连接超时',
      'server': '系统语音识别服务返回错误，可能无法连接语音服务',
      'server_disconnected': '系统语音识别服务连接中断',
      'too_many_requests': '语音识别请求过于频繁，请稍后再试',
      'audio': '麦克风录音失败，可能被其他应用占用',
      'client': '系统语音识别服务异常',
      'no_match': '识别引擎没有匹配到字母，请靠近麦克风、一个字母一个字母读清楚些',
      'no_speech': '没有听到声音，请靠近麦克风、一个字母一个字母读清楚些',
      'speech_timeout': '系统语音服务识别英文拼读超时（已尝试多个引擎）；可切换「手写默写」，或在系统语音设置中下载英语（美国）语音包',
      'busy': '语音识别服务正忙，请稍后再试',
      'permission': '没有麦克风权限，请在系统设置中允许本应用录音',
      'language_not_supported': '设备的语音服务不支持英语（en-US）识别',
      'language_unavailable': '设备缺少英语语音包，请在系统语音设置中下载英语（美国）语音后重试',
      'start_failed': '语音识别启动失败',
      'no_ready': '系统语音服务没有响应（引擎启动后一直没有就绪）；可检查系统语音服务/语音助手是否可用，或改用「手写默写」',
      'no_result': '语音识别引擎没有返回识别结果',
      'unavailable': '当前设备没有可用的语音识别服务',
      // 浏览器 Web Speech 错误码
      'no-speech': '没有听到声音，请再试一次',
      'audio-capture': '没有检测到麦克风',
      'not-allowed': '没有麦克风权限，请在系统设置中允许本应用录音',
      'service-not-allowed': '语音识别服务不可用',
      'language-not-supported': '设备语音服务不支持英语识别'
    };
    const text = map[code] || '语音识别出错';
    return text + '〔' + code + '〕';
  }

  function voiceResultHTML(word) {
    const j = state.judge;
    if (j) {
      const gotText = j.got ? String(j.got).split('').join(' ') : '';
      return '<div class="judge-result ' + (j.ok ? 'ok' : 'bad') + '">' +
        '<div class="judge-line">' + (j.got
          ? '拼读为 <span class="recog-text">' + ui.esc(gotText) + '</span> '
          : '') +
        (j.ok ? '<span class="recog-ok">✓ 拼写正确</span>' : (j.got ? '<span class="recog-bad">✗ 与答案不一致</span>' : '<span class="recog-bad">✗ 没拼出字母，正确答案如下</span>')) + '</div>' +
        (j.ok ? '' : '<div class="judge-ans">正确答案：<b>' + ui.esc(j.target) + '</b></div>') +
        '</div>';
    }
    if (state.revealed) {
      return '<div>答案：<strong style="font-size:18px">' + ui.esc(word.word) + '</strong></div>' +
        (word.phonetic ? '<div class="word-ipa">/' + ui.esc(word.phonetic) + '/</div>' : '');
    }
    const v = state.voice;
    if (v.listening) {
      const p = XY.voice ? XY.voice.parseSpelled(v.text) : { letters: '' };
      return '<div class="voice-listening"><span class="mic-dot"></span>正在听…</div>' +
        '<div class="mic-meter"><i id="mic-bar" style="width:' + Math.round(Number(v.level || 0)) + '%"></i></div>' +
        (p.letters ? '<div class="voice-letters">' + ui.esc(p.letters.split('').join(' ')) + '</div>' : '') +
        '<div class="muted small">一个字母一个字母地读，读完停顿一下或点上方按钮</div>';
    }
    if (v.error) {
      return '<div class="voice-error">' + ui.esc(v.error) + '</div>' +
        (v.diag ? '<div class="voice-diag">' + ui.esc(v.diag) + '</div>' : '') +
        '<div class="muted small">可点下方「手写默写」切换模式，或再点一次重试</div>';
    }
    if (v.text) {
      const p = XY.voice ? XY.voice.parseSpelled(v.text) : { letters: '' };
      if (p.letters) return '<div class="muted small">听到：</div><div class="voice-letters">' + ui.esc(p.letters.split('').join(' ')) + '</div>';
      return '<div class="recog-bad">没有听到字母。请一个字母一个字母地读，不要直接读整个单词。</div>';
    }
    return '';
  }

  function updateVoiceDom() {
    const word = state.queue[state.idx];
    const box = document.getElementById('voice-result');
    if (box && word) box.innerHTML = voiceResultHTML(word);
    const btn = document.getElementById('voice-btn');
    if (btn) {
      btn.textContent = state.voice.listening ? '⏹ 说完了，判定' : '🎤 点我开始拼读';
      btn.classList.toggle('danger', !!state.voice.listening);
      btn.classList.toggle('primary', !state.voice.listening);
    }
    const st = document.getElementById('voice-status');
    if (st) st.textContent = state.voice.status || '例如：a - c - r - o - s - s';
  }

  // 判分面板按钮（手写 / 语音共用）：下一词、识别有误算写对、重写/再说一次
  function bindJudgeControls() {
    const ep = state._epoch;
    const nextBtn = document.getElementById('next-btn');
    if (nextBtn) nextBtn.onclick = () => {
      const j = state.judge;
      if (!j) return;
      state.lastFeedback = { ok: j.ok, type: j.type || 'hand', got: j.got, target: j.target };
      rate(j.rating, ep);
    };
    const overrideBtn = document.getElementById('override-ok-btn');
    if (overrideBtn) overrideBtn.onclick = () => {
      const j = state.judge;
      if (!j) return;
      state.lastFeedback = { ok: true, type: 'manual', target: j.target };
      rate('known', ep);
    };
    const rewriteBtn = document.getElementById('rewrite-btn');
    if (rewriteBtn) rewriteBtn.onclick = () => {
      if (state.recognizing) return;
      if (XY.voice) XY.voice.cancel();
      state.judge = null;
      state.recogResult = null;
      state.recogStatus = '';
      state.revealed = false;
      state.strokes = [];
      state.voice = { listening: false, status: '', text: '', raw: '', level: 0, error: '', diag: '' };
      XY.app.render();
    };
  }

  // 单词卡顶部徽标：抽检旧词 / 不熟单词 / 短时巩固进度
  function cardBadges(word) {
    const rec = XY.store.getRecord(word.id);
    const s = XY.store.getSettings();
    let out = '';
    if (XY.srs.isSurprise(word.id)) out += '<span class="chip chip-surprise">🔍 抽检旧词</span>';
    if (rec && rec.shaky) out += '<span class="chip chip-shaky">⚠ 不熟词 ' + (rec.streak || 0) + '/' + s.shakyGraduate + '</span>';
    else if (rec && rec.learning) out += '<span class="chip">⏱ 短时巩固 ' + (rec.sp || 0) + '/' + ((s.shortSteps || []).length) + '</span>';
    return out;
  }

  function emptyState(s) {
    const kind = state.kind || 'review';
    const done = state.sessionReviewed > 0;
    const actions = [];
    let title = '', desc = '';
    if (kind === 'learn') {
      const remainingNew = XY.srs.newWords().length;
      const target = Math.max(1, Number(s.dailyNew) || 20);
      const learnedToday = XY.srs.todayNewLearned();
      title = done ? '本轮学习完成' : (!remainingNew ? '新词已全部学完' : '今日新词已完成');
      desc = remainingNew ? '今日目标 ' + target + ' 个，已学 ' + learnedToday + ' 个。' : '已启用词库里的单词都学过了。';
      actions.push({ id: 'to-review', label: '去复习', cls: 'primary', fn: () => open('review') });
      actions.push({ id: 'to-dictation', label: '去默写', cls: '', fn: () => open('dictation') });
      if (remainingNew) actions.push({ id: 'learn-more', label: '再学 10 个', cls: '', fn: () => { state.extraCount = 10; state.mode = null; startSession(); XY.app.render(); } });
    } else if (kind === 'review') {
      const shaky = XY.srs.shakyWords().length;
      title = done ? '本轮复习完成' : '暂无到期要复习的单词';
      desc = done ? '下一次复习已按记忆曲线排好。' : (shaky ? '不熟单词集还有 ' + shaky + ' 个词，可以单独加练。' : '可以学习新词，或去默写巩固。');
      actions.push({ id: 'to-learn', label: '去学习', cls: 'primary', fn: () => open('learn') });
      actions.push({ id: 'to-dictation', label: '去默写', cls: '', fn: () => open('dictation') });
      if (shaky) actions.push({ id: 'to-shaky', label: '加练不熟词', cls: '', fn: () => open('shaky') });
    } else if (kind === 'cram') {
      title = done ? '本轮总复习完成' : '没有可复习的单词';
      desc = done ? '抽到的单词都过了一遍，可以回词库再抽一轮。' : '所选词库里没有单词。';
      actions.push({ id: 'to-words', label: '返回词库', cls: 'primary', fn: () => XY.app.navigate('words') });
      actions.push({ id: 'to-home', label: '返回首页', cls: '', fn: () => XY.app.navigate('home') });
    } else if (kind === 'dictation') {
      title = done ? '本轮默写完成' : '还没有可默写的单词';
      desc = done ? '可以随时再来一轮默写。' : '先学习或复习一些单词，再来默写。';
      actions.push({ id: 'to-dictation', label: '再默写一轮', cls: 'primary', fn: () => open('dictation') });
      actions.push({ id: 'to-learn', label: '去学习', cls: '', fn: () => open('learn') });
      actions.push({ id: 'to-review', label: '去复习', cls: '', fn: () => open('review') });
    } else {
      title = done ? '本轮不熟词练完' : '不熟单词集已清空';
      desc = '连续答对 ' + s.shakyGraduate + ' 次就会移出不熟单词集。';
      actions.push({ id: 'to-home', label: '返回首页', cls: 'primary', fn: () => XY.app.navigate('home') });
    }
    return { title, desc, actions };
  }

  function render(container) {
    state._epoch++;
    const renderEpoch = state._epoch;
    const s = XY.store.getSettings();
    const mode = currentMode();
    const total = state.queue.length;
    const done = Math.min(state.idx, total);
    const pct = total ? Math.round(done / total * 100) : 100;
    const word = state.queue[state.idx];

    // 进入/退出/切换模式时同步横竖屏锁定与 body class
    document.body.classList.toggle('hand-mode', mode === 'hand');
    document.body.classList.toggle('voice-mode', mode === 'voice');
    syncOrientation(mode);
    XY.app.setBack(exitStudy);

    let html = feedbackHTML();
    let actions = [];

    if (mode !== 'hand') {
      html += '<div class="card study-head">' +
        '<div class="row between"><strong>' + (TITLES[state.kind] || '学习') + '</strong>' +
        '<span class="muted small">' + done + ' / ' + total + '</span></div>' +
        '<div class="progress" style="margin:8px 0 10px"><i style="width:' + pct + '%"></i></div>' +
        (state.kind !== 'dictation'
          ? '<div class="tabs-inline" style="margin:0">' + MODES.map(([k, label]) =>
            '<button class="btn sm ' + (mode === k ? 'active' : '') + '" data-mode="' + k + '">' + label + '</button>').join('') + '</div>'
          : '') +
        '</div>';
    }

    if (!word) {
      const e = emptyState(s);
      html += '<div class="card empty"><div style="font-size:40px">🐟</div><h2>' + e.title + '</h2>' +
        '<p class="muted">' + e.desc + '</p>' +
        '<div class="row wrap" style="justify-content:center">' +
        e.actions.map(a => '<button class="btn ' + a.cls + '" id="' + a.id + '">' + a.label + '</button>').join('') +
        '</div></div>';
      container.innerHTML = html;
      actions = e.actions;
      bindCommon(container);
      actions.forEach(a => { const el = document.getElementById(a.id); if (el) el.onclick = a.fn; });
      return;
    }

    const hookPayload = { word, mode, extraTop: '', extraBottom: '' };
    XY.plugins.callHook('beforeRenderCard', hookPayload);
    const badges = cardBadges(word);

    if (mode === 'hand') {
      // —— 手写默写：提示 / 画布 / 识别结果 / 工具按钮，竖屏横屏自适应 ——
      html += '<div class="card hand-card" id="word-card">';
      html += hookPayload.extraTop;
      html += '<div class="hand-stage">';
      html += '<div class="hand-prompt">' +
        (badges ? '<div class="row wrap" style="margin-bottom:4px">' + badges + '</div>' : '') +
        '<div class="hand-tip">看中文，手写英文单词</div>' +
        '<div class="word-meaning">' + ui.esc(meaningText(word)) + '</div>' +
        ((s.showPhonetic && word.phonetic) ? '<div class="word-ipa">/' + ui.esc(word.phonetic) + '/ · ' + ui.esc(word.pos || '') + '</div>' : '') +
        '<div class="hand-engine muted small" id="engine-status"></div>' +
        '</div>';
      html += '<div class="canvas-wrap hand-canvas-wrap"><canvas id="handwriting"></canvas></div>';
      html += '<div class="hand-result" id="hand-result">' + handResultHTML(word) + '</div>';
      const rotateHtml = '<button class="btn sm" id="rotate-btn">' + (state.handOrient === 'portrait' ? '横屏手写' : '竖屏手写') + '</button>';
      if (state.judge) {
        // 已判分：给出明确的「下一词」按钮，点了才记入结果并进入下一词
        html += '<div class="hand-tools">' +
          '<button class="btn sm" id="rewrite-btn">重写</button>' +
          '<button class="btn sm primary" id="next-btn">下一词 ›</button>' +
          (state.judge.ok ? '' : '<button class="btn sm ghost" id="override-ok-btn">识别有误，算写对</button>') +
          '<button class="btn sm" id="speak-btn">🔊 发音</button>' +
          rotateHtml +
          (state.kind === 'dictation'
            ? '<button class="btn sm" id="switch-voice-btn">语音拼写</button>'
            : '<button class="btn sm" id="mode-switch-btn">切换模式</button>') +
          '<button class="btn sm ghost" id="exit-study">退出</button>' +
          '</div>';
      } else {
        html += '<div class="hand-tools">' +
          '<button class="btn sm" id="clear-canvas">清空</button>' +
          (s.handOCR
            ? '<button class="btn sm primary" id="recognize-btn">' + (state.recognizing ? '识别中…' : '识别手写') + '</button>'
            : '<button class="btn sm primary" id="hand-mark-ok-btn">写对了，下一词</button>') +
          '<button class="btn sm" id="show-ans-btn">看答案</button>' +
          '<button class="btn sm" id="speak-btn">🔊 发音</button>' +
          rotateHtml +
          (state.kind === 'dictation'
            ? '<button class="btn sm" id="switch-voice-btn">语音拼写</button>'
            : '<button class="btn sm" id="mode-switch-btn">切换模式</button>') +
          '<button class="btn sm ghost" id="exit-study">退出</button>' +
          '</div>';
      }
      html += '</div>';
      html += hookPayload.extraBottom;
      html += '</div>';
    } else if (mode === 'voice') {
      // —— 语音拼写：看中文释义，一个字母一个字母读出来 ——
      const v = state.voice;
      html += '<div class="card voice-card" id="word-card">';
      html += hookPayload.extraTop;
      html += '<div class="voice-prompt">' +
        (badges ? '<div class="row wrap" style="justify-content:center;margin-bottom:4px">' + badges + '</div>' : '') +
        '<div class="hand-tip">看中文，一个字母一个字母读出英文单词</div>' +
        '<div class="word-meaning">' + ui.esc(meaningText(word)) + '</div>' +
        ((s.showPhonetic && word.phonetic) ? '<div class="word-ipa">/' + ui.esc(word.phonetic) + '/ · ' + ui.esc(word.pos || '') + '</div>' : '') +
        '</div>';
      html += '<div class="voice-result" id="voice-result">' + voiceResultHTML(word) + '</div>';
      if (state.judge) {
        html += '<div class="voice-tools">' +
          '<button class="btn sm" id="rewrite-btn">再说一次</button>' +
          '<button class="btn sm primary" id="next-btn">下一词 ›</button>' +
          (state.judge.ok ? '' : '<button class="btn sm ghost" id="override-ok-btn">识别有误，算写对</button>') +
          (state.kind === 'dictation' ? '<button class="btn sm" id="switch-hand-btn">手写默写</button>' : '') +
          '<button class="btn sm ghost" id="exit-study">退出</button>' +
          '</div>';
      } else {
        html += '<button class="btn voice-btn ' + (v.listening ? 'danger' : 'primary') + '" id="voice-btn">' + (v.listening ? '⏹ 说完了，判定' : '🎤 点我开始拼读') + '</button>' +
          '<div class="voice-status muted small" id="voice-status">' + ui.esc(v.status || '例如：a - c - r - o - s - s') + '</div>' +
          '<div class="voice-tools">' +
          '<button class="btn sm" id="show-ans-btn">看答案</button>' +
          (state.kind === 'dictation' ? '<button class="btn sm" id="switch-hand-btn">手写默写</button>' : '') +
          '<button class="btn sm ghost" id="exit-study">退出</button>' +
          '</div>';
      }
      html += hookPayload.extraBottom;
      html += '</div>';
    } else {
      html += '<div class="card word-card" id="word-card">';
      html += hookPayload.extraTop;
      if (badges) html += '<div class="row wrap" style="justify-content:center">' + badges + '</div>';
      if (mode === 'card' || mode === 'en2cn') {
        html += '<div class="word-en">' + ui.esc(word.word) + '</div>';
        if (s.showPhonetic && word.phonetic) html += '<div class="word-ipa">/' + ui.esc(word.phonetic) + '/</div>';
        if (word.pos) html += '<span class="chip">' + ui.esc(word.pos) + '</span>';
      } else {
        if (mode === 'cn2en' && word.phonetic && s.showPhonetic) html += '<div class="word-ipa">/' + ui.esc(word.phonetic) + '/ · ' + ui.esc(word.pos || '') + '</div>';
        html += '<div class="word-meaning">' + ui.esc(meaningText(word)) + '</div>';
      }
      html += hookPayload.extraBottom;

      if (mode === 'card') {
        if (state.revealed) html += '<div class="divider"></div><div class="word-meaning">' + ui.esc(meaningText(word)) + '</div>';
        else html += '<button class="btn primary" id="reveal-btn" style="margin-top:18px">显示释义</button>';
        html += '<div class="row" style="margin-top:14px;justify-content:center"><button class="btn sm" id="speak-btn">🔊 发音</button></div>';
      } else if (state.judge) {
        // 判错 / 放弃：像「看答案」一样停留展示正确答案，确认后才进入下一词
        const j = state.judge;
        html += '<div class="judge-result ' + (j.ok ? 'ok' : 'bad') + '" style="margin-top:14px;display:block;text-align:center">' +
          '<div class="judge-line">' + (j.type === 'giveup'
            ? '<span class="recog-bad">✗ 没写出来，正确答案如下</span>'
            : '你的答案 <span class="recog-text">' + ui.esc(j.got) + '</span> <span class="recog-bad">✗ 与答案不一致</span>') + '</div>' +
          '</div>';
        html += '<div class="reveal-ans" style="margin-top:10px"><div class="muted small">正确答案</div>' +
          (mode === 'cn2en' && word.phonetic && s.showPhonetic ? '<div class="word-ipa">/' + ui.esc(word.phonetic) + '/</div>' : '') +
          '<div class="reveal-ans-text">' + ui.esc(answerText(word, mode)) + '</div></div>';
        html += '<div class="hand-tools" style="margin-top:12px;justify-content:center">' +
          '<button class="btn sm primary" id="next-btn">下一词 ›</button>' +
          '<button class="btn sm" id="speak-btn">🔊 发音</button>' +
          (j.ok ? '' : '<button class="btn sm ghost" id="override-ok-btn">判错了，算写对</button>') +
          '</div>';
      } else if (state.revealed) {
        html += '<div class="reveal-ans"><div class="muted small">参考答案</div><div class="reveal-ans-text">' + ui.esc(answerText(word, mode)) + '</div></div>';
      } else {
        html += '<input id="answer-input" style="margin-top:20px" placeholder="' + (mode === 'en2cn' ? '输入中文释义（任一义项即可）' : '输入英文单词') + '" autocomplete="off" autocapitalize="off" spellcheck="false" value="' + ui.esc(state.input) + '">';
        html += '<div class="row" style="margin-top:10px"><button class="btn primary" id="check-btn" style="flex:1">检查答案</button><button class="btn" id="show-ans-btn">看答案</button></div>';
        html += '<div class="row" style="margin-top:14px;justify-content:center"><button class="btn sm" id="speak-btn">🔊 发音</button></div>';
      }
      html += '</div>';
    }

    // 自评仅保留在「卡片记忆」；默写 / 拼写由程序直接判对错，答完即进入下一词
    if (mode === 'card' && state.revealed) {
      html += '<div class="card"><div class="muted small" style="margin-bottom:8px">按记忆效果评分（忘了会再次出现在本轮）</div>' +
        '<div class="rate-row"><button class="rate-forgot" data-rate="forgot">忘了</button><button class="rate-fuzzy" data-rate="fuzzy">模糊</button><button class="rate-known" data-rate="known">认识</button></div></div>';
    } else if (!state.judge && ((mode === 'hand' && (state.revealed || state.recogResult)) || (mode === 'voice' && state.revealed))) {
      // 手写：看答案核对或识别失败时，都可以直接标记「写对了」
      const canMarkOk = mode === 'hand' && (state.revealed || !!(state.recogResult && state.recogResult.error));
      html += '<div class="card giveup-card">' +
        (canMarkOk ? '<button class="btn block" id="hand-mark-ok-reveal-btn">✓ 写对了，下一词</button>' : '') +
        '<button class="btn block" id="giveup-btn"' + (canMarkOk ? ' style="margin-top:8px"' : '') + '>没写出来，记为忘了</button>' +
        '</div>';
    } else if (!state.judge && (mode === 'en2cn' || mode === 'cn2en') && state.revealed) {
      html += '<div class="card giveup-card"><button class="btn block" id="giveup-btn">没写出来，记为忘了</button></div>';
    }

    container.innerHTML = html;
    XY.plugins.callHook('afterRenderCard', { word, mode, container });

    bindCommon(container);
    container.querySelectorAll('[data-rate]').forEach(b => b.onclick = () => rate(b.dataset.rate, renderEpoch));
    // 判错停留页的「下一词 / 算写对」按钮（输入模式的判错与「没写出来」共用）
    if (state.judge) bindJudgeControls();

    const speakBtn = document.getElementById('speak-btn');
    if (speakBtn) speakBtn.onclick = () => {
      ui.speak(String(word.word || '').replace(/\(.*?\)/g, '')).then(ok => { if (!ok) ui.toast('未找到可用的语音引擎'); });
    };

    // 自动朗读：遇到新词（英文可见时）按 autoSpeakNew；翻开卡片按 autoSpeak；
    // 手写默写按听写处理——出词时读一遍单词，翻开答案后再读一遍；看中拼英/语音拼写不自动读，避免泄露拼写
    if (s.autoSpeak || s.autoSpeakNew) {
      const handDictation = state.kind === 'dictation' && mode === 'hand';
      const key = word.id + ':' + mode + (state.judge ? ':j' : ((mode === 'card' || handDictation) && state.revealed ? ':r' : ''));
      let shouldSpeak = false;
      if (mode === 'en2cn') shouldSpeak = !!(s.autoSpeak || s.autoSpeakNew);
      else if (mode === 'card') shouldSpeak = state.revealed ? !!s.autoSpeak : !!s.autoSpeakNew;
      else if (handDictation) shouldSpeak = state.revealed ? !!(s.autoSpeak || s.autoSpeakNew) : !!s.autoSpeakNew;
      // 判错停留（含手写/语音/输入模式）：展示答案时把单词读一遍，加深印象
      else if (state.judge) shouldSpeak = !!(s.autoSpeak || s.autoSpeakNew);
      if (shouldSpeak && state._spokenKey !== key) {
        state._spokenKey = key;
        ui.speak(String(word.word || '').replace(/\(.*?\)/g, ''));
      }
    }

    if (mode === 'hand') {
      const canvas = document.getElementById('handwriting');
      if (canvas) bindCanvas(canvas);
      if (s.handOCR) ensureEngine();

      const clearBtn = document.getElementById('clear-canvas');
      if (clearBtn) clearBtn.onclick = () => {
        if (state.recognizing) return;
        state.strokes = [];
        state.recogResult = null;
        state.recogStatus = '';
        state.revealed = false;
        if (canvasRef) redrawStrokes(canvasRef);
        XY.app.render();
      };

      const recogBtn = document.getElementById('recognize-btn');
      if (recogBtn) recogBtn.onclick = async () => {
        if (state.recognizing || !canvasRef) return;
        if (!state.strokes.length) { ui.toast('请先在画板上手写'); return; }
        const targetWord = word;
        const sid = state._sessionId;
        const current = () => sid === state._sessionId && state.queue[state.idx] === targetWord;
        state.recognizing = true;
        state.recogResult = null;
        state.recogStatus = '正在识别…';
        updateHandDom();
        XY.handwriting.setProgressHandler(p => {
          if (!current()) return;
          state.recogStatus = (p && p.status) || state.recogStatus;
          if (state.recognizing) {
            const el = document.getElementById('hand-result');
            if (el) el.innerHTML = handResultHTML(targetWord);
          }
        });
        try {
          const res = await XY.handwriting.recognize(canvasRef, { word: targetWord.word, meaning: targetWord.meaning });
          if (!current()) return;
          const text = String((res && res.text) || '');
          if (!text) {
            state.recogResult = { text: '', raw: res && res.raw, ok: false, engine: res && res.engine };
          } else {
            const cmp = XY.handwriting.compare(targetWord.word, text);
            state.recogResult = null;
            state.revealed = false;
            state.judge = { ok: cmp.ok, got: text, target: targetWord.word, rating: cmp.ok ? 'known' : 'forgot' };
          }
        } catch (e) {
          if (!current()) return;
          const msg = String((e && e.message) || e);
          if (/EMPTY/.test(msg)) {
            state.recogResult = null;
            ui.toast('没有检测到手写笔迹');
          } else {
            state.recogResult = { error: '识别失败：' + msg };
          }
        } finally {
          if (!current()) return;
          state.recognizing = false;
          state.recogStatus = '';
          XY.handwriting.setProgressHandler(null);
          updateHandDom();
          XY.app.render();
        }
      };

      const showAns = document.getElementById('show-ans-btn');
      if (showAns) showAns.onclick = () => {
        if (state.recognizing) return;
        state.revealed = true;
        state.recogResult = null;
        XY.app.render();
      };

      bindJudgeControls();
      const markHandOk = () => {
        if (state.recognizing) return;
        state.lastFeedback = { ok: true, type: 'manual', target: word.word };
        rate('known', renderEpoch);
      };
      ['hand-mark-ok-btn', 'hand-mark-ok-reveal-btn'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.onclick = markHandOk;
      });
      const giveupHand = document.getElementById('giveup-btn');
      if (giveupHand) giveupHand.onclick = () => {
        // 没写出来：先停留展示正确答案，点「下一词」才记为忘了并前进
        state.judge = { ok: false, got: '', target: word.word, rating: 'forgot', type: 'giveup' };
        state.recogResult = null;
        state.revealed = false;
        XY.app.render();
      };
      const switchVoice = document.getElementById('switch-voice-btn');
      if (switchVoice) switchVoice.onclick = () => {
        if (XY.voice) XY.voice.cancel();
        state.mode = 'voice';
        state.revealed = false;
        state.judge = null;
        state.recogResult = null;
        state.voice = { listening: false, status: '', text: '', raw: '', level: 0, error: '', diag: '' };
        XY.app.render();
      };

      const rotateBtn = document.getElementById('rotate-btn');
      if (rotateBtn) rotateBtn.onclick = () => {
        state.handOrient = state.handOrient === 'portrait' ? 'landscape' : 'portrait';
        orient(state.handOrient);
        XY.app.render();
      };
      const exitBtn = document.getElementById('exit-study');
      if (exitBtn) exitBtn.onclick = exitStudy;
      return;
    }

    if (mode === 'voice') {
      bindJudgeControls();
      const voiceBtn = document.getElementById('voice-btn');
      if (voiceBtn) voiceBtn.onclick = async () => {
        if (state.voice.listening) { XY.voice.stop(); return; }
        if (!XY.voice || !XY.voice.available()) {
          state.voice = { listening: false, status: '', text: '', raw: '', level: 0, error: '当前设备没有可用的语音识别服务' };
          XY.app.render();
          return;
        }
        const targetWord = word;
        const sid = state._sessionId;
        const current = () => sid === state._sessionId && state.queue[state.idx] === targetWord;
        state.revealed = false;
        state.voice = { listening: true, status: '请开始一个字母一个字母地读…', text: '', raw: '', level: 0, error: '', diag: '' };
        updateVoiceDom();
        const res = await XY.voice.start({
          onPartial: (text) => {
            if (!current() || !state.voice.listening) return;
            state.voice.text = text; state.voice.raw = text;
            updateVoiceDom();
          },
          onStatus: (msg) => {
            if (!current() || !state.voice.listening) return;
            state.voice.status = msg || '';
            const st = document.getElementById('voice-status');
            if (st) st.textContent = state.voice.status || '例如：a - c - r - o - s - s';
          },
          onLevel: (lv) => {
            if (!current() || !state.voice.listening) return;
            state.voice.level = lv;
            const bar = document.getElementById('mic-bar');
            if (bar) bar.style.width = lv + '%';
          },
          onEnd: (text, err, info) => {
            if (!current()) return;
            state.voice.listening = false;
            state.voice.level = 0;
            if (err) {
              state.voice.status = '';
              state.voice.text = '';
              state.voice.error = voiceErrText(err);
              state.voice.diag = XY.voice && XY.voice.diagText ? XY.voice.diagText(info) : '';
              XY.app.render();
              return;
            }
            const finalText = text || state.voice.text || '';
            state.voice.text = finalText; state.voice.raw = finalText;
            // 多候选只在首选没有解析出字母时兜底，不挑「更接近答案」的候选，判分仍严格逐字母
            const alts = info && Array.isArray(info.alternatives) ? info.alternatives : [];
            let parsed = XY.voice.parseSpelled(finalText);
            if (!parsed.letters) {
              for (let i = 0; i < alts.length; i++) {
                const p = XY.voice.parseSpelled(alts[i]);
                if (p.letters) {
                  parsed = p;
                  state.voice.text = alts[i]; state.voice.raw = alts[i];
                  break;
                }
              }
            }
            if (!parsed.letters) {
              state.voice.status = parsed.words
                ? '要一个字母一个字母地读，不要直接读整个单词'
                : (/[\u4e00-\u9fff]/.test(String(finalText || '')) ? '语音引擎把英文识别成了中文（该引擎可能只支持中文），请改用「手写默写」或安装英语语音包' : '没有听到声音，请再试一次');
              XY.app.render();
              return;
            }
            const cmp = XY.handwriting.compare(targetWord.word, parsed.letters);
            state.voice.status = '';
            state.judge = { ok: cmp.ok, got: parsed.letters, target: targetWord.word, rating: cmp.ok ? 'known' : 'forgot', type: 'voice' };
            XY.app.render();
          }
        });
        if (!current()) return;
        if (!res.ok) {
          state.voice = {
            listening: false, text: '', raw: '', level: 0, diag: '',
            status: '',
            error: res.error === 'perm' ? '没有麦克风权限，请在系统设置中允许本应用录音'
              : (res.error === 'unavailable' ? '当前设备没有可用的语音识别服务，请改用「手写默写」'
                : voiceErrText(res.error))
          };
          XY.app.render();
          return;
        }
        updateVoiceDom();
      };
      const showAnsV = document.getElementById('show-ans-btn');
      if (showAnsV) showAnsV.onclick = () => {
        if (XY.voice && state.voice.listening) XY.voice.cancel();
        state.revealed = true;
        state.voice = { listening: false, status: '', text: '', raw: '', level: 0, error: '', diag: '' };
        XY.app.render();
      };
      const switchHand = document.getElementById('switch-hand-btn');
      if (switchHand) switchHand.onclick = () => {
        if (XY.voice) XY.voice.cancel();
        state.mode = 'hand';
        state.revealed = false;
        state.judge = null;
        state.voice = { listening: false, status: '', text: '', raw: '', level: 0, error: '', diag: '' };
        XY.app.render();
      };
      const giveupV = document.getElementById('giveup-btn');
      if (giveupV) giveupV.onclick = () => {
        state.judge = { ok: false, got: '', target: word.word, rating: 'forgot', type: 'giveup' };
        state.revealed = false;
        XY.app.render();
      };
      const exitV = document.getElementById('exit-study');
      if (exitV) exitV.onclick = exitStudy;
      return;
    }

    // —— 卡片 / 文字输入模式 ——
    const reveal = document.getElementById('reveal-btn');
    if (reveal) reveal.onclick = () => { state.revealed = true; XY.app.render(); };
    const showAns = document.getElementById('show-ans-btn');
    if (showAns) showAns.onclick = () => { state.revealed = true; state.input = ''; XY.app.render(); };
    const giveup = document.getElementById('giveup-btn');
    if (giveup) giveup.onclick = () => {
      state.judge = { ok: false, got: '', target: answerText(word, mode), rating: 'forgot', type: 'giveup' };
      state.revealed = false;
      XY.app.render();
    };
    const inp = document.getElementById('answer-input');
    if (inp) {
      inp.oninput = () => { state.input = inp.value; };
      inp.onkeydown = e => { if (e.key === 'Enter') doCheck(); };
      if (document.activeElement !== inp) { try { inp.focus(); } catch (e) {} }
    }
    const checkBtn = document.getElementById('check-btn');
    if (checkBtn) checkBtn.onclick = doCheck;
    function doCheck() {
      const val = String(state.input || '').trim();
      if (!val) { ui.toast('先输入答案'); return; }
      const ok = checkAnswer(word, val, mode);
      if (ok) {
        state.lastFeedback = { ok: true, type: 'typed', got: val, target: answerText(word, mode) };
        rate('known', renderEpoch);
      } else {
        // 答错：像按了「看答案」一样停留在当前词展示正确答案，点「下一词」才记为忘了并前进
        state.judge = { ok: false, got: val, target: answerText(word, mode), rating: 'forgot', type: 'typed' };
        state.revealed = false;
        XY.app.render();
      }
    }
  }

  function bindCommon(container) {
    const ep = state._epoch;
    container.querySelectorAll('[data-mode]').forEach(b => b.onclick = () => {
      state.mode = b.dataset.mode;
      state.revealed = false;
      state.input = '';
      state.recogResult = null;
      resetHandState();
      XY.app.render();
    });
    const modeSwitch = document.getElementById('mode-switch-btn');
    if (modeSwitch) modeSwitch.onclick = () => {
      const cur = currentMode();
      const m = ui.modal({
        title: '切换模式',
        body: '<div class="row wrap" style="gap:8px">' + MODES.map(([k, label]) =>
          '<button class="btn sm' + (k === cur ? ' primary' : '') + '" data-pick-mode="' + k + '">' + label + '</button>').join('') +
          '</div><div class="muted small" style="margin-top:10px">切换后当前单词的作答状态会清空，已评分的单词不受影响。</div>',
        actions: [{ label: '取消' }]
      });
      m.body.querySelectorAll('[data-pick-mode]').forEach(b => b.onclick = () => {
        state.mode = b.dataset.pickMode;
        state.revealed = false;
        state.input = '';
        state.recogResult = null;
        resetHandState();
        m.close();
        XY.app.render();
      });
    };
    container.querySelectorAll('[data-dismiss-feedback]').forEach(b => b.onclick = () => {
      state.lastFeedback = null;
      XY.app.render();
    });
  }

  XY.views = XY.views || {};
  XY.views.study = {
    title: '学习',
    getTitle() { return TITLES[state.kind] || '学习'; },
    render,
    open,
    onShow() {
      if (state._skipRestart) { state._skipRestart = false; return; }
      startSession();
    },
    onHide() {
      releaseCanvas();
      if (XY.voice) XY.voice.cancel();
      resetVoiceState();
      document.body.classList.remove('hand-mode');
      document.body.classList.remove('voice-mode');
      if (state._orientApplied) { state._orientApplied = null; state.handOrient = null; orient('auto'); }
      state.recognizing = false;
      state.extraCount = null;
      state.cramWords = null;
      state._skipRestart = false;
    },
    sessionState: state,
    _checkAnswer: checkAnswer,
    _matchCnMeaning: matchCnMeaning
  };
})();
