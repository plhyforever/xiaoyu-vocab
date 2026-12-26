// 示例插件（不随应用内置，可在「插件」页导入本文件试用）
// 作用：包装手写识别器——先把画布放大 1.4 倍再交给内置 Tesseract 离线识别
// 说明：api.handwriting.setRecognizer 注册的识别器会在插件停用/删除时自动还原
XiaoYu.registerPlugin({
  id: 'ocr-upscale',
  name: '手写识别预处理（放大画布）',
  version: '1.0',
  description: '把画布放大 1.4 倍后交给内置离线引擎，细笔画更容易被识别',
  install(api) {
    api.handwriting.setRecognizer(async (canvas, hints) => {
      const c2 = document.createElement('canvas');
      c2.width = Math.round(canvas.width * 1.4);
      c2.height = Math.round(canvas.height * 1.4);
      const g = c2.getContext('2d');
      g.imageSmoothingEnabled = true;
      g.imageSmoothingQuality = 'high';
      g.drawImage(canvas, 0, 0, c2.width, c2.height);
      return api.handwriting.defaultRecognize(c2, hints);
    });
  }
});
