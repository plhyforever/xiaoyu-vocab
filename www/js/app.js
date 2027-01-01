(function () {
  const XY = window.XY = window.XY || {};
  const ui = XY.ui;
  // 底部导航（首页 / 词库 / 统计 / 设置）；「学习页」不占导航位，从首页进入
  const BASE_TABS = [
    { id: 'home', title: '小鱼背单词', icon: '🏠' },
    { id: 'words', title: '词库', icon: '📚' },
    { id: 'stats', title: '统计', icon: '📊' },
    { id: 'settings', title: '设置', icon: '⚙️' }
  ];
  const HIDDEN_TABS = [
    { id: 'study', title: '学习', icon: '📖', hidden: true }
  ];
  const CARD_HEX = { light: '#ffffff', dark: '#1e252e', paper: '#fffdf7' };
  let current = 'home';
  let backFn = null;

  function hexToRgba(hex, alpha) {
    const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || '').trim());
    if (!m) return 'rgba(255,255,255,' + alpha + ')';
    const n = parseInt(m[1], 16);
    return 'rgba(' + ((n >> 16) & 255) + ',' + ((n >> 8) & 255) + ',' + (n & 255) + ',' + alpha + ')';
  }
  function clamp(n, min, max) { n = Number(n); return isNaN(n) ? min : Math.min(max, Math.max(min, n)); }

  function applyTheme() {
    const theme = XY.store.getSettings().theme;
    document.body.setAttribute('data-theme', theme);
    const themes = {
      dark: { '--bg': '#161b22', '--card': '#1e252e', '--text': '#e6edf3', '--muted': '#93a1b0', '--border': '#303945', '--accent': '#4ec9b0', '--accent-soft': '#1c3a36' },
      paper: { '--bg': '#f5f1e6', '--card': '#fffdf7', '--text': '#3a352c', '--muted': '#857c6b', '--border': '#e4dcc8', '--accent': '#9c6b3f', '--accent-soft': '#f2e7d5' },
      light: {}
    };
    const root = document.documentElement;
    Object.keys(themes[theme] || {}).forEach(k => root.style.setProperty(k, themes[theme][k]));
    if (!themes[theme] || !Object.keys(themes[theme]).length) {
      ['--bg', '--card', '--text', '--muted', '--border', '--accent', '--accent-soft'].forEach(k => root.style.removeProperty(k));
    }
    applyBackground();
  }

  // 背景图 / 透明度 / 模糊 / 卡片透明度：由设置页调用，插件也可调用 XY.app.applyBackground()
  // overrides 供滑块拖动时实时预览，松手后再写入设置，避免高频写 localStorage 与触发插件钩子
  function applyBackground(overrides) {
    const root = document.documentElement;
    const s = overrides ? Object.assign(XY.store.getSettings(), overrides) : XY.store.getSettings();
    const img = XY.store.get('bgImage', '') || '';
    const has = !!img;
    document.body.classList.toggle('has-bg', has);
    const layer = document.getElementById('bg-image');
    if (layer) layer.style.backgroundImage = has ? 'url("' + img.replace(/"/g, '\\"') + '")' : 'none';
    root.style.setProperty('--bg-img-opacity', String(clamp(s.bgOpacity, 0, 100) / 100));
    root.style.setProperty('--bg-blur', clamp(s.bgBlur, 0, 30) + 'px');
    const cardHex = CARD_HEX[s.theme] || CARD_HEX.light;
    if (has) root.style.setProperty('--card-bg', hexToRgba(cardHex, clamp(s.cardOpacity, 0, 100) / 100));
    else root.style.removeProperty('--card-bg');
  }

  function allTabs() {
    const dynamic = XY.plugins.extraTabs.map(t => ({ id: t.id, title: t.title, icon: t.icon || '✨', plugin: t }));
    return BASE_TABS.concat(HIDDEN_TABS, dynamic);
  }

  function renderTabs() {
    const nav = document.getElementById('tabbar');
    const visible = allTabs().filter(t => !t.hidden);
    const cur = allTabs().find(t => t.id === current);
    const hideNav = !!(cur && cur.hidden);
    nav.style.display = hideNav ? 'none' : '';
    document.body.classList.toggle('no-tabbar', hideNav);
    nav.innerHTML = visible.map(t =>
      '<button class="tab ' + (current === t.id ? 'active' : '') + '" data-tab="' + ui.esc(t.id) + '">' +
      '<span class="ico">' + (t.icon || '✨') + '</span><span>' + ui.esc(t.title) + '</span></button>'
    ).join('');
    nav.querySelectorAll('[data-tab]').forEach(b => b.onclick = () => navigate(b.dataset.tab));
  }

  function renderTopbar() {
    const back = document.getElementById('back-btn');
    if (back) {
      back.style.display = backFn ? '' : 'none';
      back.onclick = backFn ? () => backFn() : null;
    }
    const extra = document.getElementById('topbar-extra');
    extra.innerHTML = '';
    (XY.plugins.extraMenu || []).forEach(m => {
      const b = document.createElement('button');
      b.className = 'btn sm ghost';
      b.textContent = m.label || m.icon || '✨';
      b.onclick = m.onClick;
      m._el = b;
      extra.appendChild(b);
    });
  }

  // 顶部返回键：当前页面调用 setBack(fn) 显示返回键并绑定行为；传空隐藏
  function setBack(fn) {
    backFn = typeof fn === 'function' ? fn : null;
    renderTopbar();
  }

  function render() {
    renderTabs();
    renderTopbar();
    const tab = allTabs().find(t => t.id === current) || BASE_TABS[0];
    const view = XY.views[current];
    const title = (view && typeof view.getTitle === 'function') ? view.getTitle() : (tab.title === '小鱼背单词' ? '小鱼背单词' : tab.title);
    document.getElementById('title').textContent = title;
    const main = document.getElementById('main');
    main.innerHTML = '';
    try {
      if (tab.plugin && tab.plugin.render) tab.plugin.render(main);
      else if (view) view.render(main);
      else main.innerHTML = '<div class="card"><h2>页面不存在</h2></div>';
    } catch (e) {
      main.innerHTML = '<div class="card"><h2>页面出错</h2><p class="muted">' + ui.esc(e.message) + '</p></div>';
      console.error(e);
    }
  }

  function navigate(id) {
    if (current !== id) {
      const prev = allTabs().find(t => t.id === current);
      if (prev) {
        try {
          if (prev.plugin && prev.plugin.onHide) prev.plugin.onHide();
          else if (XY.views[current] && XY.views[current].onHide) XY.views[current].onHide();
        } catch (e) { console.warn(e); }
      }
      current = id;
      backFn = null;
      const tab = allTabs().find(t => t.id === id);
      if (tab && tab.plugin && tab.plugin.onShow) tab.plugin.onShow();
      else if (XY.views[id] && XY.views[id].onShow) XY.views[id].onShow();
    }
    render();
  }

  XY.app = {
    navigate, render, renderTabs, renderTopbar, setBack, applyTheme, applyBackground,
    current: () => current,
    openStudy: (kind, opts) => XY.views.study && XY.views.study.open(kind, opts)
  };

  async function boot() {
    applyTheme();
    await XY.store.loadBuiltin();
    await XY.plugins.init();
    render();
    XY.plugins.callHook('onAppReady', { app: XY.app });
    if (XY.reminders) XY.reminders.init();
  }
  boot();
})();
