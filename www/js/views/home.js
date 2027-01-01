(function () {
  const XY = window.XY = window.XY || {};
  const ui = XY.ui;
  const WEEK = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

  function render(container) {
    XY.app.setBack(null);
    const s = XY.store.getSettings();
    const active = XY.store.getActiveWords();
    const recs = XY.store.getProgress();
    const activeIds = new Set(active.map(w => w.id));
    const now = new Date();
    const dateText = (now.getMonth() + 1) + '月' + now.getDate() + '日 ' + WEEK[now.getDay()];

    const learned = active.filter(w => recs[w.id]).length;
    const todayNew = XY.srs.todayNewLearned();
    const dailyNew = Math.max(1, Number(s.dailyNew) || 20);
    const newRemain = Math.max(0, dailyNew - todayNew);
    const dueCount = XY.srs.dueWords().length;
    const shakyCount = XY.srs.shakyWords().length;
    const reviewedToday = XY.srs.todayReviewed();
    const newPct = Math.min(100, Math.round(todayNew / dailyNew * 100));

    let html = '<div class="card home-hero">' +
      '<div class="home-hero-main">' +
      '<div class="home-date">' + dateText + '</div>' +
      '<div class="muted small" style="margin-top:4px">已学 ' + learned + ' / ' + active.length + ' 词' +
      (reviewedToday ? ' · 今日已背 ' + reviewedToday + ' 个' : '') + '</div>' +
      '</div>' +
      '<img class="home-logo" src="img/logo.png" alt="">' +
      '</div>';

    html += '<div class="card home-actions">' +
      '<button class="home-btn primary" id="go-learn">' +
        '<span class="hb-ico">📖</span>' +
        '<span class="hb-text"><strong>开始学习</strong><span class="hb-sub">' +
          (newRemain
            ? '今日新词 ' + todayNew + ' / ' + dailyNew + '，还剩 ' + newRemain + ' 个'
            : (todayNew > dailyNew
              ? '今日目标 ' + dailyNew + ' 个已完成（今日共学 ' + todayNew + ' 个）'
              : '今日新词 ' + todayNew + ' / ' + dailyNew + '，已完成')) +
        '</span></span><span class="hb-arrow">›</span>' +
      '</button>' +
      '<div class="progress" style="margin:0 4px 12px"><i style="width:' + newPct + '%"></i></div>' +
      '<button class="home-btn" id="go-review">' +
        '<span class="hb-ico">🔁</span>' +
        '<span class="hb-text"><strong>开始复习</strong><span class="hb-sub">' +
          (dueCount ? '到期 ' + dueCount + ' 个' + (shakyCount ? ' · 不熟词 ' + shakyCount + ' 个会加练' : '') : '暂无到期单词') +
        '</span></span><span class="hb-arrow">›</span>' +
      '</button>' +
      '<button class="home-btn" id="go-dictation">' +
        '<span class="hb-ico">✍️</span>' +
        '<span class="hb-text"><strong>开始默写</strong><span class="hb-sub">看中文手写英文，最多 ' + (s.dictationLimit || 20) + ' 个</span></span>' +
        '<span class="hb-arrow">›</span>' +
      '</button>' +
      (shakyCount
        ? '<button class="home-btn subtle" id="go-shaky">' +
          '<span class="hb-ico">⚠️</span>' +
          '<span class="hb-text"><strong>不熟词加练</strong><span class="hb-sub">不熟单词集 ' + shakyCount + ' 个 · 连对 ' + s.shakyGraduate + ' 次移出</span></span>' +
          '<span class="hb-arrow">›</span></button>'
        : '') +
      '</div>';

    html += '<div class="card home-tip muted small">先学习新词，再复习到期词，最后默写巩固拼写。</div>';

    container.innerHTML = html;

    document.getElementById('go-learn').onclick = () => XY.app.openStudy('learn');
    document.getElementById('go-review').onclick = () => XY.app.openStudy('review');
    document.getElementById('go-dictation').onclick = () => XY.app.openStudy('dictation');
    const sk = document.getElementById('go-shaky');
    if (sk) sk.onclick = () => XY.app.openStudy('shaky');
  }

  XY.views = XY.views || {};
  XY.views.home = { title: '小鱼背单词', render };
})();
