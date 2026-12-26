// 示例插件 3：单词助记笔记（演示 afterRenderCard 钩子扩展卡片）
XiaoYu.registerPlugin({
  id: 'word-notes',
  name: '单词助记笔记',
  version: '1.0',
  description: '在背诵卡片上为任意单词添加助记笔记',
  install(api) {
    api.hook('afterRenderCard', (p) => {
      const key = 'notes.' + p.word.id;
      const note = api.storage.get(key, '');
      const box = document.createElement('div');
      box.className = 'card';
      box.style.marginTop = '12px';
      box.innerHTML = '<div class="row between"><span class="muted small">✍️ 助记笔记</span></div>' +
        '<textarea id="plugin-note" rows="2" placeholder="给 ' + api.ui.esc(p.word.word) + ' 写一句助记…" style="margin-top:8px">' + api.ui.esc(note) + '</textarea>';
      p.container.appendChild(box);
      const ta = box.querySelector('#plugin-note');
      ta.oninput = () => api.storage.set(key, ta.value);
    });
  }
});
