/* 本地离线手写识别（Tesseract.js + 本地 eng 快速模型，全部随应用打包，不联网）
 * 对外接口：
 *   XY.handwriting.recognize(canvas, hints) -> Promise<{engine, text, raw, confidence}>
 *   XY.handwriting.compare(targetWord, recognizedText) -> {ok, distance, target, got}
 *   XY.handwriting.setRecognizer(fn)  // 插件可整体替换识别引擎：fn(canvas, hints) -> string | {text}
 *   XY.handwriting.getRecognizer() / resetRecognizer()
 *   XY.handwriting.preload()          // 预加载引擎
 *   XY.handwriting.available()        // 引擎脚本是否就绪
 */
(function () {
  const XY = window.XY = window.XY || {};
  let customRecognizer = null;
  let workerPromise = null;
  let worker = null;
  let usingPlainCore = false;
  let progressHandler = null;

  function baseURL(sub) { return new URL(sub, location.href).href; }
  function emit(status, progress) {
    if (typeof progressHandler === 'function') {
      try { progressHandler({ status, progress: progress || 0 }); } catch (e) {}
    }
  }

  // 检测当前 WebView 是否支持 WASM SIMD（不支持则回退到普通核心）
  function simdSupported() {
    try {
      return WebAssembly.validate(new Uint8Array([
        0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0,
        253, 15, 253, 98, 11
      ]));
    } catch (e) { return false; }
  }

  function ensureLib() {
    if (typeof window.Tesseract !== 'undefined' && typeof window.Tesseract.createWorker === 'function') {
      return Promise.resolve(window.Tesseract);
    }
    return new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = 'vendor/ocr/tesseract.min.js';
      s.onload = () => (window.Tesseract ? resolve(window.Tesseract) : reject(new Error('识别引擎脚本加载失败')));
      s.onerror = () => reject(new Error('无法加载本地识别引擎 vendor/ocr/tesseract.min.js'));
      document.head.appendChild(s);
    });
  }

  async function createTessWorker(usePlain) {
    const T = await ensureLib();
    const dir = baseURL('vendor/ocr/');
    const coreFile = usePlain ? 'tesseract-core-lstm.wasm.js' : 'tesseract-core-simd-lstm.wasm.js';
    const w = await T.createWorker('eng', 1, {
      workerPath: dir + 'worker.min.js',
      corePath: dir + coreFile,
      langPath: baseURL('vendor/tessdata'),
      gzip: false, // 读取未压缩的 eng.traineddata（Android 打包会把 .gz 自动解压，统一用未压缩更稳妥）
      cacheMethod: 'none',
      workerBlobURL: false,
      logger: (m) => {
        if (m && m.status) {
          const map = {
            'loading tesseract core': '加载识别核心',
            'initializing tesseract': '初始化引擎',
            'loading language traineddata': '加载英文模型',
            'initializing api': '准备就绪',
            'recognizing text': '正在识别'
          };
          emit(map[m.status] || m.status, m.progress);
        }
      }
    });
    await w.setParameters({
      tessedit_pageseg_mode: '8', // PSM.SINGLE_WORD：整块画布视为一个单词
      tessedit_char_whitelist: 'abcdefghijklmnopqrstuvwxyz'
    });
    return w;
  }

  // 引擎单例：优先 SIMD 核心，失败自动回退普通核心
  function ensureWorker() {
    if (worker) return Promise.resolve(worker);
    if (workerPromise) return workerPromise;
    workerPromise = (async () => {
      emit('准备识别引擎', 0);
      try {
        worker = await createTessWorker(usingPlainCore);
      } catch (e1) {
        if (usingPlainCore) throw e1;
        console.warn('[handwriting] SIMD 核心加载失败，回退普通核心', e1);
        usingPlainCore = true;
        worker = await createTessWorker(true);
      }
      return worker;
    })();
    workerPromise.catch(() => { workerPromise = null; worker = null; });
    return workerPromise;
  }

  // 扫描画布笔迹：按「行」切分（长单词可能被分两行写），每行单独裁切、放大成白底黑字识别图
  function prepareLines(canvas) {
    const w = canvas.width, h = canvas.height;
    if (!w || !h) throw new Error('画布尚未就绪');
    const ctx = canvas.getContext('2d');
    const img = ctx.getImageData(0, 0, w, h).data;
    const rowMin = new Int32Array(h).fill(-1);
    const rowMax = new Int32Array(h).fill(-1);
    let minY = h, maxY = -1;
    for (let y = 0; y < h; y++) {
      const row = y * w * 4;
      for (let x = 0; x < w; x++) {
        if (img[row + x * 4 + 3] > 30) {
          if (rowMin[y] === -1 || x < rowMin[y]) rowMin[y] = x;
          if (x > rowMax[y]) rowMax[y] = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    if (maxY < minY) throw new Error('EMPTY:没有检测到手写笔迹');

    // 1) 连续有笔迹的行 → 原始行带
    const raw = [];
    let cur = null;
    for (let y = minY; y <= maxY; y++) {
      if (rowMin[y] !== -1) {
        if (!cur) cur = { y0: y, y1: y, x0: rowMin[y], x1: rowMax[y] };
        else {
          cur.y1 = y;
          if (rowMin[y] < cur.x0) cur.x0 = rowMin[y];
          if (rowMax[y] > cur.x1) cur.x1 = rowMax[y];
        }
      } else if (cur) { raw.push(cur); cur = null; }
    }
    if (cur) raw.push(cur);

    // 2) 合并距离很近的行带（如 i 的点、引号等小笔画）；真正另起一行的大间隔才拆开
    const bands = [];
    raw.forEach(b => {
      const prev = bands[bands.length - 1];
      if (prev) {
        const gap = b.y0 - prev.y1 - 1;
        const h1 = prev.y1 - prev.y0 + 1, h2 = b.y1 - b.y0 + 1;
        if (gap <= Math.max(8, 0.15 * Math.min(h1, h2))) {
          prev.y1 = b.y1;
          prev.x0 = Math.min(prev.x0, b.x0);
          prev.x1 = Math.max(prev.x1, b.x1);
          return;
        }
      }
      bands.push({ y0: b.y0, y1: b.y1, x0: b.x0, x1: b.x1 });
    });
    const lines = bands.slice(0, 6);

    // 3) 每行裁切放大成白底黑字识别图（字高约 120px，宽度上限 900px，控制耗时）
    return lines.map(b => {
      const bw = b.x1 - b.x0 + 1, bh = b.y1 - b.y0 + 1;
      const pad = 24;
      let scale = 120 / bh;
      scale = Math.min(scale, 3.2);
      if (bw * scale > 900) scale = 900 / bw;
      const dw = Math.max(1, Math.round(bw * scale)), dh = Math.max(1, Math.round(bh * scale));
      const out = document.createElement('canvas');
      out.width = dw + pad * 2;
      out.height = dh + pad * 2;
      const octx = out.getContext('2d');
      octx.fillStyle = '#ffffff';
      octx.fillRect(0, 0, out.width, out.height);
      octx.imageSmoothingEnabled = true;
      octx.imageSmoothingQuality = 'high';
      octx.drawImage(canvas, b.x0, b.y0, bw, bh, pad, pad, dw, dh);
      // 略微加粗笔迹，提升识别率
      octx.globalAlpha = 0.55;
      octx.drawImage(canvas, b.x0, b.y0, bw, bh, pad + 1.4, pad, dw, dh);
      octx.drawImage(canvas, b.x0, b.y0, bw, bh, pad, pad + 1.4, dw, dh);
      octx.globalAlpha = 1;
      return out;
    });
  }

  function normalizeLetters(s) {
    return String(s || '').toLowerCase().replace(/[^a-z]/g, '');
  }
  function levenshtein(a, b) {
    if (a === b) return 0;
    const m = a.length, n = b.length;
    if (!m) return n;
    if (!n) return m;
    let prev = Array.from({ length: n + 1 }, (_, i) => i);
    for (let i = 1; i <= m; i++) {
      const cur = [i];
      for (let j = 1; j <= n; j++) {
        cur[j] = Math.min(cur[j - 1] + 1, prev[j] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      }
      prev = cur;
    }
    return prev[n];
  }
  // 与目标单词比对：必须完全拼写一致（识别出的字母与答案逐字母相同才算对）
  function compare(targetWord, recognized) {
    const target = normalizeLetters(String(targetWord || '').replace(/\(.*?\)/g, ''));
    const got = normalizeLetters(recognized);
    if (!target) return { ok: false, distance: 99, target, got };
    if (!got) return { ok: false, distance: 99, target, got };
    const d = levenshtein(target, got);
    return { ok: d === 0, distance: d, target, got };
  }

  async function tesseractRecognize(canvas) {
    if (!canvas) throw new Error('缺少手写画布');
    const inputs = prepareLines(canvas); // 无笔迹时抛 EMPTY
    const w = await ensureWorker();
    let raw = '', text = '', conf = null;
    for (let i = 0; i < inputs.length; i++) {
      emit(inputs.length > 1 ? '正在识别（第 ' + (i + 1) + '/' + inputs.length + ' 行）' : '正在识别', 0.2 + 0.6 * (i / inputs.length));
      const { data } = await w.recognize(inputs[i]);
      const t = (data && data.text) || '';
      raw += t;
      text += normalizeLetters(t);
      if (i === 0) conf = data && data.confidence;
    }
    emit('识别完成', 1);
    return { engine: 'tesseract-offline', text, raw, confidence: conf, lines: inputs.length };
  }

  const handwriting = {
    defaultMode: 'tesseract-offline',
    setProgressHandler(fn) { progressHandler = fn; },
    simdSupported,
    available() { return typeof window.Tesseract !== 'undefined'; },
    setRecognizer(fn) {
      if (fn != null && typeof fn !== 'function') throw new Error('识别器必须是函数');
      const prev = customRecognizer;
      customRecognizer = fn || null;
      return prev;
    },
    getRecognizer() { return customRecognizer; },
    resetRecognizer() { customRecognizer = null; },
    compare,
    // 默认离线引擎（Tesseract）：插件在自定义识别器里可先预处理画布，再调用它兜底
    defaultRecognize: tesseractRecognize,
    hasCustomRecognizer() { return !!customRecognizer; },

    preload() { return ensureWorker().then(() => true); },

    async recognize(canvas, hints) {
      hints = hints || {};
      // 1) 插件注册的自定义识别器优先
      if (customRecognizer) {
        const res = await customRecognizer(canvas, hints);
        const text = typeof res === 'string' ? res : (res && res.text) || '';
        return { engine: 'plugin', text: normalizeLetters(text), raw: typeof res === 'string' ? res : (res && res.raw) || text };
      }
      // 2) 默认：本地 Tesseract
      return tesseractRecognize(canvas, hints);
    },

    async terminate() {
      if (worker) {
        try { await worker.terminate(); } catch (e) {}
      }
      worker = null; workerPromise = null;
    }
  };
  XY.handwriting = handwriting;
})();
