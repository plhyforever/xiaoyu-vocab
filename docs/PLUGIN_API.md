# 小鱼背单词 · 插件 API 文档（v1.4.4）

> 作者：周奥央

插件系统与核心**同权限**：插件代码通过 `new Function('XiaoYu', code)(api)` 执行，可访问完整 `window` / `document` / `localStorage` 与 `api` 提供的全部能力。唯一约束来自页面 CSP：不能从外部网络加载脚本、样式或请求数据（保证全离线），但可自由使用本地资源、`data:`、`blob:`。

## 1. 插件如何被加载

| 来源 | 位置 | 说明 |
|---|---|---|
| 内置插件 | `www/plugins/manifest.json` 列出的 `.js` | 随应用打包，首次启动自动加载 |
| 用户插件 | 应用内「设置 → 插件」页导入 / 编写，存 `localStorage` 的 `xyv.userPlugins` | `.js`、`.json`（数组/对象）、`.zip`（取其中全部 `.js`，文件名即 id） |
| 调试 | 应用内「设置 → 插件」编辑器 | 保存即热重载，无需重装 APK |

用户插件与内置插件同 id 时会覆盖内置版本；删除用户插件或「恢复内置」即可还原。

## 2. 插件声明

```js
XiaoYu.registerPlugin({
  id: 'my-plugin',          // 必填，唯一 id（字母/数字/连字符）
  name: '我的插件',
  version: '1.0',
  description: '一句话说明',
  install(api) {
    // 在此注册页面 / 钩子 / 样式 / 替换算法，或做任何事
  }
});
```

- `install(api)` 在加载时同步执行一次。
- 通过 `api.injectCSS`、`api.registerPage`、`api.addMenuItem`、`api.hook`、`api.srs.setScheduler`、`api.handwriting.setRecognizer`、`api.onUnload(fn)` 注册的一切都会**自动绑定到当前插件**：插件停用、重载或删除时自动清理还原。你仍可随时手动 `api.onUnload(fn)` 追加自定义清理逻辑。

> 也可以不用 `registerPlugin`，直接写脚本调用 `XiaoYu.xxx`；此时插件条目以文件名为 id，出错只影响自身。

## 3. `api` 对象全量清单

### api.app

| 成员 | 说明 |
|---|---|
| `version` | 应用版本号 |
| `reload()` | 重载整个应用 |
| `navigate(tabId)` | 跳转标签页，`tabId` 为 `study` / `words` / `stats` / `plugins` / `settings` 或插件注册的页面 id |
| `rerender()` | 重新渲染当前页面 |
| `backup()` | 返回 `localStorage` 引用（只读用途请用 `storage`） |
| `hooks()` | 返回当前已注册的钩子名数组 |

### api.storage

| 成员 | 说明 |
|---|---|
| `get(key, default)` | 读取 `xyv.<key>`（自动 JSON 反序列化） |
| `set(key, value)` | 写入 `xyv.<key>`（自动 JSON 序列化） |
| `remove(key)` | 删除 |
| `keys()` | 列出 `xyv.` 前缀下全部键名（不含前缀） |
| `raw` | 原始 `localStorage`（可访问非 `xyv.` 键） |

### api.settings

| 成员 | 说明 |
|---|---|
| `all()` | 当前全部设置（合并默认值） |
| `get(key)` | 单项设置 |
| `set(patch)` | 合并写入设置并触发 `onSettingsChanged` 钩子；若改了 `theme` / `bg*`，请紧接着调用 `api.app.rerender()` 或 `api.background.apply()` |

默认设置项：`dailyNew`(20)、`dailyReviewLimit`(100)、`intervals`([1,2,4,7,15,30])、`shortSteps`([5,30] 分钟)、`surpriseRate`(15 %)、`shakyGraduate`(5 次)、`shakyBoost`(3 个)、`defaultMode`('card')、`shuffle`(false)、`autoSpeak`(false)、`autoSpeakNew`(true)、`showPhonetic`(true)、`theme`('light'|'dark'|'paper')、`bgOpacity`(100)、`cardOpacity`(100)、`bgBlur`(0)、`handLandscape`(true)、`handOCR`(true)、`reminderEnabled`(true)、`reminderTime`('20:00')。

### api.words

| 成员 | 说明 |
|---|---|
| `all()` | 全部单词（内置 1600 + 自定义导入） |
| `active()` | 仅「已启用」词库中的单词（学习 / 复习 / 默写使用） |
| `groups()` | 词库分组列表 `[{id, name, builtin?, enabled}]` |
| `addGroup(name)` / `renameGroup(id, name)` / `removeGroup(id)` | 新建 / 重命名 / 删除自定义词库（删除会一并清理其单词与进度） |
| `setGroupEnabled(id, on)` | 启用 / 停用词库 |
| `get(id)` | 按 id 取单词 |
| `add({word, phonetic, pos, meaning, groupId, type})` | 新增自定义单词（不传 `groupId` 归入默认自定义词库；英文含空格或 `type:'phrase'` 记为短语），触发 `onWordsChanged` |
| `removeMany(ids)` / `moveMany(ids, groupId)` | 批量删除 / 移动自定义单词 |
| `update(id, patch)` | 修改自定义单词（内置词不可改） |
| `remove(id)` | 删除自定义单词 |
| `import(text, replace, {groupId 或 name})` | 按文本解析并导入到指定词库或新建词库；`replace=true` 清空目标词库旧词及进度；同词库内重复词自动跳过；触发 `beforeImport` / `afterImport`（`afterImport` 带 `added` / `skipped` / `replaced`） |
| `export(format, groupId?)` | `'json'` 或 `'txt'`（TAB 分隔），可限定某个词库 |

