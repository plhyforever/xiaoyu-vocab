/* 背单词提醒（本地通知，全离线）
 * 原生端：@capacitor/local-notifications 每日定时通知（设备本地闹钟，不经过任何服务器）
 * 浏览器预览：退化为页面内到点提示
 * 插件 API：XY.reminders.apply() / test() / getStatus()
 */
(function () {
  const XY = window.XY = window.XY || {};
  const ui = XY.ui;
  const REMINDER_ID = 9001;
  const TEST_ID = 9002;
  const CHANNEL_ID = 'xiaoyu-reminder';
  let webTimer = null;

  function isNative() {
    const cap = window.Capacitor;
    return !!(cap && typeof cap.isNativePlatform === 'function' && cap.isNativePlatform());
  }
  function getPlugin() {
    const cap = window.Capacitor;
    if (!cap) return null;
    try {
      if (cap.Plugins && cap.Plugins.LocalNotifications) return cap.Plugins.LocalNotifications;
      if (typeof cap.registerPlugin === 'function') return cap.registerPlugin('LocalNotifications');
    } catch (e) {}
    return null;
  }
  function parseTime(str) {
    const m = /^(\d{1,2}):(\d{2})$/.exec(String(str || '').trim());
    if (!m) return { hour: 20, minute: 0 };
    return { hour: Math.min(23, Math.max(0, Number(m[1]))), minute: Math.min(59, Math.max(0, Number(m[2]))) };
  }
  function pad2(n) { return String(n).padStart(2, '0'); }

  async function ensurePermission(plugin) {
    try {
      let perm = await plugin.checkPermissions();
      if (!perm || perm.display !== 'granted') perm = await plugin.requestPermissions();
      return !!(perm && perm.display === 'granted');
    } catch (e) {
      console.warn('[reminder] permission', e);
      return false;
    }
  }
  async function ensureChannel(plugin) {
    if (!isNative()) return;
    try {
      await plugin.createChannel({
        id: CHANNEL_ID,
        name: '背单词提醒',
        description: '每日定时提醒你背单词、抽检旧词',
        importance: 4,
        visibility: 1,
        vibration: true,
        lights: true,
        lightColor: '#2F8F83'
      });
    } catch (e) { /* 渠道已存在或平台不支持时忽略 */ }
  }

  function reminderText() {
    const g = Math.max(2, Number(XY.store.getSettings().shakyGraduate) || 5);
    return {
      title: '🐟 小鱼背单词 · 该背单词啦',
      body: '先花 5 分钟过新词，再随机抽检旧词；答错的词会进「不熟单词集」反复练，直到连对 ' + g + ' 次～'
    };
  }

  // 重新按当前设置安排每日提醒（设置变更、应用启动时调用）
  async function apply() {
    const s = XY.store.getSettings();
    if (!isNative()) { setupWebTimer(); return { scheduled: false, reason: 'web' }; }
    const plugin = getPlugin();
    if (!plugin) return { scheduled: false, reason: 'no-plugin' };
    try {
      await plugin.cancel({ notifications: [{ id: REMINDER_ID }] });
    } catch (e) {}
    if (!s.reminderEnabled) return { scheduled: false, reason: 'disabled' };
    try {
      const granted = await ensurePermission(plugin);
      if (!granted) return { scheduled: false, reason: 'denied' };
      await ensureChannel(plugin);
      const { hour, minute } = parseTime(s.reminderTime);
      const txt = reminderText();
      const notification = {
        id: REMINDER_ID,
        title: txt.title,
        body: txt.body,
        schedule: { on: { hour, minute }, allowWhileIdle: true },
        channelId: CHANNEL_ID,
        autoCancel: true,
        extra: { kind: 'daily-reminder' }
      };
      let degraded = false;
      try {
        await plugin.schedule({ notifications: [notification] });
      } catch (e1) {
        // Android 13+ 精确闹钟需单独授权（SCHEDULE_EXACT_ALARM）；未授予时退回普通每日定时，避免提醒完全失效
        console.warn('[reminder] exact alarm failed, fallback to normal schedule', e1);
        degraded = true;
        const fallback = Object.assign({}, notification, { schedule: { on: { hour, minute } } });
        await plugin.schedule({ notifications: [fallback] });
      }
      return { scheduled: true, hour, minute, degraded };
    } catch (e) {
      console.warn('[reminder] schedule failed', e);
      return { scheduled: false, reason: 'error', error: String((e && e.message) || e) };
    }
  }

  // 立即发一条测试通知（延迟 1.5 秒）
  async function test() {
    if (!isNative()) {
      const t = parseTime(XY.store.getSettings().reminderTime);
      ui.toast('浏览器预览不支持系统通知；每日 ' + pad2(t.hour) + ':' + pad2(t.minute) + ' 将在页面内提示', 3200);
      return { ok: false, reason: 'web' };
    }
    const plugin = getPlugin();
    if (!plugin) { ui.toast('当前环境不支持本地通知'); return { ok: false, reason: 'no-plugin' }; }
    try {
      const granted = await ensurePermission(plugin);
      if (!granted) { ui.toast('通知权限未开启，请在系统设置中允许通知'); return { ok: false, reason: 'denied' }; }
      await ensureChannel(plugin);
      const txt = reminderText();
      await plugin.schedule({
        notifications: [{
          id: TEST_ID,
          title: '🐟 小鱼背单词（测试提醒）',
          body: '通知已就绪！每天会按时提醒你背单词～',
          schedule: { at: new Date(Date.now() + 1500) },
          channelId: CHANNEL_ID,
          autoCancel: true
        }]
      });
      ui.toast('测试通知将在 1-2 秒后送达');
      return { ok: true };
    } catch (e) {
      ui.toast('测试通知失败：' + ((e && e.message) || e));
      return { ok: false, reason: 'error' };
    }
  }

  async function getStatus() {
    const s = XY.store.getSettings();
    const plugin = getPlugin();
    const out = { native: isNative(), enabled: !!s.reminderEnabled, time: s.reminderTime, permission: 'unknown', pending: false };
    if (isNative() && plugin) {
      try {
        const perm = await plugin.checkPermissions();
        out.permission = perm && perm.display;
      } catch (e) {}
      try {
        const pending = await plugin.getPending();
        out.pending = !!(pending && pending.notifications && pending.notifications.some(n => n.id === REMINDER_ID));
      } catch (e) {}
    }
    return out;
  }

  // 浏览器预览的页面内提醒
  function setupWebTimer() {
    if (webTimer) clearInterval(webTimer);
    webTimer = setInterval(checkWebReminder, 30000);
    checkWebReminder();
  }
  function checkWebReminder() {
    if (isNative()) return;
    const s = XY.store.getSettings();
    if (!s.reminderEnabled) return;
    const { hour, minute } = parseTime(s.reminderTime);
    const now = new Date();
    const today = ui.todayStr();
    if (now.getHours() * 60 + now.getMinutes() < hour * 60 + minute) return;
    if (XY.store.get('reminderShownDate', '') === today) return;
    XY.store.set('reminderShownDate', today);
    if (XY.srs && XY.srs.todayReviewed() > 0) return; // 今天已经背过就不打扰
    ui.toast('⏰ 该背单词啦！今天的词还没复习哦', 4000);
  }

  async function init() {
    try {
      const s = XY.store.getSettings();
      if (isNative()) {
        if (s.reminderEnabled) {
          // 启动时检查权限并确保每日提醒存在（幂等）
          const plugin = getPlugin();
          if (plugin) {
            try {
              const st = await getStatus();
              if (st.permission === 'granted' && !st.pending) await apply();
              else if (st.permission === 'prompt' || st.permission === 'prompt-with-rationale') await apply();
            } catch (e) { await apply(); }
          }
        }
      } else {
        setupWebTimer();
      }
    } catch (e) { console.warn('[reminder init]', e); }
  }

  XY.reminders = { apply, test, init, getStatus, isNative };
})();
