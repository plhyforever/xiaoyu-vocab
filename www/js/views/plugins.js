(function () {
  const XY = window.XY = window.XY || {};
  const ui = XY.ui;
  const state = { editing: null, code: '', name: '', desc: '', version: '' };

  const API_DOC = [
    '<strong>XiaoYu.registerPlugin({ id, name, version, description, install(api) })</strong>',
    '• api.registerPage({ id, title, icon, render(container) }) — 新增底部页面',
    '• api.addMenuItem({ label, onClick }) — 顶栏按钮',
    '• api.injectCSS(css) — 注入样式',
    '• api.hook(name, fn) — 挂载钩子，函数返回 false 可中止流程',
    '• api.srs.setScheduler(fn) — 替换记忆间隔算法',
    '• api.words / api.srs / api.settings / api.storage / api.background / api.handwriting / api.reminders',
    '• api.ui / api.app — 弹窗、提示、导航、重载',
    '钩子：beforeRenderCard / afterRenderCard / beforeRate / afterRate / onReviewComplete / beforeImport / afterImport / onWordsChanged / onSettingsChanged / onAppReady / afterRenderStats'
  ].join('<br>');

  function openEditor(entry) {
    state.editing = entry ? entry.id : ('plugin-' + Date.now());
    state.code = entry ? entry.code : 'XiaoYu.registerPlugin({\n  id: "my-plugin",\n  name: "我的插件",\n  version: "1.0",\n  description: "在这里写你的功能",\n  install(api) {\n    api.hook("afterRate", (p) => {\n      api.ui.toast("刚背完：" + p.word.word);\n    });\n  }\n});\n';
    state.name = entry ? entry.name : '';
    state.version = entry ? entry.version : '1.0';
    state.desc = entry ? entry.description : '';
    XY.app.render();
  }

  function render(container) {
    if (state.editing) {
      let html = '<div class="card"><div class="row between"><h2>编辑插件</h2><button class="btn sm" id="editor-back">返回列表</button></div>' +
        '<label class="field">插件 ID<input id="ed-id" value="' + ui.esc(state.editing) + '" readonly></label>' +
        '<label class="field">名称<input id="ed-name" value="' + ui.esc(state.name) + '"></label>' +
        '<label class="field">版本 / 说明<div class="row"><input id="ed-ver" value="' + ui.esc(state.version) + '" style="flex:1"><input id="ed-desc" value="' + ui.esc(state.desc) + '" placeholder="一句话说明" style="flex:2"></div></label>' +
        '<textarea id="ed-code" class="code-editor" spellcheck="false">' + ui.esc(state.code) + '</textarea>' +
        '<div class="row" style="margin-top:10px"><button class="btn primary" id="ed-save" style="flex:1">保存并生效</button>' +
        '<button class="btn" id="ed-reload">仅重载</button></div></div>';
      html += '<div class="sec"><div class="sec-body"><h3 style="margin-top:0">API 速查</h3><div class="small muted">' + API_DOC + '</div></div></div>';
      container.innerHTML = html;
      document.getElementById('editor-back').onclick = () => { state.editing = null; XY.app.render(); };
      document.getElementById('ed-reload').onclick = () => {
        state.code = document.getElementById('ed-code').value;
        XY.plugins.execute(state.editing, state.code, 'user', true);
        ui.toast('已重载');
      };
      document.getElementById('ed-save').onclick = () => {
        const code = document.getElementById('ed-code').value;
        const name = document.getElementById('ed-name').value;
        const version = document.getElementById('ed-ver').value;
        const description = document.getElementById('ed-desc').value;
        try {
          XY.plugins.saveUserPlugin({ id: state.editing, name: name || state.editing, version, description, code, enabled: true });
          state.name = name; state.version = version; state.desc = description; state.code = code;
          ui.toast('已保存并生效');
        } catch (e) { ui.toast('保存失败：' + e.message); }
      };
      return;
    }

    const list = Array.from(XY.plugins.registry.values());
    let html = '<div class="card"><div class="row between"><h2>插件</h2><span class="muted small">' + list.length + ' 个</span></div>' +
      '<p class="muted small" style="margin:0 0 10px">扩展功能与界面，保存后立即生效，无需重新安装应用。</p>' +
      '<div class="row" style="flex-wrap:wrap"><button class="btn sm primary" id="new-plugin">+ 新建插件</button>' +
      '<button class="btn sm" id="import-plugin">导入 .js / .zip</button>' +
      '<input type="file" id="plugin-file" accept=".js,.zip,.json" style="display:none"></div></div>';

    html += '<div class="card"><h3 style="margin-top:0">已安装</h3>';
    if (!list.length) html += '<div class="muted small">暂无插件</div>';
    list.forEach(p => {
      html += '<div class="plugin-item"><div class="row between"><div><strong>' + ui.esc(p.name || p.id) + '</strong> ' +
        '<span class="chip">' + (p.source === 'builtin' ? '内置' : '自定义') + '</span> ' +
        '<span class="muted small">' + ui.esc(p.version || '') + '</span>' +
        (p.error ? '<div class="small" style="color:var(--danger)">错误：' + ui.esc(p.error) + '</div>' : '') +
        (p.description ? '<div class="muted small">' + ui.esc(p.description) + '</div>' : '') + '</div>' +
        '<button class="btn sm" data-toggle="' + ui.esc(p.id) + '">' + (p.enabled ? '停用' : '启用') + '</button></div>' +
        '<div class="row" style="margin-top:8px;flex-wrap:wrap"><button class="btn sm" data-edit="' + ui.esc(p.id) + '">编辑</button>' +
        '<button class="btn sm" data-reload="' + ui.esc(p.id) + '">重载</button>' +
        (p.source === 'user'
          ? '<button class="btn sm danger" data-remove="' + ui.esc(p.id) + '">删除</button>'
          : '<button class="btn sm" data-restore="' + ui.esc(p.id) + '">恢复默认</button>') +
        '</div></div>';
    });
    html += '</div>';
    html += '<details class="sec"><summary>插件 API</summary><div class="sec-body"><div class="small muted">' + API_DOC + '</div></div></details>';
    container.innerHTML = html;

    document.getElementById('new-plugin').onclick = () => openEditor(null);
    const pf = document.getElementById('plugin-file');
    document.getElementById('import-plugin').onclick = () => pf.click();
    pf.onchange = async () => {
      const f = pf.files && pf.files[0];
      if (!f) return;
      try {
        const n = await XY.plugins.importFile(f);
        ui.toast('已导入 ' + n + ' 个插件'); XY.app.render();
      } catch (e) { ui.toast('导入失败：' + e.message); }
    };
    container.querySelectorAll('[data-edit]').forEach(b => b.onclick = () => {
      const p = XY.plugins.registry.get(b.dataset.edit);
      if (p) openEditor(p);
    });
    container.querySelectorAll('[data-reload]').forEach(b => b.onclick = () => { XY.plugins.reload(b.dataset.reload); ui.toast('已重载'); XY.app.render(); });
    container.querySelectorAll('[data-toggle]').forEach(b => b.onclick = () => { XY.plugins.setEnabled(b.dataset.toggle, !XY.plugins.registry.get(b.dataset.toggle).enabled); XY.app.render(); });
    container.querySelectorAll('[data-remove]').forEach(b => b.onclick = () => ui.confirm('删除插件 ' + b.dataset.remove + '？', () => { XY.plugins.removeUserPlugin(b.dataset.remove); XY.app.render(); }));
    container.querySelectorAll('[data-restore]').forEach(b => b.onclick = () => {
      XY.plugins.restoreBuiltin(b.dataset.restore);
      ui.toast('已恢复内置版本'); XY.app.render();
    });
  }

  XY.views = XY.views || {};
  XY.views.plugins = { title: '插件', render, resetEditor() { state.editing = null; } };
})();
