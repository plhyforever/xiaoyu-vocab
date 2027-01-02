(function () {
  const XY = window.XY = window.XY || {};
  const ui = XY.ui;

  // 某天的复习次数：来自每条记录的 history（每次评分都会留下 {d, r}）；没有 history 的旧记录退回 last
  function dayActivity(entries) {
    const map = {};
    entries.forEach(r => {
      if (Array.isArray(r.history) && r.history.length) {
        r.history.forEach(h => { if (h && h.d) map[h.d] = (map[h.d] || 0) + 1; });
      } else if (r.last) {
        map[r.last] = (map[r.last] || 0) + 1;
      }
    });
    return map;
  }

  function render(container) {
    const s = XY.store.getSettings();
    const words = XY.store.getActiveWords();
    const recs = XY.store.getProgress();
    const active = new Set(words.map(w => w.id));
    const entries = Object.keys(recs).filter(id => active.has(id)).map(id => recs[id]);
    const learned = entries.length;
    const intervals = s.intervals && s.intervals.length ? s.intervals : [1, 2, 4, 7, 15, 30];
    const masterStage = Math.max(0, intervals.length - 1);
    const mastered = entries.filter(r => (r.stage || 0) >= masterStage && !r.shaky).length;
    const due = XY.srs.dueWords().length;

    // 最近 7 天（按历史记录统计每天的复习次数）
    const activity = dayActivity(entries);
    const days = [];
    for (let i = 6; i >= 0; i--) {
      const d = new Date(Date.now() - i * 86400000);
      const key = ui.todayStr(d);
      days.push({ label: key.slice(5).replace('-', '/'), count: activity[key] || 0 });
    }
    const max = Math.max(1, ...days.map(d => d.count));
    // 连续打卡：今天还没背不算中断；按完整历史往前数，不受近 7 天柱状图窗口限制
    let streak = 0;
    let startOffset = activity[ui.todayStr()] > 0 ? 0 : 1;
    for (let i = startOffset; ; i++) {
      const key = ui.todayStr(new Date(Date.now() - i * 86400000));
      if (activity[key] > 0) streak++;
      else break;
    }
    const totalStages = Math.max(1, intervals.length);

    let html = '<div class="stat-grid">' +
      '<div class="stat-box"><div class="num">' + learned + '</div><div class="lab">已学 / ' + words.length + '</div></div>' +
      '<div class="stat-box"><div class="num">' + mastered + '</div><div class="lab">已掌握</div></div>' +
      '<div class="stat-box"><div class="num">' + due + '</div><div class="lab">待复习</div></div>' +
      '</div>';
    html += '<div class="card"><div class="row between"><h2>近 7 天复习</h2><span class="chip">连续 ' + streak + ' 天</span></div>' +
      '<div class="bars">' + days.map(d =>
        '<div class="bar-col"><div class="bar" style="height:' + Math.max(2, Math.round(d.count / max * 90)) + 'px"></div><span>' + d.label + '</span><span class="small">' + d.count + '</span></div>'
      ).join('') + '</div></div>';
    html += '<div class="card"><h2>记忆阶段分布</h2>';
    for (let stage = 0; stage < totalStages; stage++) {
      const n = entries.filter(r => (r.stage || 0) === stage).length;
      const daysLabel = intervals[Math.min(stage, intervals.length - 1)];
      const pct = learned ? Math.round(n / learned * 100) : 0;
      html += '<div style="margin-bottom:9px"><div class="row between small"><span>第 ' + (stage + 1) + ' 阶 · ' + daysLabel + ' 天' + (stage === masterStage ? ' · 已掌握' : '') + '</span><span>' + n + '</span></div><div class="progress"><i style="width:' + pct + '%"></i></div></div>';
    }
    html += '</div>';
    const shaky = XY.srs.shakyWords();
    const grad = s.shakyGraduate;
    html += '<div class="card"><h2>不熟单词集 <span class="chip">' + shaky.length + '</span></h2>' +
      '<div class="muted small" style="margin-bottom:8px">答错或抽检失败的词会进入这里，连续答对 ' + grad + ' 次后移出。</div>' +
      (shaky.length
        ? shaky.slice(0, 60).map(w => {
            const r = recs[w.id] || {};
            return '<div class="word-item"><div><div class="en">' + ui.esc(w.word) + '</div><div class="cn">' + ui.esc(w.meaning) + '</div></div>' +
              '<span class="chip">连对 ' + (r.streak || 0) + '/' + grad + '</span></div>';
          }).join('') + (shaky.length > 60 ? '<div class="muted small" style="margin-top:8px">仅显示前 60 个，共 ' + shaky.length + ' 个</div>' : '')
        : '<div class="muted">暂无</div>') +
      '</div>';
    container.innerHTML = html;
    XY.plugins.callHook('afterRenderStats', { container });
  }

  XY.views = XY.views || {};
  XY.views.stats = { title: '统计', render };
})();
