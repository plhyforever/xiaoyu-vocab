(function () {
  const XY = window.XY = window.XY || {};
  const ui = XY.ui;
  // page: 'main' | 'plugins'（插件作为设置的子页）；open: 各折叠分组是否展开
  const state = { page: 'main', open: { appearance: true } };

  function loadImage(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('图片读取失败'));
      img.src = src;
    });
  }

  // 相册图片 → 等比压缩为 JPEG dataURL（上限约 1.9MB 字符，控制在 localStorage 配额内）
  async function fileToDataURL(file) {
    if (!file || !/^image\//i.test(file.type || '')) throw new Error('请选择图片文件');
    const url = URL.createObjectURL(file);
    let img;
    try { img = await loadImage(url); } finally { URL.revokeObjectURL(url); }
    if (!img.naturalWidth || !img.naturalHeight) throw new Error('图片无效');
    let maxSide = 1600;
    for (let round = 0; round < 4; round++) {
      const scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
      const w = Math.max(1, Math.round(img.naturalWidth * scale));
      const h = Math.max(1, Math.round(img.naturalHeight * scale));
      const c = document.createElement('canvas');
      c.width = w; c.height = h;
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, w, h);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, 0, 0, w, h);
      let q = 0.86;
      while (q >= 0.44) {
        const data = c.toDataURL('image/jpeg', q);
        if (data && data.length > 100 && data.length <= 1900000) return data;
        q -= 0.12;
      }
      maxSide = Math.round(maxSide * 0.7);
    }
    throw new Error('图片过大，压缩后仍超出本地存储限制，请换一张较小的图片');
  }

  function section(id, title, body) {
    return '<details class="sec" data-sec="' + id + '"' + (state.open[id] ? ' open' : '') + '>' +
      '<summary>' + title + '</summary><div class="sec-body">' + body + '</div></details>';
  }
  function slider(id, label, value, min, max, unit) {
    return '<label class="field"><span class="field-head"><span>' + label + '</span>' +
      '<span class="range-val" id="' + id + '-val">' + value + unit + '</span></span>' +
      '<input type="range" id="' + id + '" min="' + min + '" max="' + max + '" step="1" value="' + value + '"></label>';
  }
  function checkRow(id, label, checked) {
    return '<label class="check-row"><span>' + label + '</span><input id="' + id + '" type="checkbox" class="chk"' + (checked ? ' checked' : '') + '></label>';
  }
  function numField(id, label, value, min, max) {
    return '<label class="field">' + label + '<input id="' + id + '" type="number" inputmode="numeric" min="' + min + '" max="' + max + '" value="' + value + '"></label>';
  }

  function render(container) {
    // —— 插件子页 ——
    if (state.page === 'plugins') {
      XY.app.setBack(() => { state.page = 'main'; XY.app.render(); });
      XY.views.plugins.render(container);
      return;
    }
    XY.app.setBack(null);

    const s = XY.store.getSettings();
    const bg = XY.store.get('bgImage', '') || '';
    const hasBg = !!bg;
    const themes = [['light', '清爽白'], ['dark', '护眼深色'], ['paper', '纸张米色']];

    // 1) 外观
    let appear = '<div class="bg-preview' + (hasBg ? ' has-img' : '') + '" id="bg-preview"' +
      (hasBg ? ' style="background-image:url(\'' + bg + '\')"' : '') + '>' +
      (hasBg ? '' : '未设置背景图') + '</div>' +
      '<div class="row" style="margin:10px 0">' +
      '<button class="btn sm" id="bg-pick">选择图片</button>' +
      '<button class="btn sm" id="bg-clear"' + (hasBg ? '' : ' disabled') + '>移除</button>' +
      '</div><input type="file" id="bg-file" accept="image/*" style="display:none">' +
      slider('bg-op', '背景图不透明度', s.bgOpacity, 0, 100, '%') +
      slider('bg-card-op', '卡片不透明度', s.cardOpacity, 30, 100, '%') +
      slider('bg-blur', '背景模糊', s.bgBlur, 0, 30, 'px') +
      '<label class="field">主题<select id="s-theme">' +
      themes.map(([k, l]) => '<option value="' + k + '"' + (s.theme === k ? ' selected' : '') + '>' + l + '</option>').join('') +
      '</select></label>' +
      '<div class="switch-box">' + checkRow('s-ipa', '显示音标', s.showPhonetic) + '</div>';

    // 2) 背诵
    let recite = '<div class="field-grid">' +
      numField('s-new', '每日新词数', s.dailyNew, 1, 500) +
      numField('s-limit', '每日复习上限', s.dailyReviewLimit, 1, 2000) +
      numField('s-dict', '每次默写词数', s.dictationLimit, 1, 100) +
      numField('s-surprise', '抽检比例（%）', s.surpriseRate, 0, 60) +
      numField('s-grad', '移出不熟集需连对', s.shakyGraduate, 2, 20) +
      numField('s-boost', '每次加练不熟词', s.shakyBoost, 0, 20) +
      '</div>' +
      '<label class="field">复习间隔（天，逗号分隔）<input id="s-intervals" value="' + ui.esc((s.intervals || []).join(',')) + '"></label>' +
      '<label class="field">短时复习（分钟，逗号分隔）<input id="s-steps" value="' + ui.esc((s.shortSteps || []).join(',')) + '" placeholder="5,30"></label>' +
      '<div class="muted small" style="margin:-4px 0 10px">答错或抽检失败的词会进入不熟单词集，连续答对设定次数后移出；复习时会随机混入已学旧词。</div>' +
      '<label class="field">默认模式<select id="s-mode">' +
      [['card', '卡片记忆'], ['en2cn', '看英说中'], ['cn2en', '看中拼英'], ['hand', '手写默写'], ['voice', '语音拼写']]
        .map(([k, l]) => '<option value="' + k + '"' + (s.defaultMode === k ? ' selected' : '') + '>' + l + '</option>').join('') +
      '</select></label>' +
      '<div class="switch-box">' +
      checkRow('s-shuffle', '顺序打乱', s.shuffle) +
      checkRow('s-speak-new', '遇到新词自动朗读', s.autoSpeakNew !== false) +
      checkRow('s-speak', '翻开卡片自动发音', s.autoSpeak) +
      '</div>';

    // 3) 手写与默写
    const hand = '<div class="switch-box">' +
      checkRow('s-hand-land', '进入手写时自动横屏', s.handLandscape) +
      checkRow('s-hand-ocr', '手写后自动识别', s.handOCR) +
      '</div>' +
      '<div class="muted small">默写时看中文手写英文，识别后直接判对错；手写界面可随时切换横屏 / 竖屏。</div>' +
      '<div class="muted small" id="voice-diag-line" style="margin-top:8px">语音拼写：检测系统语音识别引擎…</div>';

    // 4) 提醒
    const remind = checkRow('s-remind', '每日定时提醒', s.reminderEnabled) +
      '<label class="field">提醒时间<input id="s-remind-time" type="time" value="' + ui.esc(s.reminderTime || '20:00') + '"></label>' +
      '<div class="row wrap"><button class="btn sm primary" id="remind-apply">保存并启用</button><button class="btn sm" id="remind-test">发送测试通知</button></div>' +
      '<div class="muted small" style="margin-top:8px">首次开启时系统会询问通知权限。</div>';

    // 5) 数据
    const data = '<div class="row wrap"><button class="btn sm" id="backup-btn">备份数据</button>' +
      '<button class="btn sm" id="restore-btn">从备份恢复</button>' +
      '<button class="btn sm danger" id="reset-progress">清空背诵进度</button>' +
      '<input type="file" id="restore-file" accept=".json" style="display:none"></div>';

    const pluginCount = Array.from(XY.plugins.registry.values()).filter(p => p.enabled).length;
    const pluginsCard = '<div class="card plugin-entry"><button class="entry-row" id="open-plugins">' +
      '<span><strong>插件</strong><span class="muted small">已启用 ' + pluginCount + ' 个</span></span><span class="hb-arrow">›</span></button></div>';

    let html = section('appearance', '外观', appear) +
      section('recite', '背诵', recite) +
      section('hand', '手写与默写', hand) +
      section('remind', '提醒', remind) +
      pluginsCard +
      section('data', '数据', data) +
      '<div class="about muted small">小鱼背单词 v1.4.1 · 作者：周奥央</div>';

    container.innerHTML = html;

    // 折叠状态记忆
    container.querySelectorAll('details.sec').forEach(d => {
      d.addEventListener('toggle', () => { state.open[d.dataset.sec] = d.open; });
    });

    // —— 背景 ——
    const fileInput = document.getElementById('bg-file');
    document.getElementById('bg-pick').onclick = () => fileInput.click();
    fileInput.onchange = async () => {
      const f = fileInput.files && fileInput.files[0];
      if (!f) return;
      ui.toast('正在处理图片…');
      try {
        const image = await fileToDataURL(f);
        XY.store.set('bgImage', image);
        XY.app.applyBackground();
        ui.toast('背景已更新');
        XY.app.render();
      } catch (e) {
        ui.toast((e && e.message) || '图片处理失败');
      }
      fileInput.value = '';
    };
    document.getElementById('bg-clear').onclick = () => {
      XY.store.remove('bgImage');
      XY.app.applyBackground();
      ui.toast('已移除背景');
      XY.app.render();
    };
    function bindSlider(id, key, unit) {
      const el = document.getElementById(id);
      const label = document.getElementById(id + '-val');
      if (!el) return;
      // 拖动时实时预览，松手（change）才落盘，避免高频写存储与反复触发插件钩子
      el.oninput = () => {
        const v = Number(el.value);
        label.textContent = v + unit;
        XY.app.applyBackground({ [key]: v });
      };
      el.onchange = () => {
        XY.store.setSettings({ [key]: Number(el.value) });
        XY.app.applyBackground();
      };
    }
    bindSlider('bg-op', 'bgOpacity', '%');
    bindSlider('bg-card-op', 'cardOpacity', '%');
    bindSlider('bg-blur', 'bgBlur', 'px');

    // —— 外观其它 ——
    const themeSel = document.getElementById('s-theme');
    themeSel.onchange = () => { XY.store.setSettings({ theme: themeSel.value }); XY.app.applyTheme(); };
    const ipa = document.getElementById('s-ipa');
    ipa.onchange = () => XY.store.setSettings({ showPhonetic: ipa.checked });

    // —— 背诵（改动即保存） ——
    function bindNum(id, key) {
      const el = document.getElementById(id);
      if (!el) return;
      el.onchange = () => {
        let v = parseInt(el.value, 10);
        const min = parseInt(el.min, 10), max = parseInt(el.max, 10);
        const cur = XY.store.getSettings()[key];
        if (!isFinite(v)) v = cur;
        v = Math.max(min, Math.min(max, v));
        el.value = v;
        XY.store.setSettings({ [key]: v });
      };
    }
    bindNum('s-new', 'dailyNew');
    bindNum('s-limit', 'dailyReviewLimit');
    bindNum('s-dict', 'dictationLimit');
    bindNum('s-surprise', 'surpriseRate');
    bindNum('s-grad', 'shakyGraduate');
    bindNum('s-boost', 'shakyBoost');

    const intEl = document.getElementById('s-intervals');
    intEl.onchange = () => {
      const arr = intEl.value.split(/[,，\s]+/).map(x => parseInt(x, 10)).filter(x => x > 0);
      if (!arr.length) {
        ui.toast('至少填一个正整数天数');
        intEl.value = (XY.store.getSettings().intervals || []).join(',');
        return;
      }
      XY.store.setSettings({ intervals: arr });
      intEl.value = arr.join(',');
    };
    const stepsEl = document.getElementById('s-steps');
    stepsEl.onchange = () => {
      const raw = stepsEl.value.trim();
      const arr = raw ? raw.split(/[,，\s]+/).map(x => parseInt(x, 10)).filter(x => x > 0).slice(0, 6) : [];
      if (raw && !arr.length) {
        ui.toast('请填写正整数分钟数，例如 5,30');
        stepsEl.value = (XY.store.getSettings().shortSteps || []).join(',');
        return;
      }
      XY.store.setSettings({ shortSteps: arr });
      stepsEl.value = arr.join(',');
    };
    const modeSel = document.getElementById('s-mode');
    modeSel.onchange = () => XY.store.setSettings({ defaultMode: modeSel.value });
    const shuffle = document.getElementById('s-shuffle');
    shuffle.onchange = () => { XY.store.setSettings({ shuffle: shuffle.checked }); };
    const speakChk = document.getElementById('s-speak');
    speakChk.onchange = () => XY.store.setSettings({ autoSpeak: speakChk.checked });
    const speakNewChk = document.getElementById('s-speak-new');
    if (speakNewChk) speakNewChk.onchange = () => XY.store.setSettings({ autoSpeakNew: speakNewChk.checked });

    // —— 手写 ——
    const handLand = document.getElementById('s-hand-land');
    handLand.onchange = () => XY.store.setSettings({ handLandscape: handLand.checked });
    const handOcr = document.getElementById('s-hand-ocr');
    handOcr.onchange = () => XY.store.setSettings({ handOCR: handOcr.checked });

    // —— 语音识别诊断（仅展示系统语音服务信息） ——
    const vd = document.getElementById('voice-diag-line');
    if (vd && XY.voice && typeof XY.voice.diagnostics === 'function') {
      XY.voice.diagnostics().then(d => {
        if (d) vd.textContent = '语音拼写：' + XY.voice.diagText(d);
        else vd.textContent = '语音拼写：浏览器预览模式（安卓端使用系统语音识别）';
      }).catch(() => { vd.textContent = ''; });
    }

    // —— 提醒（勾选开关或改时间都会立即保存并应用，不必再点「保存并启用」） ——
    const remindChk = document.getElementById('s-remind');
    const remindTimeEl = document.getElementById('s-remind-time');
    async function saveReminder() {
      const enabled = remindChk.checked;
      const time = remindTimeEl.value || '20:00';
      XY.store.setSettings({ reminderEnabled: enabled, reminderTime: time });
      const res = await XY.reminders.apply();
      if (res.scheduled) ui.toast('已设置每日 ' + String(res.hour).padStart(2, '0') + ':' + String(res.minute).padStart(2, '0') + ' 提醒' + (res.degraded ? '（未授予精确提醒，可能略有延迟）' : ''));
      else if (res.reason === 'web') { if (enabled) ui.toast('当前为网页预览，到时间会在页面内提示'); }
      else if (res.reason === 'denied') ui.toast('通知权限被拒绝，请在系统设置中允许本应用发送通知');
      else if (res.reason === 'disabled') ui.toast('已关闭每日提醒');
      else ui.toast('提醒设置失败：' + (res.error || res.reason || '未知原因'));
    }
    remindChk.onchange = saveReminder;
    remindTimeEl.onchange = saveReminder;
    document.getElementById('remind-apply').onclick = saveReminder;
    document.getElementById('remind-test').onclick = () => XY.reminders.test();

    // —— 插件入口 ——
    document.getElementById('open-plugins').onclick = () => {
      if (XY.views.plugins && XY.views.plugins.resetEditor) XY.views.plugins.resetEditor();
      state.page = 'plugins'; XY.app.render();
    };

    // —— 数据 ——
    document.getElementById('backup-btn').onclick = () => {
      const dataObj = {};
      XY.store.keys().forEach(k => { dataObj[k] = XY.store.get(k); });
      ui.download('xiaoyu-backup-' + ui.todayStr() + '.json', JSON.stringify({ app: 'xiaoyu-vocab', version: 1, data: dataObj }, null, 2), 'application/json');
    };
    const rf = document.getElementById('restore-file');
    document.getElementById('restore-btn').onclick = () => rf.click();
    rf.onchange = async () => {
      const f = rf.files && rf.files[0];
      rf.value = '';
      if (!f) return;
      let obj;
      try { obj = JSON.parse(await f.text()); }
      catch (e) { ui.toast('恢复失败：文件不是有效的 JSON'); return; }
      if (!obj || !obj.data || typeof obj.data !== 'object') { ui.toast('恢复失败：备份格式不正确'); return; }
      ui.confirm('从备份恢复会覆盖当前的词库、背诵进度、设置、插件与背景图，确定继续？', async () => {
        try {
          XY.store.clearAll();
          Object.keys(obj.data).forEach(k => XY.store.set(k, obj.data[k]));
          XY.app.applyTheme();
          XY.app.applyBackground();
          if (XY.reminders && XY.reminders.apply) XY.reminders.apply();
          ui.toast('恢复成功，请重启应用以重新载入插件');
          XY.app.render();
        } catch (e) { ui.toast('恢复失败：' + e.message); }
      });
    };
    document.getElementById('reset-progress').onclick = () => ui.confirm('确定清空全部背诵进度？词库和插件不受影响。', () => {
      XY.store.clearProgress(); ui.toast('已清空'); XY.app.render();
    });
  }

  XY.views = XY.views || {};
  XY.views.settings = {
    title: '设置',
    render,
    onShow() { state.page = 'main'; }
  };
})();
