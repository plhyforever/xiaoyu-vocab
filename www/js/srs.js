(function () {
  const XY = window.XY = window.XY || {};
  const ui = XY.ui;

  function toSteps(settings) {
    const raw = Array.isArray(settings.shortSteps) ? settings.shortSteps : [5, 30];
    return raw.map(n => Number(n)).filter(n => n > 0).slice(0, 6);
  }
  function shuffleArray(a) {
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const t = a[i]; a[i] = a[j]; a[j] = t;
    }
    return a;
  }

  /* 记忆记录字段说明：
   *   stage      艾宾浩斯阶段（天数间隔下标）
   *   due        日期型到期日 YYYY-MM-DD（天级间隔）
   *   dueAt      时间戳型到期（短时巩固步骤，分钟级；存在时以它为准）
   *   learning   是否处于短时巩固流程（新词首次学习 / 答错后的重学）
   *   sp         已完成几个短时巩固步骤
   *   shaky      是否在「不熟单词集」
   *   streak     连续答对次数（不熟集毕业判定；答错/模糊归零）
   *   first      首次学习日期（用于统计今日新词）
   *   reps/lapses/last/history 统计与历史
   */
  function calcDue(rec, rating, settings) {
    const intervals = (settings.intervals && settings.intervals.length ? settings.intervals : [1, 2, 4, 7, 15, 30])
      .map(n => Math.max(1, Number(n) || 1));
    const steps = toSteps(settings);
    const graduate = Math.max(1, Number(settings.shakyGraduate) || 5);
    const now = Date.now();
    const prev = rec || {};
    const today = ui.todayStr();
    const stage = prev.stage || 0;
    let stageOut = stage;
    let sp = prev.sp || 0;
    let learning = prev.learning === true;
    let streak = prev.streak || 0;
    let shaky = prev.shaky === true;
    let dueAt = null;
    let days = 0;

    if (rating === 'forgot') {
      // 忘了：回到起点，进入不熟集，并立刻安排短时重学
      stageOut = 0; sp = 0; streak = 0; shaky = true; learning = steps.length > 0;
      if (steps.length) dueAt = now + steps[0] * 60000;
    } else if (rating === 'fuzzy') {
      // 模糊：阶段回退、进入不熟集、重新走短时巩固
      stageOut = Math.max(0, stage - 1); sp = 0; streak = 0; shaky = true; learning = steps.length > 0;
      if (steps.length) dueAt = now + steps[0] * 60000;
      else days = Math.max(1, Math.ceil(intervals[stageOut] / 2));
    } else { // known
      streak += 1;
      const inLearning = !rec || learning;
      if (inLearning && steps.length) {
        sp += 1;
        if (sp < steps.length) {
          // 还在短时巩固：minutes 后再次检查（本轮内也会隔几张卡再出现）
          learning = true;
          dueAt = now + steps[sp] * 60000;
        } else {
          // 短时巩固完成，转入天级间隔
          learning = false; sp = 0;
          stageOut = Math.min(stage, intervals.length - 1);
          days = intervals[stageOut];
        }
      } else {
        learning = false; sp = 0;
        stageOut = Math.min(stage + 1, intervals.length - 1);
        days = intervals[stageOut];
      }
      // 连续答对达到门槛 → 从不熟集毕业
      if (shaky && streak >= graduate) { shaky = false; streak = 0; }
      // 仍在不熟集的词：最多隔 1 天就再抽查
      if (shaky && days > 1) days = 1;
    }

    const due = dueAt
      ? ui.todayStr(new Date(dueAt))
      : ui.todayStr(new Date(now + days * 86400000));
    return {
      stage: stageOut,
      due,
      dueAt,
      sp,
      learning,
      shaky,
      streak,
      first: prev.first || today,
      reps: (prev.reps || 0) + 1,
      lapses: (prev.lapses || 0) + (rating === 'forgot' ? 1 : 0),
      last: today,
      history: ((prev.history) || []).slice(-29).concat([{ d: today, r: rating }])
    };
  }

  // 把元素插入到队列中段随机位置（避免总在开头/结尾可被预料）
  function insertRandom(list, word, minPos, bias) {
    const lo = Math.min(minPos, list.length);
    const hi = Math.max(lo, Math.min(list.length, Math.round(list.length * (bias || 0.6))));
    const pos = lo + Math.floor(Math.random() * (hi - lo + 1));
    list.splice(pos, 0, word);
  }

  const srs = {
    overrideFn: null,
    _surprise: new Set(),
    setScheduler(fn) {
      this.overrideFn = typeof fn === 'function' ? fn : null;
    },
    defaultScheduler: calcDue,
    compute(rec, rating, settings) {
      if (this.overrideFn) {
        const out = this.overrideFn(rec, rating, settings, calcDue);
        if (out && typeof out === 'object') return out;
      }
      return calcDue(rec, rating, settings);
    },
    today() { return ui.todayStr(); },
    isDue(rec) {
      if (!rec) return true;
      if (rec.dueAt) return rec.dueAt <= Date.now();
      return !rec.due || rec.due <= this.today();
    },
    isSurprise(id) { return this._surprise.has(String(id)); },
    activeIds() { return new Set(XY.store.getActiveWords().map(w => w.id)); },
    dueWords() {
      const progress = XY.store.getProgress();
      return XY.store.getActiveWords().filter(w => {
        const rec = progress[w.id];
        return rec && this.isDue(rec);
      });
    },
    newWords(limit) {
      const progress = XY.store.getProgress();
      const list = XY.store.getActiveWords().filter(w => !progress[w.id]);
      return limit ? list.slice(0, limit) : list;
    },
    // 不熟单词集（按连续答对次数升序、最近复习时间升序）
    shakyWords() {
      const progress = XY.store.getProgress();
      return XY.store.getActiveWords()
        .filter(w => progress[w.id] && progress[w.id].shaky)
        .sort((a, b) => ((progress[a.id].streak || 0) - (progress[b.id].streak || 0)) ||
          String(progress[a.id].last || '').localeCompare(String(progress[b.id].last || '')));
    },
    todayReviewed() {
      const t = this.today();
      const ids = this.activeIds();
      const recs = XY.store.getProgress();
      return Object.keys(recs).filter(id => ids.has(id) && recs[id].last === t).length;
    },
    // 今天第一次学习的新词数（用于每日新词额度）
    todayNewLearned() {
      const t = this.today();
      const ids = this.activeIds();
      const recs = XY.store.getProgress();
      return Object.keys(recs).filter(id => {
        if (!ids.has(id)) return false;
        const r = recs[id];
        return r.first === t || (!r.first && r.reps === 1 && r.last === t);
      }).length;
    },
    /*
     * 构建本轮队列。opts.scope:
     *   'learn'     只学新词（按每日新词额度；opts.count 可指定本次数量）
     *   'review'    只复习到期词（含短时巩固到期词），并混入不熟词加练与旧词抽检
     *   'dictation' 默写：今日学过的词优先，其次最近学过的词
     *   'shaky'     只背不熟单词集
     *   'all'       兼容旧行为：到期词 + 新词（学习/复习合并）
     */
    buildQueue(opts) {
      opts = opts || {};
      const s = XY.store.getSettings();
      const progress = XY.store.getProgress();
      const all = XY.store.getActiveWords();
      const surprise = new Set();
      this._surprise = surprise;

      if (opts.shakyOnly || opts.scope === 'shaky') {
        const list = this.shakyWords().slice(0, Math.max(10, Number(s.dailyReviewLimit) || 100));
        if (s.shuffle) shuffleArray(list);
        return list;
      }

      if (opts.scope === 'learn') {
        const remaining = opts.count != null
          ? Math.max(0, Number(opts.count) || 0)
          : Math.max(0, (Number(s.dailyNew) || 20) - this.todayNewLearned());
        const list = this.newWords(remaining);
        if (s.shuffle) shuffleArray(list);
        return list;
      }

      if (opts.scope === 'dictation') {
        const limit = Math.max(1, Math.min(100, Number(s.dictationLimit) || 20));
        const today = this.today();
        const learned = all.filter(w => progress[w.id]);
        const todayWords = learned.filter(w => progress[w.id].last === today);
        const rest = learned.filter(w => progress[w.id].last !== today)
          .sort((a, b) => String(progress[b.id].last || '').localeCompare(String(progress[a.id].last || '')));
        const list = todayWords.concat(rest).slice(0, limit);
        if (s.shuffle) shuffleArray(list);
        return list;
      }

      const limit = Math.max(1, Number(s.dailyReviewLimit) || 100);
      // 到期词按紧急程度排序：短时巩固到期（dueAt）与更早到期的优先
      const dueSorted = this.dueWords().slice().sort((a, b) => {
        const ra = progress[a.id] || {}, rb = progress[b.id] || {};
        const ka = ra.dueAt || (ra.due ? Date.parse(ra.due + 'T00:00:00') : 0);
        const kb = rb.dueAt || (rb.due ? Date.parse(rb.due + 'T00:00:00') : 0);
        return ka - kb;
      });
      let list = opts.scope === 'review'
        ? dueSorted.slice(0, limit)
        : dueSorted.concat(this.newWords(s.dailyNew)).slice(0, limit);

      // 1) 不熟词加练：未到期的也不熟词，取最久没看的若干个混入队列中段
      const boost = Math.max(0, Math.min(20, Number(s.shakyBoost) || 0));
      if (boost && list.length) {
        const inQueue = new Set(list.map(w => w.id));
        const pool = all.filter(w => progress[w.id] && progress[w.id].shaky && !inQueue.has(w.id))
          .sort((a, b) => String(progress[a.id].last || '').localeCompare(String(progress[b.id].last || '')));
        pool.slice(0, boost).forEach(w => insertRandom(list, w, 1, 0.7));
      }

      // 2) 出其不意的抽检：从“以前学过、今天还没出现”的旧词里随机抽，混进队列中段
      const ratePct = Math.max(0, Math.min(60, Number(s.surpriseRate) || 0));
      if (ratePct > 0 && list.length >= 3) {
        const today = this.today();
        const inQueue = new Set(list.map(w => w.id));
        const pool = all.filter(w => {
          const r = progress[w.id];
          return r && !r.shaky && !inQueue.has(w.id) && r.last && r.last < today;
        });
        if (pool.length) {
          shuffleArray(pool);
          let n = Math.round(list.length * ratePct / 100);
          if (n < 1) n = 1;
          n = Math.min(n, 5, pool.length);
          for (let i = 0; i < n; i++) {
            surprise.add(pool[i].id);
            insertRandom(list, pool[i], 1, 0.75);
          }
        }
      }

      if (s.shuffle) shuffleArray(list);
      return list;
    },
    rate(id, rating) {
      const payload = { id, rating, word: XY.store.getWord(id) };
      if (XY.plugins && XY.plugins.callHook('beforeRate', payload) === false) return null;
      const settings = XY.store.getSettings();
      const rec = XY.store.getRecord(id);
      const next = this.compute(rec, payload.rating, settings);
      XY.store.setRecord(id, next);
      const wasShaky = !!(rec && rec.shaky);
      if (XY.plugins) {
        XY.plugins.callHook('afterRate', { id, rating: payload.rating, record: next, word: payload.word, prev: rec || null });
        if (next.shaky && !wasShaky) XY.plugins.callHook('onShakyAdded', { id, word: payload.word, record: next });
        if (!next.shaky && wasShaky) XY.plugins.callHook('onShakyGraduated', { id, word: payload.word, record: next });
      }
      return next;
    },
    resetToday() {
      const map = XY.store.getProgress();
      const t = this.today();
      Object.keys(map).forEach(id => { if (map[id].last === t) { map[id].due = t; map[id].dueAt = null; } });
      XY.store.setProgress(map);
    }
  };
  XY.srs = srs;
})();
