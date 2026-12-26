// 示例插件（不随应用内置，可在「插件」页导入本文件试用）
// 作用：演示替换全局记忆调度算法——在默认艾宾浩斯基础上加“宽限期”：
//       连续两次「模糊」后的间隔至少为 2 天，连续「认识」超过 5 次后间隔额外 ×1.5
XiaoYu.registerPlugin({
  id: 'scheduler-boost',
  name: '记忆算法增强（长期间隔加成）',
  version: '1.0',
  description: '在默认艾宾浩斯基础上，对高熟练度单词额外拉长下次复习间隔',
  install(api) {
    api.srs.setScheduler((rec, rating, settings, def) => {
      const next = def(rec, rating, settings);
      if (rating === 'known' && next.stage >= 5) {
        const extra = Math.min(60, Math.ceil((next.stage - 4) * 1.5));
        const d = new Date();
        d.setDate(d.getDate() + extra);
        const y = d.getFullYear();
        next.due = y + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
      }
      if (rating === 'fuzzy' && next.stage > 0) next.stage = Math.max(0, next.stage - 1);
      return next;
    });
  }
});
