/* 语音拼写输入（一个字母一个字母地读出单词）
 * 安卓端：系统 SpeechRecognizer（@capacitor-community/speech-recognition 插件，离线/在线取决于设备语音服务）
 * 浏览器预览：Web Speech API（SpeechRecognition / webkitSpeechRecognition）
 * 对外接口：
 *   XY.voice.available() -> boolean
 *   XY.voice.start({ onPartial(text), onEnd(text, errorCode?) }) -> Promise<{ok, error?}>
 *   XY.voice.stop()     // 结束收音，随后触发 onEnd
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

  let listeners = [];
  let webRec = null;
  let active = false;
  let handlers = { onPartial: null, onEnd: null };
  let lastText = '';
  let endTimer = null;

  function getNative() {
    try {
      const cap = window.Capacitor;
      if (!cap) return null;
      if (cap.Plugins && cap.Plugins.SpeechRecognition) return cap.Plugins.SpeechRecognition;
      if (typeof cap.registerPlugin === 'function') return cap.registerPlugin('SpeechRecognition');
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

  function scheduleFinish(delay) {
    clearTimeout(endTimer);
    endTimer = setTimeout(() => {
      if (!active) return;
      active = false;
      const text = lastText;
      const cb = handlers.onEnd;
      handlers = { onPartial: null, onEnd: null };
      clearNativeListeners();
      if (cb) { try { cb(text); } catch (e) { console.warn('[voice] onEnd', e); } }
    }, delay == null ? 500 : delay);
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
    let perm = null;
    try { perm = await plugin.checkPermissions(); } catch (e) {}
    if (!perm || perm.speechRecognition !== 'granted') {
      try { perm = await plugin.requestPermissions(); } catch (e) {}
    }
    if (!perm || perm.speechRecognition !== 'granted') return { ok: false, error: 'perm' };
    let avail = true;
    try { const r = await plugin.available(); avail = !r || r.available !== false; } catch (e) {}
    if (!avail) return { ok: false, error: 'unavailable' };

    clearNativeListeners();
    lastText = ''; active = true; handlers = h;
    try {
      const l1 = await plugin.addListener('partialResults', d => {
        if (!active) return;
        const t = (d && d.matches && d.matches[0]) || '';
        if (t) { lastText = t; if (handlers.onPartial) handlers.onPartial(t); }
      });
      listeners.push(l1);
      const l2 = await plugin.addListener('listeningState', d => {
        if (!active) return;
        if (d && d.status === 'stopped') scheduleFinish(550);
      });
      listeners.push(l2);
      await plugin.start({ language: 'en-US', maxResults: 1, partialResults: true, popup: false, prompt: '请一个字母一个字母地读出单词' });
    } catch (e) {
      active = false;
      clearNativeListeners();
      handlers = { onPartial: null, onEnd: null };
      return { ok: false, error: String((e && e.message) || e) };
    }
    return { ok: true };
  }

  async function startWeb(Ctor, h) {
    clearNativeListeners();
    lastText = ''; active = true; handlers = h;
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
      active = false;
      clearTimeout(endTimer);
      const cb = handlers.onEnd;
      handlers = { onPartial: null, onEnd: null };
      webRec = null;
      if (cb) cb(lastText, code);
    };
    rec.onend = () => {
      webRec = null;
      if (!active) return;
      active = false;
      clearTimeout(endTimer);
      const cb = handlers.onEnd;
      handlers = { onPartial: null, onEnd: null };
      if (cb) cb(lastText);
    };
    try { rec.start(); } catch (e) {
      active = false; webRec = null;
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
      scheduleFinish(800);
    },
    cancel() {
      clearTimeout(endTimer);
      active = false;
      handlers = { onPartial: null, onEnd: null };
      if (webRec) { try { webRec.abort(); } catch (e) {} webRec = null; }
      stopNative();
      clearNativeListeners();
    },
    isListening() { return active; }
  };
  XY.voice = voice;
})();
