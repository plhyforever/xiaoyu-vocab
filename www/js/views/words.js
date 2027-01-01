(function () {
  const XY = window.XY = window.XY || {};
  const ui = XY.ui;
  const state = { q: '', group: 'all', selectMode: false, selected: new Set(), limit: 60 };

  // 总复习：选择词数与词库组，从所选词库中随机抽取单词进入复习
  function openCramModal(defaultGroup) {
    const groups = XY.store.getGroups();
    const all = XY.store.getWords();
    const counts = {};
    all.forEach(w => { counts[w.groupId] = (counts[w.groupId] || 0) + 1; });
    const total = all.length;
    const defCount = defaultGroup === 'all' ? Math.min(20, total) : Math.min(20, counts[defaultGroup] || 20);
    const bodyHtml = '<p class="muted small" style="margin-top:0">从所选词库中随机抽取单词复习，不受到期时间限制。</p>' +
      '<label class="field">复习词数<input id="cram-count" type="number" inputmode="numeric" min="1" max="' + total + '" value="' + Math.max(1, defCount) + '"></label>' +
      '<div class="field"><span>选择词库</span><div class="cram-groups">' +
      groups.map(g => '<label class="check-row"><span>' + ui.esc(g.name) + ' <span class="muted small">' + (counts[g.id] || 0) + ' 词</span></span>' +
        '<input type="checkbox" class="chk" data-cram-group="' + ui.esc(g.id) + '"' + ((defaultGroup === 'all' || defaultGroup === g.id) ? ' checked' : '') + '></label>').join('') +
      '</div></div><div class="muted small" id="cram-avail"></div>';
    const m = ui.modal({
      title: '总复习',
      body: bodyHtml,
      actions: [
        { label: '取消' },
        { label: '开始复习', className: 'primary', onClick: (body) => {
            const checked = Array.from(body.querySelectorAll('[data-cram-group]:checked')).map(cb => cb.dataset.cramGroup);
            if (!checked.length) { ui.toast('至少选择一个词库'); return false; }
            const ids = new Set(checked);
            const pool = all.filter(w => ids.has(w.groupId));
            if (!pool.length) { ui.toast('所选词库没有单词'); return false; }
            let n = parseInt(body.querySelector('#cram-count').value, 10);
            if (!isFinite(n) || n < 1) n = 1;
            n = Math.min(n, pool.length);
            for (let i = pool.length - 1; i > 0; i--) {
              const j = Math.floor(Math.random() * (i + 1));
              const t = pool[i]; pool[i] = pool[j]; pool[j] = t;
            }
            XY.app.openStudy('cram', { words: pool.slice(0, n) });
        } }
      ]
    });
    const body = m.body;
    const cnt = body.querySelector('#cram-count');
    const avail = body.querySelector('#cram-avail');
    function refresh() {
      const checked = Array.from(body.querySelectorAll('[data-cram-group]:checked')).map(cb => cb.dataset.cramGroup);
      const sum = checked.reduce((a, id) => a + (counts[id] || 0), 0);
      avail.textContent = checked.length ? ('已选 ' + checked.length + ' 个词库，共 ' + sum + ' 词可选') : '请至少选择一个词库';
      cnt.max = String(Math.max(1, sum));
    }
    body.querySelectorAll('[data-cram-group]').forEach(cb => cb.onchange = refresh);
    refresh();
  }

  function render(container) {
    XY.app.setBack(null);
    const groups = XY.store.getGroups();
    const all = XY.store.getWords();
    const progress = XY.store.getProgress();
    const counts = {};
    all.forEach(w => { counts[w.groupId] = (counts[w.groupId] || 0) + 1; });
    if (state.group !== 'all' && !groups.some(g => g.id === state.group)) state.group = 'all';
    const enabledIds = new Set(groups.filter(g => g.enabled !== false).map(g => g.id));
    const enabledCount = all.filter(w => enabledIds.has(w.groupId)).length;
    const customGroups = groups.filter(g => !g.builtin);

    // 清理已不存在的选中项
    if (state.selected.size) {
      const customSet = new Set(all.filter(w => w.source === 'custom').map(w => String(w.id)));
      Array.from(state.selected).forEach(id => { if (!customSet.has(String(id))) state.selected.delete(id); });
    }

    const curSet = XY.store.getSettings();
    const curIntervals = curSet.intervals && curSet.intervals.length ? curSet.intervals : [1, 2, 4, 7, 15, 30];
    const masterStage = Math.max(0, curIntervals.length - 1);
    const getFiltered = () => all.filter(w => {
      if (state.group !== 'all' && w.groupId !== state.group) return false;
      if (!state.q) return true;
      const q = state.q.toLowerCase();
      return (w.word + ' ' + w.meaning + ' ' + (w.phonetic || '')).toLowerCase().includes(q);
    });
    const filtered = getFiltered();
    const wordRowStatus = rec => !rec ? '未学' : (rec.shaky ? '不熟' : ((rec.stage || 0) >= masterStage ? '已掌握' : '第 ' + (rec.stage + 1) + ' 阶'));
    const listInner = list => {
      const shown = list.slice(0, state.limit);
      if (!shown.length) return '<div class="empty">没有匹配的单词</div>';
      return shown.map(w => {
        const rec = progress[w.id];
        const status = wordRowStatus(rec);
        const g = groups.find(x => x.id === w.groupId);
        const selecting = state.selectMode;
        const checked = state.selected.has(String(w.id));
        const selectable = w.source === 'custom';
        return '<div class="word-item' + (selecting ? ' selecting' : '') + (selecting && checked ? ' checked' : '') + '"' + (selecting ? ' data-row="' + ui.esc(w.id) + '"' : '') + '>' +
          (selecting ? '<input type="checkbox" class="chk" data-sel="' + ui.esc(w.id) + '"' + (checked ? ' checked' : '') + (selectable ? '' : ' disabled') + '>' : '') +
          '<div class="word-item-main"><div class="en">' + ui.esc(w.word) + (w.type === 'phrase' ? ' <span class="chip">短语</span>' : '') + (w.phonetic ? ' <span class="muted small">/' + ui.esc(w.phonetic) + '/</span>' : '') + '</div>' +
          '<div class="cn">' + ui.esc(w.meaning) + '</div>' +
          (state.group === 'all' && g ? '<div class="cn" style="opacity:.7">' + ui.esc(g.name) + '</div>' : '') + '</div>' +
          '<div class="row" style="gap:6px"><span class="chip">' + status + '</span>' +
          (!selecting && w.source === 'custom' ? '<button class="btn sm ghost" data-del="' + ui.esc(w.id) + '">删</button>' : '') +
          '</div></div>';
      }).join('');
    };
    const listHtml = list => '<div id="word-list" style="margin-top:6px">' + listInner(list) + '</div>' +
      (list.length > state.limit ? '<button class="btn block" id="load-more" style="margin-top:10px">加载更多 (' + (list.length - state.limit) + ')</button>' : '');

    // ===== 词库分组卡片 =====
    let html = '<div class="card"><div class="row between"><h2>词库分组</h2><span class="muted small">启用 ' + enabledCount + ' / ' + all.length + ' 词</span></div><div class="group-list">';
    html += '<div class="group-item' + (state.group === 'all' ? ' active' : '') + '">' +
      '<button class="group-name" data-filter="all"><strong>全部</strong><span class="muted small">' + all.length + ' 词</span></button>' +
      '<span class="row" style="gap:6px"><button class="btn sm" data-cram="all">总复习</button></span></div>';
    groups.forEach(g => {
      const n = counts[g.id] || 0;
      html += '<div class="group-item' + (state.group === g.id ? ' active' : '') + '">' +
        '<button class="group-name" data-filter="' + ui.esc(g.id) + '"><strong>' + ui.esc(g.name) + '</strong>' +
        '<span class="muted small">' + n + ' 词' + (g.builtin ? ' · 内置' : '') + '</span></button>' +
        '<span class="row" style="gap:4px">' +
        '<button class="btn sm" data-cram="' + ui.esc(g.id) + '">总复习</button>' +
        (g.builtin ? '' : '<button class="icon-btn" data-rename="' + ui.esc(g.id) + '" title="改名">✎</button>' +
          '<button class="icon-btn" data-delgroup="' + ui.esc(g.id) + '" title="删除">🗑</button>') +
        '<label class="switch" title="启用后参与学习、复习与默写"><input type="checkbox" data-toggle="' + ui.esc(g.id) + '"' + (g.enabled !== false ? ' checked' : '') + '><i></i></label>' +
        '</span></div>';
    });
    html += '</div><div class="row" style="margin-top:10px;flex-wrap:wrap">' +
      '<button class="btn sm" id="new-group">+ 新建词库</button>' +
      '<button class="btn sm" id="import-file">导入词表</button>' +
      '<input type="file" id="import-input" accept=".txt,.csv,.json,text/plain" style="display:none">' +
      '</div><div class="muted small" style="margin-top:8px">关闭开关的词库不参与学习、复习和默写。</div></div>';

    // ===== 单词列表卡片 =====
    const curGroup = state.group === 'all' ? null : groups.find(g => g.id === state.group);
    html += '<div class="card"><div class="row between"><h2>' + (curGroup ? ui.esc(curGroup.name) : '全部单词') +
      ' <span class="muted small" id="word-count" style="font-weight:400">' + filtered.length + ' 词</span></h2>' +
      '<button class="btn sm' + (state.selectMode ? ' active' : '') + '" id="select-toggle">' + (state.selectMode ? '完成' : '多选') + '</button></div>' +
      '<input id="word-search" placeholder="搜索英文或中文释义" value="' + ui.esc(state.q) + '">' +
      '<div class="row" style="margin-top:10px;flex-wrap:wrap">' +
      '<button class="btn sm primary" id="add-word">+ 添加单词</button>' +
      '<button class="btn sm" id="export-btn">导出</button>' +
      '</div>';
    if (state.selectMode) {
      html += '<div class="sel-bar"><span class="small">已选 <strong id="sel-count">' + state.selected.size + '</strong> 项（内置单词不可移动或删除）</span>' +
        '<div class="row wrap" style="margin-top:8px">' +
        '<button class="btn sm" id="sel-all">全选结果</button>' +
        '<button class="btn sm" id="sel-none">清空</button>' +
        '<button class="btn sm" id="sel-move">移动到词库</button>' +
        '<button class="btn sm danger" id="sel-del">删除所选</button>' +
        '</div></div>';
    }
    html += '<div id="word-list-wrap">' + listHtml(filtered) + '</div>';
    html += '</div>';

    container.innerHTML = html;

    // ===== 绑定 =====
    const search = document.getElementById('word-search');
    function bindList() {
      container.querySelectorAll('#word-list [data-del]').forEach(b => b.onclick = () => ui.confirm('删除这个自定义单词？', () => {
        XY.store.removeWord(b.dataset.del);
        XY.app.render();
      }));
      const more = document.getElementById('load-more');
      // 局部刷新列表：不整页重绘，避免搜索框/输入焦点被打断
      if (more) more.onclick = () => { state.limit += 100; refreshList(); };
      if (state.selectMode) {
        container.querySelectorAll('#word-list [data-row]').forEach(row => {
          row.onclick = e => {
            if (e.target && e.target.matches && e.target.matches('input[type="checkbox"]')) return;
            const cb = row.querySelector('[data-sel]');
            if (cb && cb.disabled) { ui.toast('内置单词不可移动或删除'); return; }
            setSelected(row.dataset.row, !state.selected.has(String(row.dataset.row)));
          };
        });
        container.querySelectorAll('#word-list [data-sel]').forEach(cb => {
          cb.onchange = () => setSelected(cb.dataset.sel, cb.checked);
        });
      }
    }
    function refreshList() {
      const list = getFiltered();
      const wrap = document.getElementById('word-list-wrap');
      if (wrap) wrap.innerHTML = listHtml(list);
      const cnt = document.getElementById('word-count');
      if (cnt) cnt.textContent = list.length + ' 词';
      bindList();
    }
    bindList();
    // 只局部刷新列表，不重建搜索框，避免移动端输入法/光标被整页重绘打断
    search.oninput = () => {
      state.q = search.value;
      state.limit = 60;
      refreshList();
    };
    container.querySelectorAll('[data-filter]').forEach(b => b.onclick = () => { state.group = b.dataset.filter; state.limit = 60; XY.app.render(); });
    container.querySelectorAll('[data-cram]').forEach(b => b.onclick = () => openCramModal(b.dataset.cram));
    container.querySelectorAll('[data-toggle]').forEach(cb => cb.onchange = () => {
      XY.store.setGroupEnabled(cb.dataset.toggle, cb.checked);
      XY.app.render();
    });
    container.querySelectorAll('[data-rename]').forEach(b => b.onclick = () => {
      const g = XY.store.getGroup(b.dataset.rename);
      if (!g) return;
      ui.modal({
        title: '重命名词库',
        body: '<label class="field">词库名称<input id="gr-name" value="' + ui.esc(g.name) + '"></label>',
        actions: [
          { label: '取消' },
          { label: '保存', className: 'primary', onClick: (body) => {
              try { XY.store.renameGroup(g.id, body.querySelector('#gr-name').value); XY.app.render(); }
              catch (e) { ui.toast(e.message); return false; }
          } }
        ]
      });
    });
    container.querySelectorAll('[data-delgroup]').forEach(b => b.onclick = () => {
      const g = XY.store.getGroup(b.dataset.delgroup);
      if (!g) return;
      const n = counts[g.id] || 0;
      ui.confirm('删除词库「' + g.name + '」' + (n ? '及其中 ' + n + ' 个单词' : '') + '？', () => {
        try {
          const removed = XY.store.removeGroup(g.id);
          if (state.group === g.id) state.group = 'all';
          ui.toast('已删除词库' + (removed ? '（' + removed + ' 个单词）' : ''));
          XY.app.render();
        } catch (e) { ui.toast(e.message); }
      });
    });

    document.getElementById('new-group').onclick = () => {
      ui.modal({
        title: '新建词库',
        body: '<label class="field">词库名称<input id="ng-name" placeholder="例如：中考高频词"></label>',
        actions: [
          { label: '取消' },
          { label: '创建', className: 'primary', onClick: (body) => {
              const name = body.querySelector('#ng-name').value.trim();
              if (!name) { ui.toast('请填写词库名称'); return false; }
              const g = XY.store.addGroup(name);
              state.group = g.id;
              ui.toast('已创建词库：' + g.name);
              XY.app.render();
          } }
        ]
      });
    };

    // 导入词表
    const fileInput = document.getElementById('import-input');
    document.getElementById('import-file').onclick = () => fileInput.click();
    fileInput.onchange = async () => {
      const f = fileInput.files && fileInput.files[0];
      fileInput.value = '';
      if (!f) return;
      let text = '', incoming = [];
      try { text = await f.text(); } catch (e) { ui.toast('读取文件失败'); return; }
      try { incoming = XY.store.parseWords(text); } catch (e) { ui.toast('文件解析失败：' + e.message); return; }
      if (!incoming.length) { ui.toast('没有解析到单词（每行：英文 + 分隔符 + 中文）'); return; }
      const base = f.name.replace(/\.[^.]+$/, '') || '导入词库';
      const bodyHtml = '<p class="muted small">「' + ui.esc(f.name) + '」共解析到 <strong>' + incoming.length + '</strong> 个单词。</p>' +
        '<label class="field">导入到<select id="imp-group">' +
        customGroups.map(g => '<option value="' + ui.esc(g.id) + '">' + ui.esc(g.name) + '</option>').join('') +
        '<option value="__new__"' + (customGroups.length ? '' : ' selected') + '>新建词库</option></select></label>' +
        '<label class="field" id="imp-name-wrap"' + (customGroups.length ? ' style="display:none"' : '') + '>新词库名称<input id="imp-name" value="' + ui.esc(base) + '"></label>';
      const m = ui.modal({
        title: '导入词表',
        body: bodyHtml,
        actions: [
          { label: '取消' },
          { label: '导入', className: 'primary', onClick: (body) => {
              const sel = body.querySelector('#imp-group').value;
              const name = body.querySelector('#imp-name').value.trim();
              try {
                let added;
                if (sel === '__new__') {
                  if (!name) { ui.toast('请填写词库名称'); return false; }
                  added = XY.store.importWords(text, false, { name });
                } else {
                  added = XY.store.importWords(text, false, { groupId: sel });
                }
                ui.toast('已导入 ' + added.length + ' 词');
                if (added.length) state.group = added[0].groupId;
                XY.app.render();
              } catch (e) { ui.toast('导入失败：' + e.message); return false; }
          } }
        ]
      });
      const selEl = m.body.querySelector('#imp-group');
      const wrap = m.body.querySelector('#imp-name-wrap');
      selEl.onchange = () => { wrap.style.display = selEl.value === '__new__' ? '' : 'none'; };
    };

    // 添加单词
    document.getElementById('add-word').onclick = () => {
      const curCustom = state.group !== 'all' && customGroups.some(g => g.id === state.group) ? state.group : '';
      const groupField = customGroups.length
        ? '<label class="field">所属词库<select id="f-group">' +
          customGroups.map(g => '<option value="' + ui.esc(g.id) + '"' + (g.id === curCustom ? ' selected' : '') + '>' + ui.esc(g.name) + '</option>').join('') +
          '<option value="__new__">新建词库…</option></select></label>' +
          '<label class="field" id="f-new-wrap" style="display:none">新词库名称<input id="f-new-name" placeholder="例如：中考高频词"></label>'
        : '<div class="muted small" style="margin:-4px 0 10px">新词将加入词库「我的词库」</div>';
      const m = ui.modal({
        title: '添加单词',
        body: '<label class="field">英文<input id="f-en" autocomplete="off" autocapitalize="off"></label>' +
          '<label class="field">音标（可选）<input id="f-ipa" autocomplete="off"></label>' +
          '<label class="field">词性（可选）<input id="f-pos" placeholder="n. / v. / adj."></label>' +
          '<label class="field">中文释义<input id="f-cn"></label>' + groupField,
        actions: [
          { label: '取消' },
          { label: '保存', className: 'primary', onClick: (body) => {
              try {
                let groupId;
                const sel = body.querySelector('#f-group');
                if (sel) {
                  if (sel.value === '__new__') {
                    const nm = body.querySelector('#f-new-name').value.trim();
                    if (!nm) { ui.toast('请填写新词库名称'); return false; }
                    groupId = XY.store.addGroup(nm).id;
                  } else {
                    groupId = sel.value;
                  }
                }
                XY.store.addWord({
                  word: body.querySelector('#f-en').value,
                  phonetic: body.querySelector('#f-ipa').value,
                  pos: body.querySelector('#f-pos').value,
                  meaning: body.querySelector('#f-cn').value,
                  groupId
                });
                ui.toast('已添加'); XY.app.render();
              } catch (e) { ui.toast(e.message); return false; }
          } }
        ]
      });
      const sel = m.body.querySelector('#f-group');
      const wrap = m.body.querySelector('#f-new-wrap');
      if (sel) sel.onchange = () => { wrap.style.display = sel.value === '__new__' ? '' : 'none'; };
    };

    // 导出
    document.getElementById('export-btn').onclick = () => {
      const scope = state.group;
      ui.modal({
        title: '导出词表',
        body: '<p class="muted small">' + (scope === 'all' ? '导出全部词库的单词。' : '导出当前词库的单词。') + '</p>',
        actions: [
          { label: 'TXT', onClick: () => ui.download('xiaoyu-words.txt', XY.store.exportWords('txt', scope)) },
          { label: 'JSON', onClick: () => ui.download('xiaoyu-words.json', XY.store.exportWords('json', scope), 'application/json') },
          { label: '取消' }
        ]
      });
    };

    // 多选模式
    document.getElementById('select-toggle').onclick = () => {
      state.selectMode = !state.selectMode;
      if (!state.selectMode) state.selected.clear();
      XY.app.render();
    };

    function setSelected(id, on) {
      id = String(id);
      if (on) state.selected.add(id); else state.selected.delete(id);
      const row = container.querySelector('[data-row="' + (window.CSS && CSS.escape ? CSS.escape(id) : id) + '"]');
      if (row) {
        row.classList.toggle('checked', on);
        const cb = row.querySelector('[data-sel]');
        if (cb) cb.checked = on;
      }
      const cnt = document.getElementById('sel-count');
      if (cnt) cnt.textContent = String(state.selected.size);
    }
    if (state.selectMode) {
      const selAll = document.getElementById('sel-all');
      if (selAll) selAll.onclick = () => {
        getFiltered().forEach(w => { if (w.source === 'custom') state.selected.add(String(w.id)); });
        XY.app.render();
      };
      const selNone = document.getElementById('sel-none');
      if (selNone) selNone.onclick = () => { state.selected.clear(); XY.app.render(); };
      const selDel = document.getElementById('sel-del');
      if (selDel) selDel.onclick = () => {
        if (!state.selected.size) { ui.toast('还没有选中单词'); return; }
        const n = state.selected.size;
        ui.confirm('删除选中的 ' + n + ' 个自定义单词？对应背诵进度也会一并清除。', () => {
          const removed = XY.store.removeWords(Array.from(state.selected));
          state.selected.clear();
          ui.toast('已删除 ' + removed + ' 个单词');
          XY.app.render();
        });
      };
      const selMove = document.getElementById('sel-move');
      if (selMove) selMove.onclick = () => {
        if (!state.selected.size) { ui.toast('还没有选中单词'); return; }
        const bodyHtml = '<p class="muted small">把选中的 ' + state.selected.size + ' 个自定义单词移动到：</p>' +
          '<label class="field">目标词库<select id="mv-group">' +
          customGroups.map(g => '<option value="' + ui.esc(g.id) + '">' + ui.esc(g.name) + '</option>').join('') +
          '<option value="__new__"' + (customGroups.length ? '' : ' selected') + '>新建词库</option></select></label>' +
          '<label class="field" id="mv-name-wrap"' + (customGroups.length ? ' style="display:none"' : '') + '>新词库名称<input id="mv-name" placeholder="例如：中考高频词"></label>';
        const m = ui.modal({
          title: '移动到词库',
          body: bodyHtml,
          actions: [
            { label: '取消' },
            { label: '移动', className: 'primary', onClick: (body) => {
                const sel = body.querySelector('#mv-group').value;
                let gid = sel;
                try {
                  if (sel === '__new__') {
                    const nm = body.querySelector('#mv-name').value.trim();
                    if (!nm) { ui.toast('请填写新词库名称'); return false; }
                    gid = XY.store.addGroup(nm).id;
                  }
                  const moved = XY.store.moveWords(Array.from(state.selected), gid);
                  state.selected.clear();
                  ui.toast(moved ? '已移动 ' + moved + ' 个单词' : '所选单词已在该词库中');
                  XY.app.render();
                } catch (e) { ui.toast(e.message); return false; }
            } }
          ]
        });
        const selEl = m.body.querySelector('#mv-group');
        const wrap = m.body.querySelector('#mv-name-wrap');
        selEl.onchange = () => { wrap.style.display = selEl.value === '__new__' ? '' : 'none'; };
      };
    }

  }

  XY.views = XY.views || {};
  XY.views.words = { title: '词库', render };
})();
