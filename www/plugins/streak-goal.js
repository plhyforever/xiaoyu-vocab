// 示例插件 2：连续打卡 + 每日目标页（演示 registerPage 与钩子）
XiaoYu.registerPlugin({
  id: 'streak-goal',
  name: '每日打卡目标',
  version: '1.0',
  description: '新增「打卡」页面，统计连续天数与每日目标完成度',
  install(api) {
    api.registerPage({
      id: 'checkin',
      title: '打卡',
      icon: '🔥',
      render(container) {
        const recs = api.srs.allRecords();
        const today = api.ui.todayStr();
        const dayMap = {};
        Object.values(recs).forEach(r => {
          if (Array.isArray(r.history) && r.history.length) r.history.forEach(h => { if (h && h.d) dayMap[h.d] = (dayMap[h.d] || 0) + 1; });
          else if (r.last) dayMap[r.last] = (dayMap[r.last] || 0) + 1;
        });
        const days = [];
        for (let i = 29; i >= 0; i--) {
          const k = api.ui.todayStr(new Date(Date.now() - i * 86400000));
          days.push({ k, n: dayMap[k] || 0 });
        }
        let streak = 0;
        for (let i = days.length - 1; i >= 0; i--) {
          if (days[i].n > 0) streak++;
          else if (i === days.length - 1) continue;
          else break;
        }
        const goal = api.settings.get('dailyNew') + Math.round(api.settings.get('dailyReviewLimit') * 0.5);
        const done = Object.values(recs).filter(r => r.last === today).length;
        const pct = Math.min(100, Math.round(done / goal * 100));
        container.innerHTML =
          '<div class="card"><h2>每日打卡</h2>' +
          '<div class="row between"><span class="muted">今日已背 ' + done + ' / 目标 ' + goal + '</span><span class="chip">连续 ' + streak + ' 天</span></div>' +
          '<div class="progress" style="margin-top:10px"><i style="width:' + pct + '%"></i></div></div>' +
          '<div class="card"><h3>近 30 天</h3><div class="row" style="flex-wrap:wrap;gap:5px">' +
          days.map(d => '<span class="chip" style="background:' + (d.n ? 'var(--accent)' : 'var(--border)') + ';color:' + (d.n ? '#fff' : 'var(--muted)') + '" title="' + d.k + ' ' + d.n + '词">' + d.k.slice(8) + '</span>').join('') +
          '</div></div>';
      }
    });
    api.hook('afterRate', (p) => {
      if (p.rating === 'known') api.ui.toast('👍 记住了 ' + p.word.word);
    });
  }
});
