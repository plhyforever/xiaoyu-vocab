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
  function endSession(text, err, info) {
    if (!active) return;
    active = false;
    clearTimeout(endTimer);
    const cb = handlers.onEnd;
    handlers = EMPTY_HANDLERS();
    clearNativeListeners();
    if (nativeMode) { nativeMode = false; cancelNative(); }
    if (webRec) { webRec = null; }
    if (cb) { try { cb(text || '', err || null, info || null); } catch (e) { console.warn('[voice] onEnd', e); } }
  }

  // 兜底收尾：先向原生查询诊断信息（事件轨迹/引擎/麦克风），再回调页面
  function endWithDiag(plugin, text, err) {
    if (!active) return;
    let done = false;
    const go = info => {
      if (done || !active) return;
      done = true;
      endSession(text, err, info);
    };
    try {
      if (plugin && typeof plugin.getDiagnostics === 'function') {
        Promise.resolve(plugin.getDiagnostics()).then(d => go(d)).catch(() => go(null));
        setTimeout(() => go(null), 500);
        return;
      }
    } catch (e) {}
    go(null);
  }

  // 系统语音识别服务的可读名称
  function shortEngine(engine) {
    const s = String(engine || '');
    if (!s) return '未知';
    if (/google/i.test(s)) return 'Google 语音服务';
    if (/speechassist|heytap|coloros|breeno|oplus/i.test(s)) return 'OPPO/一加系统语音服务';
    if (/miui|xiaomi|mibrain|aicore/i.test(s)) return '小米语音服务';
    if (/iflytek|xunfei/i.test(s)) return '讯飞语音';
    if (/baidu/i.test(s)) return '百度语音';
    if (/honor|huawei|hispeech/i.test(s)) return '华为语音服务';
    if (/vivo|jovi|bbk/i.test(s)) return 'vivo 语音服务';
    if (/samsung|bixby/i.test(s)) return '三星语音服务';
    const parts = s.split('/');
    return parts[parts.length - 1] || s;
  }

  // 诊断信息拼成一行（错误卡片与设置页共用）
  function diagText(info) {
    if (!info) return '';
    const parts = [];
    if (info.engine !== undefined) parts.push('引擎 ' + shortEngine(info.engine));
    if (info.onDevice !== undefined) parts.push('离线识别' + (info.onDevice ? '可用' : '不支持'));
    if (info.heard !== undefined) parts.push('语音服务' + (info.heard ? '收到声音' : '未收到声音'));
    if (typeof info.micDb === 'number' && info.micDb !== -2) {
      parts.push(info.micDb === -1 ? '麦克风自检失败' : '麦克风电平 ' + info.micDb + 'dB' + (info.micDb > -45 ? '（有声音）' : '（近乎无声）'));
    }
    if (typeof info.micPeakDb === 'number' && info.micPeakDb !== -2 && info.micPeakDb !== info.micDb) {
      parts.push('峰值 ' + info.micPeakDb + 'dB');
    }
    if (info.trace) parts.push('过程 ' + info.trace);
    return parts.join(' ｜ ');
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
      let alts = [];
      try {
        if (d && typeof d.alternativesJson === 'string') {
          const parsed = JSON.parse(d.alternativesJson);
          if (Array.isArray(parsed)) alts = parsed.filter(x => typeof x === 'string' && x.trim());
        }
      } catch (e) {}
      const t = (d && d.text) || lastText || alts[0] || '';
      if (!t && !alts.length) { endWithDiag(plugin, '', 'no_match'); return; }
      lastText = t;
      endSession(t, null, { alternatives: alts, onDevice: !!(d && d.onDevice) });
    };
    const onError = d => {
      if (!active) return;
      endSession('', (d && d.code) || 'error', d);
    };
    const onState = d => {
      if (!active) return;
      const st = d && d.status;
      // 切换/重启尝试时清掉上一次尝试遗留的兜底计时器，避免误伤新尝试
      if (st === 'started' || st === 'retry' || st === 'retryFresh') clearTimeout(endTimer);
      if (st === 'endOfSpeech') {
        clearTimeout(endTimer);
        if (lastText) {
          // 已听到部分内容：稍等最终结果，超时后直接用已听到的内容判定
          endTimer = setTimeout(() => {
            if (!active) return;
            endSession(lastText, null);
          }, 2500);
        } else {
          // 还没听到内容：耐心等引擎返回最终结果或错误（原生侧说完 6 秒会兜底并轮换引擎）
          endTimer = setTimeout(() => {
            if (!active) return;
            endWithDiag(plugin, '', 'no_result');
          }, 7500);
        }
      } else if (st === 'retry' || st === 'retryFresh') {
        if (handlers.onStatus) {
          const which = d && d.onDevice ? '设备端离线识别' : '系统语音识别';
          let msg = '重试中…';
          if (st === 'retry' && d && d.attempt && d.total) msg = '切换' + which + '重试（' + d.attempt + '/' + d.total + '）…';
          else if (st === 'retryFresh') msg = '识别服务未响应，重新启动中…';
          handlers.onStatus(msg);
        }
      } else if (st === 'speech') {
        if (handlers.onStatus) handlers.onStatus('正在听…一个字母一个字母读');
      } else if (st === 'ready') {
        if (handlers.onStatus) handlers.onStatus('请开始一个字母一个字母地读，读完停顿一下或点「说完了」…');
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

    // 4) 启动识别；若 45 秒内没有任何结果（多档引擎轮换需要时间），自动收尾（带诊断）
    endTimer = setTimeout(() => {
      if (!active) return;
      stopNative();
      endTimer = setTimeout(() => {
        if (!active) return;
        if (lastText) endSession(lastText, null);
        else endWithDiag(plugin, '', 'no_result');
      }, 4000);
    }, 45000);

    try {
      const res = await plugin.start({ language: 'en-US', partialResults: false, onDevice: false, onDeviceFallback: true, maxResults: 5 });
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
    // 浏览器兜底：个别引擎 start 后既不回调结果也不触发 onend，15 秒后强制收尾，避免界面一直停在「正在听」
    clearTimeout(endTimer);
    endTimer = setTimeout(() => {
      if (!active) return;
      endSession(lastText, lastText ? null : 'no-speech');
    }, 15000);
    return { ok: true };
  }

  const voice = {
    available,
    parseSpelled,
    diagText,
    shortEngine,
    async diagnostics() {
      const plugin = getNative();
      if (!plugin || typeof plugin.getDiagnostics !== 'function') return null;
      try { return await plugin.getDiagnostics(); } catch (e) { return null; }
    },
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
      const plugin = getNative();
      stopNative();
      clearTimeout(endTimer);
      endTimer = setTimeout(() => {
        if (!active) return;
        if (lastText) endSession(lastText, null);
        else endWithDiag(plugin, '', 'no_result');
      }, 3500);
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