### api.srs

| 成员 | 说明 |
|---|---|
| `compute(rec, rating, settings)` | 按当前调度器（含覆盖）计算下一条记录 |
| `defaultScheduler` | 内置艾宾浩斯算法 `(rec, rating, settings) => nextRecord` |
| `setScheduler(fn)` | 替换全局调度器 `fn(rec, rating, settings, defaultScheduler)`，返回对象则采用；传 `null` 恢复。**插件卸载自动恢复** |
| `record(id)` / `setRecord(id, rec)` | 读/写单个单词记忆记录 |
| `allRecords()` / `setAllRecords(map)` | 读写全部记忆记录 `{ [wordId]: record }` |
| `rate(id, rating)` | 直接按三档（`'known'|'fuzzy'|'forgot'`）评分一次 |
| `queue(opts)` | 构建队列：`opts.scope` 可为 `learn` / `review` / `dictation` / `shaky` / `all` |

单词对象结构：`{ id, word, phonetic, pos, meaning, groupId, type:'word'|'phrase', source:'builtin'|'custom' }`。

记忆记录结构：`{ stage, due:'YYYY-MM-DD', dueAt:时间戳|null, learning:bool, sp, shaky:bool, streak, first, reps, lapses, last, history:[{d, r}] }`（`first` 为首次学习日期，用于每日新词额度）。

- `learning/sp`：短时巩固流程（`sp` 为已完成步骤数）；`dueAt` 存在时以分钟级时间戳为准。
- `shaky/streak`：是否在不熟单词集及当前连续答对次数。
- 另提供 `api.srs.shakyWords()`（不熟词列表）与 `api.srs.isSurprise(id)`（是否本轮抽检词）。

### api.ui

`toast(msg, ms?)`、`modal({title, body, actions})`（返回 `{close, body}`）、`confirm(msg, onOk)`、`esc(str)`、`speak(text)`（系统离线 TTS）、`download(filename, content, mime)`、`todayStr(date?)`。

### api.handwriting

| 成员 | 说明 |
|---|---|
| `recognize(canvas, hints?)` | 识别：优先自定义识别器，否则本地 Tesseract；返回 `{engine, text, raw, confidence?}` |
| `compare(targetWord, recognizedText)` | 与目标词比对（编辑距离），返回 `{ok, distance, target, got}` |
| `setRecognizer(fn)` | 替换识别器：`fn(canvas, hints) => string \| {text, raw?} \| Promise<...>`；**插件卸载自动恢复** |
| `resetRecognizer()` / `getRecognizer()` / `hasCustomRecognizer()` | 管理自定义识别器 |
| `defaultRecognize(canvas, hints?)` | 绕过自定义识别器，直接调用内置 Tesseract（便于插件包装/预处理后兜底） |
| `preload()` | 预加载引擎（返回 Promise） |
| `simd()` | 当前 WebView 是否支持 WASM SIMD |

画布说明：画布为透明底、深色笔迹；`hints` 为 `{word, meaning}`。可以新建离屏 `canvas` 处理后传给 `recognize` / `defaultRecognize`。

### api.reminders

| 成员 | 说明 |
|---|---|
| `apply()` | 按当前设置重排每日本地通知（返回 `{scheduled, hour?, minute?, reason?}`） |
| `test()` | 1.5 秒后发一条测试通知 |
| `status()` | 返回 `{native, enabled, time, permission, pending}` |

### api.background

| 成员 | 说明 |
|---|---|
| `apply()` | 按当前设置与 `xyv.bgImage` 立即应用背景层（透明度、模糊、卡片透明） |
| `setImage(dataUrl)` | 写入背景图（传空字符串等于移除），随后调用 `apply()` |
| `clear()` | 移除背景图（随后调用 `apply()`） |

### 界面与生命周期

| 成员 | 说明 |
|---|---|
| `injectCSS(css)` | 注入 `<style data-plugin="id">`，卸载自动移除 |
| `registerPage({ id, title, icon, render(container), onShow?, onHide? })` | 注册独立标签页（出现在底部导航），`render(container)` 内自由绘制 DOM |
| `addMenuItem({ label, onClick })` | 在顶栏右侧添加按钮（`onClick` 内可调 `api.app.rerender()`） |
| `hook(name, fn)` | 注册钩子，卸载自动移除；`fn` 返回 `false` 可中断部分流程 |
| `onUnload(fn)` | 注册卸载/重载时的清理函数 |

