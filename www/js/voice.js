/* 语音拼写输入（一个字母一个字母地读出单词）
 * 安卓端：自研原生插件 XySpeech（Android SpeechRecognizer 封装：状态/收音电平/部分结果/最终结果/错误码都明确回传）
 * 浏览器预览：Web Speech API（SpeechRecognition / webkitSpeechRecognition）
 * 对外接口：
 *   XY.voice.available() -> boolean
 *   XY.voice.start({ onPartial(text), onStatus(msg), onLevel(0-100), onEnd(text, errorCode?) }) -> Promise<{ok, error?}>
 *   XY.voice.stop()     // 结束收音，等待最终结果；超时用已听到的内容收尾
 *   XY.voice.cancel()   // 直接取消，不触发 onEnd
 *   XY.voice.parseSpelled(text) -> { letters, words, raw }
 */
(function () {
  const XY = window.XY = window.XY || {};

  // 英语字母读音/常见同音词 → 字母
  const LETTER_WORDS = {
    a: 'a', ay: 'a', b: 'b', bee: 'b', be: 'b', c: 'c', see: 'c', sea: 'c', d: 'd', dee: 'd',
    e: 'e', ee: 'e', f: 'f', ef: 'f', eff: 'f', g: 'g', gee: 'g', h: 'h', aitch: 'h', ache: 'h',
    i: 'i', eye: 'i', j: 'j', jay: 'j', k: 'k', kay: 'k', l: 'l', el: 'l', ell: 'l', m: 'm', em: 'm',
    n: 'n', en: 'n', o: 'o', oh: 'o', owe: 'o', p: 'p', pee: 'p', q: 'q', cue: 'q', queue: 'q',
    r: 'r', are: 'r', s: 's', ess: 's', t: 't', tee: 't', tea: 't', u: 'u', you: 'u', v: 'v', vee: 'v',
    w: 'w', x: 'x', ex: 'x', y: 'y', why: 'y', z: 'z', zee: 'z', zed: 'z'
  };

  const EMPTY_HANDLERS = () => ({ onPartial: null, onEnd: null, onStatus: null, onLevel: null });

  let listeners = [];
  let webRec = null;
  let active = false;
  let nativeMode = false;
  let handlers = EMPTY_HANDLERS();
  let lastText = '';
  let endTimer = null;

  function getNative() {
    try {
      const cap = window.Capacitor;
      if (!cap) return null;
      if (cap.Plugins && cap.Plugins.XySpeech) return cap.Plugins.XySpeech;
      if (typeof cap.registerPlugin === 'function') return cap.registerPlugin('XySpeech');
    } catch (e) {}
    return null;
  }
  function getWebCtor() {
    return window.SpeechRecognition || window.webkitSpeechRecognition || null;
  }
  function available() { return !!getNative() || !!getWebCtor(); }

  function clearNativeListeners() {
    const ls = listeners;
    listeners = [];
    ls.forEach(l => { try { if (l && typeof l.remove === 'function') l.remove(); } catch (e) {} });
  }
  function stopNative() {
    const p = getNative();
    if (p && typeof p.stop === 'function') { try { const r = p.stop(); if (r && r.catch) r.catch(() => {}); } catch (e) {} }
  }
  function cancelNative() {
    const p = getNative();
    if (p && typeof p.cancel === 'function') { try { const r = p.cancel(); if (r && r.catch) r.catch(() => {}); } catch (e) {} }
  }

  // 结束当前一次收音（幂等）：清理监听与原生识别器，再回调页面
  function endSession(text, err) {
    if (!active) return;
    active = false;
    clearTimeout(endTimer);
    const cb = handlers.onEnd;
    handlers = EMPTY_HANDLERS();
    clearNativeListeners();
    if (nativeMode) { nativeMode = false; cancelNative(); }
    if (webRec) { webRec = null; }
    if (cb) { try { cb(text || '', err || null); } catch (e) { console.warn('[voice] onEnd', e); } }
  }

  // 把识别到的文本解析成字母序列：支持单个字母（a c r o s s）与字母读音词（see= C, are= R, oh= O, double u= W）
  function parseSpelled(text) {
    const raw = String(text || '').toLowerCase().replace(/[^a-z\s]/g, ' ').replace(/\s+/g, ' ').trim();
    if (!raw) return { letters: '', words: 0, raw: '' };
    const t = raw.replace(/\bdouble\s+u\b/g, 'w').replace(/\bdouble\s+you\b/g, 'w');
    const tokens = t.split(' ').filter(Boolean);
    let letters = '', words = 0;
    tokens.forEach(tok => {
      if (tok.length === 1) letters += tok;
      else if (LETTER_WORDS[tok]) letters += LETTER_WORDS[tok];
      else words++;
    });
    return { letters, words, raw };
  }

  async function startNative(plugin, h) {
    // 1) 麦克风权限
    let perm = null;
    try { perm = await plugin.checkPermissions(); } catch (e) {}
    if (!perm || perm.microphone !== 'granted') {
      try { perm = await plugin.requestPermissions(); } catch (e) {}
    }
    if (!perm || perm.microphone !== 'granted') return { ok: false, error: 'perm' };

    // 2) 系统是否有可用的语音识别服务
    let av = null;
    try { av = await plugin.isAvailable(); } catch (e) { return { ok: false, error: 'unavailable' }; }
    if (av && av.available === false) return { ok: false, error: 'unavailable' };

    // 3) 清理旧会话并挂监听（必须在 start 之前，避免漏掉首帧事件）
    clearTimeout(endTimer);
    clearNativeListeners();
    cancelNative();
    lastText = '';
    active = true;
    nativeMode = true;
    handlers = { onPartial: h.onPartial || null, onEnd: h.onEnd || null, onStatus: h.onStatus || null, onLevel: h.onLevel || null };

    const onPartial = d => {
      if (!active) return;
      const t = (d && d.text) || '';
      if (t) { lastText = t; if (handlers.onPartial) handlers.onPartial(t); }
    };
    const onResult = d => {
      if (!active) return;
      const t = (d && d.text) || lastText;
      lastText = t;
      endSession(t, null);
    };
    const onError = d => {
      if (!active) return;
      endSession('', (d && d.code) || 'error');
    };
    const onState = d => {
      if (!active) return;
      const st = d && d.status;
      if (st === 'endOfSpeech') {
        // 说完后等最终结果；超过 900ms 还没来就用已听到的内容收尾
        clearTimeout(endTimer);
        endTimer = setTimeout(() => {
          if (!active) return;
          endSession(lastText, lastText ? null : 'speech_timeout');
        }, 900);
      } else if (st === 'retry') {
        if (handlers.onStatus) handlers.onStatus(d && d.onDevice ? '改用离线识别重试…' : '重试中…');
      } else if (st === 'speech') {
        if (handlers.onStatus) handlers.onStatus('正在听…一个字母一个字母读');
      } else if (st === 'ready') {
        if (handlers.onStatus) handlers.onStatus('请开始一个字母一个字母地读…');
      }
    };
    const onRms = d => {
      if (!active) return;
      const lv = Math.max(0, Math.min(100, Number((d && d.level) || 0)));
      if (handlers.onLevel) handlers.onLevel(lv);
    };

    try {
      listeners.push(await plugin.addListener('partial', onPartial));
      listeners.push(await plugin.addListener('result', onResult));
      listeners.push(await plugin.addListener('error', onError));
      listeners.push(await plugin.addListener('state', onState));
      listeners.push(await plugin.addListener('rms', onRms));
    } catch (e) {
      active = false; nativeMode = false;
      handlers = EMPTY_HANDLERS();
      clearNativeListeners();
      cancelNative();
      return { ok: false, error: String((e && e.message) || e) };
    }

    // 4) 启动识别；若 30 秒内没有任何结果，自动收尾
    endTimer = setTimeout(() => {
      if (!active) return;
      stopNative();
      endTimer = setTimeout(() => {
        if (!active) return;
        endSession(lastText, lastText ? null : 'speech_timeout');
      }, 1200);
    }, 30000);

    try {
      const res = await plugin.start({ language: 'en-US', partialResults: true, onDevice: false, onDeviceFallback: true });
      if (res && res.started === false) {
        active = false; nativeMode = false;
        clearTimeout(endTimer);
        handlers = EMPTY_HANDLERS();
        clearNativeListeners();
        cancelNative();
        return { ok: false, error: 'unavailable' };
      }
    } catch (e) {
      active = false; nativeMode = false;
      clearTimeout(endTimer);
      handlers = EMPTY_HANDLERS();
      clearNativeListeners();
      cancelNative();
      const msg = String((e && e.message) || e);
      return { ok: false, error: /permission/i.test(msg) ? 'perm' : msg };
    }
    return { ok: true };
  }

  async function startWeb(Ctor, h) {
    clearTimeout(endTimer);
    clearNativeListeners();
    lastText = '';
    active = true;
    nativeMode = false;
    handlers = { onPartial: h.onPartial || null, onEnd: h.onEnd || null, onStatus: h.onStatus || null, onLevel: h.onLevel || null };
    const rec = new Ctor();
    webRec = rec;
    rec.lang = 'en-US';
    rec.interimResults = true;
    rec.continuous = false;
    rec.maxAlternatives = 1;
    rec.onresult = ev => {
      if (!active) return;
      let t = '';
      for (let i = 0; i < ev.results.length; i++) t += ev.results[i][0].transcript + ' ';
      t = t.replace(/\s+/g, ' ').trim();
      if (t) { lastText = t; if (handlers.onPartial) handlers.onPartial(t); }
    };
    rec.onerror = ev => {
      if (!active) return;
      const code = (ev && ev.error) || 'error';
      if (code === 'no-speech' || code === 'aborted') return; // 交给 onend 收尾
      webRec = null;
      endSession('', code);
    };
    rec.onend = () => {
      webRec = null;
      endSession(lastText, null);
    };
    try { rec.start(); } catch (e) {
      active = false; webRec = null;
      handlers = EMPTY_HANDLERS();
      return { ok: false, error: String((e && e.message) || e) };
    }
    return { ok: true };
  }

  const voice = {
    available,
    parseSpelled,
    async start(h) {
      h = h || {};
      const plugin = getNative();
      if (plugin) return startNative(plugin, h);
      const Ctor = getWebCtor();
      if (Ctor) return startWeb(Ctor, h);
      return { ok: false, error: 'unavailable' };
    },
    stop() {
      if (!active) return;
      if (webRec) { try { webRec.stop(); } catch (e) {} return; } // onend 会收尾
      stopNative();
      clearTimeout(endTimer);
      endTimer = setTimeout(() => {
        if (!active) return;
        endSession(lastText, lastText ? null : 'speech_timeout');
      }, 2600);
    },
    cancel() {
      clearTimeout(endTimer);
      active = false;
      nativeMode = false;
      handlers = EMPTY_HANDLERS();
      if (webRec) { try { webRec.abort(); } catch (e) {} webRec = null; }
      cancelNative();
      clearNativeListeners();
    },
    isListening() { return active; }
  };
  XY.voice = voice;
})();
