// 示例插件 1：一键切换主题 + 注入自定义样式（演示顶栏按钮与 CSS 注入）
XiaoYu.registerPlugin({
  id: 'theme-quick',
  name: '快捷换肤',
  version: '1.0',
  description: '顶栏一键切换清爽白 / 纸张米色 / 护眼深色',
  install(api) {
    const order = ['light', 'paper', 'dark'];
    const names = { light: '☀️', paper: '📜', dark: '🌙' };
    api.injectCSS(`
      .word-card { letter-spacing: 0.2px; }
      .btn { transition: transform .08s; }
      .btn:active { transform: scale(.97); }
    `);
    const menu = api.addMenuItem({
      label: names[api.settings.get('theme')] || '☀️',
      onClick() {
        const cur = api.settings.get('theme');
        const next = order[(order.indexOf(cur) + 1) % order.length];
        menu.label = names[next] || '☀️';
        api.settings.set({ theme: next });
        api.app.rerender();
        api.ui.toast('主题：' + ({ light: '清爽白', paper: '纸张米色', dark: '护眼深色' })[next]);
      }
    });
    api.hook('onSettingsChanged', (s) => {
      // 主题变化时同步按钮图标（含重绘后重建的按钮）
      menu.label = names[s.theme] || '☀️';
      const btn = document.querySelector('#topbar-extra button');
      if (btn) btn.textContent = menu.label;
    });
  }
});
