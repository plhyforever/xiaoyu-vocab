(function () {
  const XY = window.XY = window.XY || {};
  let toastTimer = null;

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function toast(msg, ms) {
    const el = document.getElementById('toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), ms || 1800);
  }
  function modal(opts) {
    const root = document.getElementById('modal-root');
    const mask = document.createElement('div');
    mask.className = 'modal-mask';
    const box = document.createElement('div');
    box.className = 'modal';
    box.innerHTML = '<h3>' + esc(opts.title || '') + '</h3><div class="modal-body"></div>';
    const body = box.querySelector('.modal-body');
    if (typeof opts.body === 'string') body.innerHTML = opts.body;
    else if (opts.body) body.appendChild(opts.body);
    const actions = document.createElement('div');
    actions.className = 'row between';
    actions.style.marginTop = '14px';
    (opts.actions || [{ label: '关闭' }]).forEach(a => {
      const b = document.createElement('button');
      b.className = 'btn ' + (a.className || '');
      b.textContent = a.label;
      b.onclick = () => {
        const r = a.onClick ? a.onClick(body) : true;
        if (r !== false) close();
      };
      actions.appendChild(b);
    });
    box.appendChild(actions);
    mask.appendChild(box);
    mask.onclick = e => { if (e.target === mask) close(); };
    root.appendChild(mask);
    function close() { mask.remove(); }
    return { close, body };
  }
  function confirm(msg, onOk) {
    modal({
      title: '确认',
      body: '<p>' + esc(msg) + '</p>',
      actions: [
        { label: '取消' },
        { label: '确定', className: 'primary', onClick: () => { onOk && onOk(); } }
      ]
    });
  }
  function todayStr(d) {
    const t = d ? new Date(d) : new Date();
    return t.getFullYear() + '-' + String(t.getMonth() + 1).padStart(2, '0') + '-' + String(t.getDate()).padStart(2, '0');
  }
  // 发音：安卓端走系统原生 TTS（Capacitor TextToSpeech 插件，离线系统语音引擎）；浏览器端退回 speechSynthesis
  function getTTS() {
    try {
      const cap = window.Capacitor;
      if (!cap) return null;
      if (cap.Plugins && cap.Plugins.TextToSpeech) return cap.Plugins.TextToSpeech;
      if (typeof cap.registerPlugin === 'function') return cap.registerPlugin('TextToSpeech');
    } catch (e) {}
    return null;
  }
  async function speak(text) {
    text = String(text == null ? '' : text).trim();
    if (!text) return false;
    const tts = getTTS();
    if (tts && typeof tts.speak === 'function') {
      try {
        try { if (typeof tts.stop === 'function') await tts.stop(); } catch (e) {}
        await tts.speak({ text: text, lang: 'en-US', rate: 0.9, pitch: 1.0, volume: 1.0, category: 'playback' });
        return true;
      } catch (e) {
        console.warn('[tts] native speak failed, fallback to web speech', e);
      }
    }
    try {
      if (!('speechSynthesis' in window)) return false;
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.lang = 'en-US';
      u.rate = 0.9;
      window.speechSynthesis.speak(u);
      return true;
    } catch (e) { return false; }
  }
  function download(name, content, type) {
    const blob = new Blob([content], { type: type || 'text/plain;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 3000);
  }
  XY.ui = { esc, toast, modal, confirm, todayStr, speak, download };
})();