## 4. 钩子（Hooks）

| 名称 | 触发时机 | 载荷 | 返回值 |
|---|---|---|---|
| `onAppReady` | 首次启动渲染完成 | `{ app }` | — |
| `onSettingsChanged` | `settings.set()` 之后 | 新设置对象 | — |
| `beforeRate` | 评分写入前 | `{ id, rating, word }`（可修改 `rating`） | 返回 `false` 取消本次评分 |
| `afterRate` | 评分写入后 | `{ id, rating, record, word, prev }` | — |
| `onShakyAdded` | 单词进入不熟单词集 | `{ id, word, record }` | — |
| `onShakyGraduated` | 单词连续答对达标、移出不熟单词集 | `{ id, word, record }` | — |
| `beforeRenderCard` | 背诵卡片渲染前 | `{ word, mode, extraTop, extraBottom }`（可追加 HTML 字符串到 `extraTop/extraBottom`） | — |
| `afterRenderCard` | 背诵卡片已插入 DOM | `{ word, mode, container }` | — |
| `onReviewComplete` | 本轮队列完成 | `{ reviewed }` | — |
| `beforeImport` | 文本导入解析后、写入前 | `{ text, replace, incoming }`（可过滤/修改 `incoming`） | 返回 `false` 取消导入 |
| `afterImport` | 导入完成 | `{ added }` | — |
| `onWordsChanged` | 自定义词增/改/删 | `{ action:'add'|'update'|'remove', word?, id? }` | — |
| `afterRenderStats` | 统计页渲染后 | `{ container }` | — |

## 5. 示例

### 5.1 包装手写识别器（预处理后再交给内置引擎）

```js
XiaoYu.registerPlugin({
  id: 'ocr-preprocess',
  name: '手写识别预处理',
  install(api) {
    api.handwriting.setRecognizer(async (canvas, hints) => {
      const c2 = document.createElement('canvas');
      c2.width = Math.round(canvas.width * 1.4);
      c2.height = Math.round(canvas.height * 1.4);
      c2.getContext('2d').drawImage(canvas, 0, 0, c2.width, c2.height);
      return api.handwriting.defaultRecognize(c2, hints); // 放大后再交给 Tesseract
    });
  }
});
```

### 5.2 换成自己的离线模型（例如 ONNX，返回识别文本即可）

```js
XiaoYu.registerPlugin({
  id: 'onnx-hand',
  name: 'ONNX 手写识别',
  async install(api) {
    // 模型文件可放在插件代码里以 data URL / base64 内嵌，或用 api.storage 保存
    api.handwriting.setRecognizer(async (canvas, hints) => {
      // const text = await myModel.infer(canvas);   // 自行加载本地模型
      return { text, raw: text };
    });
  }
});
```

### 5.3 替换记忆算法

```js
XiaoYu.registerPlugin({
  id: 'my-scheduler',
  name: '自定义调度',
  install(api) {
    api.srs.setScheduler((rec, rating, settings, def) => {
      if (rating === 'forgot') {
        return { stage: 0, due: api.ui.todayStr(), reps: ((rec && rec.reps) || 0) + 1,
                 lapses: ((rec && rec.lapses) || 0) + 1, last: api.ui.todayStr(), history: [] };
      }
      const next = def(rec, rating, settings);   // 其余情况沿用默认艾宾浩斯
      next.stage = Math.min(next.stage + 1, 9);  // 并做自定义增强
      return next;
    });
  }
});
```

### 5.4 新增页面 + 改主题 + 读写数据

```js
XiaoYu.registerPlugin({
  id: 'daily-quote',
  name: '每日一句',
  install(api) {
    api.injectCSS('.quote { font-size: 20px; text-align: center; padding: 30px 12px; }');
    api.registerPage({
      id: 'quote', title: '每日一句', icon: '💬',
      render(el) {
        const list = ['Practice makes perfect.', 'Where there is a will, there is a way.'];
        const i = new Date().getDate() % list.length;
        el.innerHTML = '<div class="card quote">' + api.ui.esc(list[i]) + '</div>';
      }
    });
    api.hook('afterRate', (p) => console.log('复习了', p.word.word, p.rating));
  }
});
```

## 6. 注意事项

1. **不要依赖外部网络**：CSP 禁止外链脚本/样式/请求，请把一切资源内嵌或放本地路径。
2. **清理**：除自动清理的 API 外，自己创建的定时器、事件监听、DOM 节点请在 `api.onUnload(fn)` 中清理。
3. **数据体积**：`localStorage` 配额有限（一般 5MB 左右），背景图已压缩控制，插件不要往存储里塞大文件；大模型建议放 `www/` 随包或分包录入。
4. **调试**：应用内「设置 → 插件」可实时保存重载；桌面浏览器打开 `www/` 后可用开发者工具 Console 直接调用 `XY.*`。
5. **内置对象**：除 `api` 外，插件也可直接访问全局 `XY`（`XY.store` / `XY.srs` / `XY.handwriting` / `XY.app` / `XY.views` / `XY.plugins`），但建议优先用 `api.*` 以获得自动清理。
