(function () {
  const XY = window.XY = window.XY || {};
  const PREFIX = 'xyv.';
  const DEFAULTS = {
    dailyNew: 20,
    dailyReviewLimit: 100,
    dictationLimit: 20,
    intervals: [1, 2, 4, 7, 15, 30],
    algorithm: 'ebbinghaus',
    defaultMode: 'card',
    shuffle: false,
    autoSpeak: false,     // 翻开卡片 / 显示英文时自动发音
    autoSpeakNew: true,   // 每遇到一个新单词（卡片出现、英文可见时）自动朗读
    showPhonetic: true,
    theme: 'light',
    // 自定义背景（图片本体存在独立键 bgImage 中，不放进 settings，避免每次保存设置都重写大字符串）
    bgOpacity: 100,   // 背景图不透明度 0-100
    cardOpacity: 100, // 卡片/顶栏/底栏不透明度 0-100
    bgBlur: 0,        // 背景模糊像素 0-30
    // 手写模式
    handLandscape: true, // 进入手写模式时自动横屏
    handOCR: true,       // 手写后启用本地识别（Tesseract）
    // 短时记忆巩固 + 不熟单词集
    shortSteps: [5, 30], // 新词/答错词的短时复习间隔（分钟）
    surpriseRate: 15,    // 抽检比例：每次队列中混入 % 的已学旧词
    shakyGraduate: 5,    // 不熟集移出所需「连续答对」次数
    shakyBoost: 3,       // 每次额外加练的不熟词数量
    // 背单词提醒（本地通知）
    reminderEnabled: true,
    reminderTime: '20:00'
  };
  const BUILTIN_GROUP = { id: 'builtin', name: '初中课标 1600 词', builtin: true, enabled: true, created: 0 };
  const BUILTIN_GROUP_ID = 'builtin';

  function uid(prefix) {
    return prefix + Date.now().toString(36) + Math.floor(Math.random() * 1e6).toString(36);
  }

  const store = {
    prefix: PREFIX,
    get(key, def) {
      try {
        const raw = localStorage.getItem(PREFIX + key);
        return raw == null ? def : JSON.parse(raw);
      } catch (e) { return def; }
    },
    set(key, val) {
      try {
        localStorage.setItem(PREFIX + key, JSON.stringify(val));
      } catch (e) {
        console.warn('[store] 写入失败', key, e);
        if (typeof XY.ui !== 'undefined' && XY.ui.toast) {
          XY.ui.toast(key === 'bgImage'
            ? '背景图过大，本地存储不足，请换一张较小的图片'
            : '本地存储空间不足，请移除背景图或精简词库', 3200);
        }
      }
      return val;
    },
    // 清空本应用命名空间下的所有键（用于从备份恢复，避免残留旧数据）
    clearAll() { this.keys().forEach(k => localStorage.removeItem(PREFIX + k)); },
    remove(key) { localStorage.removeItem(PREFIX + key); },
    keys() {
      const out = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.startsWith(PREFIX)) out.push(k.slice(PREFIX.length));
      }
      return out;
    },
    raw: localStorage,

    // ===== 设置 =====
    getSettings() { return Object.assign({}, DEFAULTS, this.get('settings', {})); },
    setSettings(patch) {
      const next = Object.assign(this.getSettings(), patch);
      this.set('settings', next);
      XY.plugins && XY.plugins.callHook('onSettingsChanged', next);
      return next;
    },
    defaultSettings: DEFAULTS,

    // ===== 词库分组 =====
    // groups: [{id, name, builtin?, enabled, created}] ；enabled=false 的词库不参与学习/复习/默写
    ensureGroups() {
      let groups = this.get('groups', null);
      let changed = false;
      if (!Array.isArray(groups)) { groups = []; changed = true; }
      if (!groups.some(g => g.id === BUILTIN_GROUP_ID)) {
        groups.unshift(Object.assign({}, BUILTIN_GROUP));
        changed = true;
      }
      groups.forEach(g => {
        if (typeof g.enabled !== 'boolean') { g.enabled = true; changed = true; }
        if (!g.name) { g.name = g.builtin ? BUILTIN_GROUP.name : '未命名词库'; changed = true; }
      });
      // 旧版自定义单词没有分组 → 归入「我的词库」
      const custom = this.get('customWords', []);
      let hasUngrouped = false;
      custom.forEach(w => { if (!w.groupId) hasUngrouped = true; });
      if (hasUngrouped) {
        let mine = groups.find(g => g.id === 'mine');
        if (!mine) { mine = { id: 'mine', name: '我的词库', enabled: true, created: Date.now() }; groups.push(mine); }
        custom.forEach(w => { if (!w.groupId) w.groupId = 'mine'; });
        this.set('groups', groups);
        this.set('customWords', custom);
        return groups;
      }
      if (changed) this.set('groups', groups);
      return groups;
    },
    getGroups() { return this.ensureGroups().map(g => Object.assign({}, g)); },
    saveGroups(list) { this.set('groups', list); return list; },
    getGroup(id) { return this.getGroups().find(g => g.id === id) || null; },
    enabledGroupIds() {
      return new Set(this.getGroups().filter(g => g.enabled !== false).map(g => g.id));
    },
    addGroup(name) {
      const groups = this.getGroups();
      const g = {
        id: uid('g'),
        name: String(name || '').trim() || '新词库',
        enabled: true,
        created: Date.now()
      };
      groups.push(g);
      this.saveGroups(groups);
      return g;
    },
    renameGroup(id, name) {
      name = String(name || '').trim();
      if (!name) throw new Error('名称不能为空');
      const groups = this.getGroups();
      const g = groups.find(x => x.id === id);
      if (!g) throw new Error('词库不存在');
      if (g.builtin) throw new Error('内置词库不能改名');
      g.name = name;
      this.saveGroups(groups);
      return g;
    },
    setGroupEnabled(id, on) {
      const groups = this.getGroups();
      const g = groups.find(x => x.id === id);
      if (!g) return null;
      g.enabled = !!on;
      this.saveGroups(groups);
      XY.plugins && XY.plugins.callHook('onGroupsChanged', { id, enabled: g.enabled });
      return g;
    },
    defaultCustomGroup() {
      const groups = this.getGroups();
      let g = groups.find(x => !x.builtin);
      if (!g) {
        g = { id: uid('g'), name: '我的词库', enabled: true, created: Date.now() };
        groups.push(g);
        this.saveGroups(groups);
      }
      return g;
    },
    removeGroup(id) {
      const groups = this.getGroups();
      const g = groups.find(x => x.id === id);
      if (!g) return 0;
      if (g.builtin) throw new Error('内置词库不能删除');
      const removedIds = this.customWords().filter(w => w.groupId === id).map(w => w.id);
      this.saveGroups(groups.filter(x => x.id !== id));
      this.set('customWords', this.customWords().filter(w => w.groupId !== id));
      if (removedIds.length) {
        const map = this.getProgress();
        removedIds.forEach(wid => { delete map[wid]; });
        this.setProgress(map);
      }
      XY.plugins && XY.plugins.callHook('onWordsChanged', { action: 'removeGroup', id, removed: removedIds.length });
      return removedIds.length;
    },

    // ===== 单词 =====
    builtinWords: [],
    async loadBuiltin() {
      const res = await fetch('data/words-1600.json');
      const data = await res.json();
      this.builtinWords = data.map(w => ({
        id: 'b' + w.id,
        word: w.word,
        phonetic: w.phonetic || '',
        pos: w.pos || '',
        meaning: w.meaning || '',
        groupId: BUILTIN_GROUP_ID,
        type: 'word',
        source: 'builtin'
      }));
      return this.builtinWords;
    },
    customWords() { return this.get('customWords', []); },
    getWords() {
      this.ensureGroups();
      return this.builtinWords.concat(this.customWords());
    },
    // 仅「已启用」词库中的单词：学习、复习、默写、统计都以此为准
    getActiveWords() {
      const ids = this.enabledGroupIds();
      return this.getWords().filter(w => ids.has(w.groupId));
    },
    getWord(id) { return this.getWords().find(w => String(w.id) === String(id)) || null; },
    _idSeq: 0,
    makeWord(obj, groupId) {
      const word = String(obj.word || '').trim();
      // 自增序号兜底：批量导入同一毫秒内也绝不产生重复 id（进度按 id 映射，重复会导致进度错乱）
      XY.store._idSeq = ((XY.store._idSeq || 0) + 1) % 1e6;
      return {
        id: obj.id || ('c' + Date.now().toString(36) + XY.store._idSeq.toString(36) + Math.floor(Math.random() * 1e6).toString(36)),
        word,
        phonetic: String(obj.phonetic || '').trim(),
        pos: String(obj.pos || '').trim(),
        meaning: String(obj.meaning || '').trim(),
        groupId,
        type: (obj.type === 'phrase' || /\s/.test(word)) ? 'phrase' : 'word',
        source: 'custom'
      };
    },
    addWord(obj) {
      this.ensureGroups();
      let groupId = obj.groupId;
      if (!groupId || !this.getGroup(groupId)) groupId = this.defaultCustomGroup().id;
      const w = this.makeWord(obj, groupId);
      if (!w.word || !w.meaning) throw new Error('英文和中文释义不能为空');
      const list = this.customWords();
      const key = s => String(s || '').trim().toLowerCase();
      if (list.some(x => x.groupId === groupId && key(x.word) === key(w.word))) {
        throw new Error('该词库中已存在这个单词');
      }
      list.push(w);
      this.set('customWords', list);
      XY.plugins && XY.plugins.callHook('onWordsChanged', { action: 'add', word: w });
      return w;
    },
    updateWord(id, patch) {
      const list = this.customWords();
      const w = list.find(x => String(x.id) === String(id));
      if (!w) throw new Error('只能修改自定义词库中的单词');
      if (patch.groupId && !this.getGroup(patch.groupId)) throw new Error('目标词库不存在');
      Object.assign(w, patch);
      if (patch.word !== undefined && patch.type === undefined) w.type = /\s/.test(String(w.word || '').trim()) ? 'phrase' : 'word';
      this.set('customWords', list);
      XY.plugins && XY.plugins.callHook('onWordsChanged', { action: 'update', word: w });
      return w;
    },
    removeWord(id) {
      const list = this.customWords().filter(x => String(x.id) !== String(id));
      this.set('customWords', list);
      const map = this.getProgress();
      if (map[id]) { delete map[id]; this.setProgress(map); }
      XY.plugins && XY.plugins.callHook('onWordsChanged', { action: 'remove', id });
    },
    // 批量删除自定义单词（内置词不受影响），同时清掉对应进度
    removeWords(ids) {
      const del = new Set((ids || []).map(String));
      const list = this.customWords();
      const removed = list.filter(w => del.has(String(w.id))).map(w => w.id);
      if (!removed.length) return 0;
      const rset = new Set(removed.map(String));
      this.set('customWords', list.filter(w => !rset.has(String(w.id))));
      const map = this.getProgress();
      let changed = false;
      removed.forEach(id => { if (map[id]) { delete map[id]; changed = true; } });
      if (changed) this.setProgress(map);
      XY.plugins && XY.plugins.callHook('onWordsChanged', { action: 'batchRemove', ids: removed });
      return removed.length;
    },
    // 批量移动自定义单词到另一个自定义词库
    moveWords(ids, groupId) {
      const target = this.getGroup(groupId);
      if (!target || target.builtin) throw new Error('请选择自定义词库');
      const set = new Set((ids || []).map(String));
      const list = this.customWords();
      let n = 0;
      list.forEach(w => {
        if (set.has(String(w.id)) && w.groupId !== groupId) { w.groupId = groupId; n++; }
      });
      if (n) {
        this.set('customWords', list);
        XY.plugins && XY.plugins.callHook('onWordsChanged', { action: 'move', ids: Array.from(set), groupId });
      }
      return n;
    },
    // Import: plain text (word TAB meaning / word,meaning / word | meaning), JSON array, CSV
    parseWords(text) {
      text = String(text || '').replace(/^\uFEFF/, '').trim();
      if (!text) return [];
      if (text[0] === '[' || text[0] === '{') {
        let data = JSON.parse(text);
        if (data && !Array.isArray(data) && Array.isArray(data.words)) data = data.words;
        if (!Array.isArray(data)) throw new Error('JSON 需为单词数组');
        return data.map(o => ({
          word: o.word || o.en || '',
          phonetic: o.phonetic || o.ipa || '',
          pos: o.pos || '',
          meaning: o.meaning || o.cn || o.translation || '',
          type: o.type || ''
        })).filter(o => o.word && o.meaning);
      }
      const out = [];
      text.split(/\r?\n/).forEach(line => {
        line = line.trim();
        if (!line) return;
        // 只跳过真正的表头行（第二列是「释义 / 中文」等表头词），
        // 否则词表里的 "word" 与 "English" 两个真实词条会被误删
        if (/^(word|单词|英文|en|english)[,\t|]/i.test(line)) {
          const head = line.split(/[,\t|]/).map(s => s.trim().toLowerCase());
          if (head.length >= 2 && /^(meaning|translation|cn|中文|释义|意思|翻译|解释|词性)$/.test(head[1])) return;
        }
        // 导出格式（TAB 三列）：英文 <TAB> 音标 <TAB> 释义 → 重新导入时还原音标，避免音标并进释义
        if (line.includes('\t')) {
          const tp = line.split('\t').map(s => s.trim());
          if (tp.length >= 3 && tp[0] && tp[2]) {
            const word = tp[0];
            const meaning = tp.slice(2).join(' ').trim();
            const pm = /^([a-zA-Z./& ]+?\.)/.exec(meaning);
            let pos = pm ? pm[1].trim() : '';
            let phonetic = '';
            if (/^\/.+\/$|^\[.+\]$/.test(tp[1])) {
              phonetic = tp[1].replace(/^\[|\]$|^\/|\/$/g, '').trim();
            } else if (/^[a-zA-Z./& ]+?\.$/.test(tp[1])) {
              pos = tp[1]; // 词性列（n. / adv. 等）
            } else if (!/[\u4e00-\u9fff]/.test(tp[1])) {
              phonetic = tp[1].replace(/^\[|\]$|^\/|\/$/g, '').trim(); // 裸音标（导出格式往返）
            }
            out.push({ word, phonetic, pos, meaning, type: /\s/.test(word) ? 'phrase' : 'word' });
            return;
          }
        }
        // 常见自建词表格式：英文 + 音标（/.../ 或 [...]）+ 词性/释义
        const ipaLine = /^([A-Za-z][A-Za-z'’\-\. ]*?)\s+([\[/][^\]\/]{1,80}[\]/])\s+(.+)$/.exec(line);
        if (ipaLine) {
          const word = ipaLine[1].trim();
          const phonetic = ipaLine[2].replace(/^\[|\]$|^\/|\/$/g, '').trim();
          const meaning = ipaLine[3].trim();
          const pm = /^([a-zA-Z./& ]+?\.)/.exec(meaning);
          out.push({ word, phonetic, pos: pm ? pm[1].trim() : '', meaning, type: /\s/.test(word) ? 'phrase' : 'word' });
          return;
        }
        let parts = line.split(/\t|\||,|，|\s{2,}/).map(s => s.trim()).filter(Boolean);
        if (parts.length < 2) {
          // 支持短语：英文部分（可含空格）+ 空白 + 中文释义，如 "look after 照顾"
          const m = /^([A-Za-z][A-Za-z'’\-\. ]*?)\s+([\u4e00-\u9fa5（(【\[].*)$/.exec(line);
          if (m) parts = [m[1].trim(), m[2].trim()];
          else parts = line.split(/\s+/);
        }
        if (parts.length < 2) return;
        const word = parts[0];
        const meaning = parts.slice(1).join(' ');
        const pm = /^([a-zA-Z./& ]+?\.)/.exec(meaning);
        out.push({ word, meaning, phonetic: '', pos: pm ? pm[1].trim() : '', type: /\s/.test(word) ? 'phrase' : 'word' });
      });
      return out;
    },
    // groupOpt: { groupId } 导入到已有词库；{ name } 新建一个词库；都不传则进默认自定义词库
    // replace=true 时清空目标词库旧词及其进度；同词库内重复词自动跳过，避免重复导入翻倍
    importWords(text, replace, groupOpt) {
      groupOpt = groupOpt || {};
      let payload = { text, replace: !!replace, incoming: this.parseWords(text) };
      if (XY.plugins && XY.plugins.callHook('beforeImport', payload) === false) return [];
      if (!payload.incoming.length) throw new Error('没有解析到有效单词');
      let group = groupOpt.groupId ? this.getGroup(groupOpt.groupId) : null;
      if (!group) group = groupOpt.name ? this.addGroup(groupOpt.name) : this.defaultCustomGroup();
      const all = this.customWords();
      if (payload.replace) {
        const removed = all.filter(w => w.groupId === group.id).map(w => w.id);
        const remain = all.filter(w => w.groupId !== group.id);
        this.set('customWords', remain);
        if (removed.length) {
          const map = this.getProgress();
          let changed = false;
          removed.forEach(id => { if (map[id]) { delete map[id]; changed = true; } });
          if (changed) this.setProgress(map);
        }
        XY.plugins && XY.plugins.callHook('onWordsChanged', { action: 'replace', groupId: group.id, removed: removed.length });
      }
      const list = this.customWords();
      const keyOf = s => String(s || '').trim().toLowerCase();
      const existing = new Set(list.filter(w => w.groupId === group.id).map(w => keyOf(w.word)));
      const added = [], skipped = [];
      payload.incoming.forEach(o => {
        const w = this.makeWord(Object.assign({}, o, { groupId: group.id }), group.id);
        if (!w.word || !w.meaning) return;
        const k = keyOf(w.word);
        if (existing.has(k)) { skipped.push(w.word); return; }
        existing.add(k);
        list.push(w);
        added.push(w);
      });
      if (added.length) {
        this.set('customWords', list);
        XY.plugins && XY.plugins.callHook('onWordsChanged', { action: 'import', added: added.length, skipped: skipped.length, groupId: group.id });
      }
      XY.plugins && XY.plugins.callHook('afterImport', { added, skipped, group, replaced: !!payload.replace });
      return added;
    },
    exportWords(format, groupId) {
      let list = this.getWords();
      if (groupId && groupId !== 'all') list = list.filter(w => w.groupId === groupId);
      if (format === 'json') return JSON.stringify(list, null, 2);
      return list.map(w => {
        const p = String(w.pos || '').trim();
        const m = (p && !String(w.meaning || '').startsWith(p)) ? (p + ' ' + w.meaning) : String(w.meaning || '');
        return [w.word, w.phonetic || '', m].join('\t');
      }).join('\n');
    },

    // ===== 进度 =====
    getProgress() { return this.get('progress', {}); },
    setProgress(map) { return this.set('progress', map); },
    getRecord(id) { return this.getProgress()[id] || null; },
    setRecord(id, rec) {
      const map = this.getProgress();
      map[id] = rec;
      this.setProgress(map);
    },
    clearProgress() { this.remove('progress'); }
  };
  XY.store = store;
})();
