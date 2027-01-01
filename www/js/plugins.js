(function () {
  const XY = window.XY = window.XY || {};
  const ui = XY.ui;
  const USER_KEY = 'userPlugins';
  let jszipPromise = null;

  function ensureJSZip() {
    if (typeof window.JSZip !== 'undefined') return Promise.resolve(window.JSZip);
    if (jszipPromise) return jszipPromise;
    jszipPromise = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = 'vendor/jszip.min.js';
      s.onload = () => window.JSZip ? resolve(window.JSZip) : reject(new Error('ZIP 组件加载失败'));
      s.onerror = () => reject(new Error('无法加载本地 ZIP 组件'));
      document.head.appendChild(s);
    });
    jszipPromise.catch(() => { jszipPromise = null; });
    return jszipPromise;
  }

  const registry = new Map(); // id -> {id,name,version,description,source,code,enabled,api,cleanup}
  const builtinCode = new Map();
  const hooks = {};           // hookName -> [{owner, fn}]
  let extraTabs = [];         // plugin-provided tabs
  let extraMenu = [];         // plugin-provided topbar buttons
  let pendingOwner = null;    // owner currently installing

  function track(cleanup, owner) {
    // owner 缺省取「安装中的插件」；显式传入 owner 时，插件在任意时机注册的清理函数也会挂到该插件上
    const target = owner || pendingOwner;
    if (target && typeof cleanup === 'function') {
      const p = registry.get(target);
      if (p) p.cleanup.push(cleanup);
    }
  }
  function addHook(name, fn, owner) {
    const o = owner || pendingOwner;
    (hooks[name] = hooks[name] || []).push({ owner: o, fn });
    track(() => {
      hooks[name] = (hooks[name] || []).filter(h => h.owner !== o);
    }, o);
  }
  function callHook(name, payload) {
    const list = (hooks[name] || []).slice();
    for (const h of list) {
      try {
        const res = h.fn(payload, makeApi(h.owner));
        if (res === false) return false;
      } catch (e) {
        console.error('[plugin hook ' + name + ']', h.owner, e);
        ui.toast('插件钩子出错：' + h.owner + ' / ' + name);
      }
    }
    return payload;
  }

  function makeApi(id) {
    return {
      pluginId: id,
      // 插件脚本以 XiaoYu.registerPlugin({...}) 形式注册，等价于 api.registerPlugin
      registerPlugin: (def) => plugins.registerPlugin(def),
      app: {
        version: '1.4.1',
        reload: () => location.reload(),
        navigate: (tab) => XY.app && XY.app.navigate(tab),
        rerender: () => XY.app && XY.app.render(),
        backup: () => XY.store.raw,
        hooks: () => Object.keys(hooks)
      },
      storage: {
        get: (k, d) => XY.store.get(k, d),
        set: (k, v) => XY.store.set(k, v),
        remove: (k) => XY.store.remove(k),
        keys: () => XY.store.keys(),
        raw: localStorage
      },
      settings: {
        all: () => XY.store.getSettings(),
        get: (k) => XY.store.getSettings()[k],
        set: (patch) => XY.store.setSettings(patch)
      },
      words: {
        all: () => XY.store.getWords(),
        active: () => XY.store.getActiveWords(),
        get: (id) => XY.store.getWord(id),
        add: (o) => XY.store.addWord(o),
        update: (id, patch) => XY.store.updateWord(id, patch),
        remove: (id) => XY.store.removeWord(id),
        removeMany: (ids) => XY.store.removeWords(ids),
        moveMany: (ids, groupId) => XY.store.moveWords(ids, groupId),
        import: (text, replace, groupOpt) => XY.store.importWords(text, replace, groupOpt),
        export: (fmt, groupId) => XY.store.exportWords(fmt, groupId),
        groups: () => XY.store.getGroups(),
        addGroup: (name) => XY.store.addGroup(name),
        renameGroup: (id, name) => XY.store.renameGroup(id, name),
        removeGroup: (id) => XY.store.removeGroup(id),
        setGroupEnabled: (id, on) => XY.store.setGroupEnabled(id, on)
      },
      srs: {
        compute: (rec, rating, settings) => XY.srs.compute(rec, rating, settings),
        defaultScheduler: XY.srs.defaultScheduler,
        setScheduler: (fn) => {
          XY.srs.setScheduler(fn);
          track(() => XY.srs.setScheduler(null), id);
        },
        record: (id) => XY.store.getRecord(id),
        setRecord: (id, rec) => XY.store.setRecord(id, rec),
        allRecords: () => XY.store.getProgress(),
        setAllRecords: (m) => XY.store.setProgress(m),
        rate: (id, rating) => XY.srs.rate(id, rating),
        queue: () => XY.srs.buildQueue()
      },
      ui: {
        toast: ui.toast,
        modal: ui.modal,
        confirm: ui.confirm,
        esc: ui.esc,
        speak: ui.speak,
        download: ui.download,
        todayStr: ui.todayStr
      },
      // 手写识别：插件可 replace 整个识别器（例如换成更高精度的 ONNX 模型），卸载时自动恢复
      handwriting: {
        recognize: (canvas, hints) => XY.handwriting.recognize(canvas, hints),
        compare: (target, got) => XY.handwriting.compare(target, got),
        setRecognizer: (fn) => {
          const prev = XY.handwriting.setRecognizer(fn);
          track(() => XY.handwriting.setRecognizer(prev), id);
          return prev;
        },
        resetRecognizer: () => XY.handwriting.resetRecognizer(),
        getRecognizer: () => XY.handwriting.getRecognizer(),
        hasCustomRecognizer: () => XY.handwriting.hasCustomRecognizer(),
        defaultRecognize: (canvas, hints) => XY.handwriting.defaultRecognize(canvas, hints),
        preload: () => XY.handwriting.preload(),
        simd: () => XY.handwriting.simdSupported()
      },
      // 本地通知提醒：插件可读取/重排每日提醒
      reminders: {
        apply: () => XY.reminders && XY.reminders.apply(),
        test: () => XY.reminders && XY.reminders.test(),
        status: () => XY.reminders && XY.reminders.getStatus()
      },
      // 自定义背景：插件可直接换背景图并触发实时应用
      background: {
        apply: () => XY.app && XY.app.applyBackground(),
        setImage: (dataUrl) => XY.store.set('bgImage', dataUrl || ''),
        clear: () => XY.store.remove('bgImage')
      },
      injectCSS(css) {
        const style = document.createElement('style');
        style.setAttribute('data-plugin', id);
        style.textContent = css;
        document.head.appendChild(style);
        track(() => style.remove(), id);
        return style;
      },
      hook: (name, fn) => addHook(name, fn, id),
      registerPage(page) {
        const item = Object.assign({ owner: id }, page);
        extraTabs.push(item);
        track(() => { extraTabs = extraTabs.filter(t => t.owner !== id); }, id);
        XY.app && XY.app.renderTabs();
        return item;
      },
      addMenuItem(item) {
        const m = Object.assign({ owner: id }, item);
        extraMenu.push(m);
        track(() => { extraMenu = extraMenu.filter(x => x.owner !== id); }, id);
        XY.app && XY.app.renderTopbar();
        return m;
      },
      onUnload: (fn) => track(fn, id)
    };
  }

  const plugins = {
    registry,
    get extraTabs() { return extraTabs; },
    get extraMenu() { return extraMenu; },
    callHook,
    makeApi,

    // Called by plugin code
    registerPlugin(def) {
      if (!def || !def.id) throw new Error('插件必须有 id');
      const prev = pendingOwner;
      // 由 execute/编辑器载入时，以正在载入的条目（文件）id 为准，
      // 避免插件代码里的 id 与文件名不一致时产生两个重复条目（幽灵插件）
      const id = prev || def.id;
      pendingOwner = id;
      try {
        const api = makeApi(id);
        if (typeof def.install === 'function') def.install(api);
        const meta = { id, name: def.name || def.id || id, version: def.version || '1.0', description: def.description || '', api };
        const entry = registry.get(id);
        if (entry) Object.assign(entry, meta);
        else registry.set(id, Object.assign({ source: 'runtime', code: '', enabled: true, cleanup: [] }, meta));
      } finally { pendingOwner = prev; }
      return id;
    },

    execute(id, code, source, enabled) {
      this.unload(id);
      const entry = {
        id, name: id, version: '', description: '', source: source || 'user',
        code: code || '', enabled: enabled !== false, api: null, cleanup: [], error: null
      };
      registry.set(id, entry);
      if (!entry.enabled) return entry;
      const prev = pendingOwner;
      pendingOwner = id;
      try {
        const api = makeApi(id);
        entry.api = api;
        new Function('XiaoYu', code)(api); // 高权限：插件与核心同级，可访问 window/document/raw storage
        // 若插件没有调用 registerPlugin，则补全条目
        if (!registry.has(id)) registry.set(id, entry);
      } catch (e) {
        entry.error = String(e && e.message || e);
        console.error('[plugin ' + id + ']', e);
        ui.toast('插件加载失败：' + id + ' (' + entry.error + ')');
      } finally { pendingOwner = prev; }
      return entry;
    },

    unload(id) {
      const p = registry.get(id);
      if (p) {
        (p.cleanup || []).slice().reverse().forEach(fn => {
          try { fn(); } catch (e) { console.warn('[plugin unload]', id, e); }
        });
        p.cleanup = [];
      }
      extraTabs = extraTabs.filter(t => t.owner !== id);
      extraMenu = extraMenu.filter(m => m.owner !== id);
      XY.app && XY.app.renderTabs();
      XY.app && XY.app.renderTopbar();
    },

    reload(id) {
      const p = registry.get(id);
      if (!p) return;
      this.execute(id, p.code, p.source, p.enabled);
    },

    // 被用户停用的内置插件列表 [{id,name,version,description}]（持久化，重启后仍保持停用）
    disabledBuiltins() {
      const v = XY.store.get('disabledPlugins', []);
      return Array.isArray(v) ? v : [];
    },

    async loadBuiltins() {
      try {
        const res = await fetch('plugins/manifest.json');
        const files = await res.json();
        for (const f of files) {
          try {
            const r = await fetch('plugins/' + f);
            const code = await r.text();
            const id = f.replace(/\.js$/i, '');
            builtinCode.set(id, code);
            const dis = this.disabledBuiltins().find(x => x && x.id === id);
            if (dis) {
              registry.set(id, {
                id, name: dis.name || id, version: dis.version || '', description: dis.description || '',
                source: 'builtin', code, enabled: false, api: null, cleanup: []
              });
            } else {
              this.execute(id, code, 'builtin', true);
            }
          } catch (e) { console.warn('[builtin plugin]', f, e); }
        }
      } catch (e) { console.warn('no builtin manifest', e); }
    },

    userPlugins() { return XY.store.get(USER_KEY, []); },
    saveUserPlugins(list) { return XY.store.set(USER_KEY, list); },
    loadUserPlugins() {
      this.userPlugins().forEach(p => {
        this.unload(p.id);
        if (p.enabled !== false) {
          this.execute(p.id, p.code, 'user', true);
        } else {
          const entry = registry.get(p.id) || { id: p.id, cleanup: [] };
          entry.enabled = false; entry.name = p.name; entry.version = p.version; entry.description = p.description;
          entry.source = 'user'; entry.code = p.code;
          registry.set(p.id, entry);
        }
      });
    },
    saveUserPlugin(obj) {
      const list = this.userPlugins();
      const idx = list.findIndex(x => x.id === obj.id);
      const rec = {
        id: String(obj.id || '').trim(),
        name: String(obj.name || obj.id || '').trim(),
        version: String(obj.version || '1.0').trim(),
        description: String(obj.description || '').trim(),
        code: String(obj.code || ''),
        enabled: obj.enabled !== false
      };
      if (!rec.id) throw new Error('插件 id 不能为空');
      if (idx >= 0) list[idx] = rec; else list.push(rec);
      this.saveUserPlugins(list);
      this.execute(rec.id, rec.code, 'user', rec.enabled);
      return rec;
    },
    removeUserPlugin(id) {
      this.unload(id);
      registry.delete(id);
      this.saveUserPlugins(this.userPlugins().filter(p => p.id !== id));
    },
    restoreBuiltin(id) {
      this.removeUserPlugin(id);
      XY.store.set('disabledPlugins', this.disabledBuiltins().filter(x => x && x.id !== id));
      const code = builtinCode.get(id);
      if (code != null) this.execute(id, code, 'builtin', true);
    },
    setEnabled(id, enabled) {
      const p = registry.get(id);
      if (!p) return;
      const wasBuiltin = p.source === 'builtin';
      if (enabled) this.execute(id, p.code, p.source, true);
      else this.unload(id);
      const cur = registry.get(id);
      if (cur) cur.enabled = enabled;
      const list = this.userPlugins();
      const u = list.find(x => x.id === id);
      if (u) { u.enabled = enabled; this.saveUserPlugins(list); }
      if (wasBuiltin) {
        let dl = this.disabledBuiltins().filter(x => x && x.id !== id);
        if (!enabled) dl.push({ id, name: p.name || id, version: p.version || '', description: p.description || '' });
        XY.store.set('disabledPlugins', dl);
      }
    },
    // Import .js / .json / .zip (zip 内所有 .js 文件)
    async importFile(file) {
      const name = file.name || '';
      if (/\.zip$/i.test(name)) {
        const JSZip = await ensureJSZip();
        const zip = await JSZip.loadAsync(await file.arrayBuffer());
        const files = Object.keys(zip.files).filter(f => /\.js$/i.test(f) && !zip.files[f].dir);
        let count = 0;
        for (const f of files) {
          const code = await zip.files[f].async('string');
          const id = f.split('/').pop().replace(/\.js$/i, '');
          this.saveUserPlugin({ id, name: id, code });
          count++;
        }
        return count;
      }
      const text = await file.text();
      if (/\.json$/i.test(name)) {
        const data = JSON.parse(text);
        const arr = Array.isArray(data) ? data : [data];
        arr.forEach(p => this.saveUserPlugin(p));
        return arr.length;
      }
      const id = name.replace(/\.js$/i, '');
      this.saveUserPlugin({ id, name: id, code: text });
      return 1;
    },
    async init() {
      await this.loadBuiltins();
      this.loadUserPlugins();
    }
  };
  XY.plugins = plugins;
})();
