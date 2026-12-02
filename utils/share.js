// utils/share.js —— 微信原生分享统一入口（转发给朋友 / 分享到朋友圈）
//
// 用法：每个页面 onShow 里调 share.enable()（打开原生「···」菜单的 转发 / 分享到朋友圈），
// 页面自带：
//   onShareAppMessage() { return share.message({ title: '...', path: '/pages/xx/xx', query: 'k=v', imageUrl: '/images/share/xx.png' }); }
//   onShareTimeline()   { return share.timeline({ title: '...', query: 'k=v', imageUrl: '/images/share/xx.png' }); }
//
// 原生按钮和右上角菜单共用页面回调。好友卡片有独立路径，朋友圈打开当前页和 query。
// 动态封面不可用时使用包内图，避免微信截取滚动中的页面。
const DEFAULT_TITLE = '班级工具｜课表 · 作业 · 通知 · 抽签';
const DEFAULT_IMG = '/images/share/default.png';
const TIMELINE_IMAGES = {
  'default.png': '/images/share/timeline/default.png',
  'index.png': '/images/share/timeline/index.png',
  'tt.png': '/images/share/timeline/tt.png',
  'nt.png': '/images/share/timeline/nt.png',
  'hw.png': '/images/share/timeline/hw.png',
  'task.png': '/images/share/timeline/task.png',
  'draw.png': '/images/share/timeline/draw.png',
  'group.png': '/images/share/timeline/group.png',
  'ft.png': '/images/share/timeline/ft.png',
  'fttable.png': '/images/share/timeline/fttable.png',
  'bz.png': '/images/share/timeline/bz.png',
  'roll.png': '/images/share/timeline/roll.png',
  'map.png': '/images/share/timeline/map.png',
};

// query：对象或 'k=v&k2=v2' 字符串 → 带前导 '?' 的串（空返回 ''）
function qs(query) {
  if (!query) return '';
  if (typeof query === 'string') {
    const s = query.trim().replace(/^\?/, '');
    return s ? '?' + s : '';
  }
  const parts = Object.keys(query)
    .filter(function (k) { return query[k] !== null && query[k] !== undefined && query[k] !== ''; })
    .map(function (k) { return k + '=' + encodeURIComponent(query[k]); });
  return parts.length ? '?' + parts.join('&') : '';
}

function sdkAtLeast(major, minor) {
  try {
    const info = wx.getAppBaseInfo ? wx.getAppBaseInfo() : wx.getSystemInfoSync();
    const parts = String(info.SDKVersion || '').split('.').map(Number);
    return parts[0] > major || (parts[0] === major && parts[1] >= minor);
  } catch (e) { return false; }
}

function activePage() {
  try {
    const pages = getCurrentPages();
    return pages && pages[pages.length - 1];
  } catch (e) { return null; }
}

// 微信控制的是当前页。同一页的菜单请求串行处理，桥接成功后才记住状态。
function setMenu(page, visible) {
  page = page || activePage();
  const state = page ? (page._shareMenu || (page._shareMenu = {})) : {};
  state.visible = !!visible;
  function apply() {
    const active = activePage();
    if ((active && page && active !== page) || (page && page._dead) ||
        state.pending || state.applied === state.visible) return;
    const desired = state.visible;
    const method = desired ? wx.showShareMenu : wx.hideShareMenu;
    if (typeof method !== 'function') return;
    state.pending = true;
    function complete(ok) {
      state.pending = false;
      if (ok) state.applied = desired;
      if (state.visible !== desired) apply();
    }
    function request(options, fallback) {
      const fail = () => {
        const foreground = activePage();
        if (fallback && state.visible === desired && (!foreground || foreground === page)) {
          request({ withShareTicket: true }, false);
        } else complete(false);
      };
      try {
        method.call(wx, Object.assign({}, options, { success: () => complete(true), fail }));
      } catch (e) { fail(); }
    }
    request(desired ? { withShareTicket: true, menus: ['shareAppMessage', 'shareTimeline'] } : {}, desired);
  }
  apply();
}

function enable() {
  const page = activePage();
  if (!page || !page._managedShareMenu) setMenu(page, true);
}

function watchExpiry(page, expires, callback) {
  if (page._shareExpiryTimer) clearTimeout(page._shareExpiryTimer);
  page._shareExpiryTimer = null;
  const delay = expires - Date.now();
  if (!callback || !(delay > 0)) return;
  page._shareExpiryTimer = setTimeout(callback, Math.min(delay, 2147483647));
  // 小程序返回数字句柄。Node 测试可在链接有效期结束前退出。
  if (page._shareExpiryTimer && page._shareExpiryTimer.unref) page._shareExpiryTimer.unref();
}

function timelineImage(path) {
  const name = String(path || DEFAULT_IMG).split('/').pop();
  return TIMELINE_IMAGES[name] || TIMELINE_IMAGES['default.png'];
}

// onShareAppMessage 返回值：{ title, path, imageUrl }
function message(cfg) {
  cfg = cfg || {};
  return {
    title: cfg.title || DEFAULT_TITLE,
    path: (cfg.path || '/pages/index/index') + qs(cfg.query),
    imageUrl: cfg.imageUrl || DEFAULT_IMG
  };
}

// onShareTimeline 返回值：{ title, query, imageUrl }（朋友圈打开当前页，不需要 path）
function timeline(cfg) {
  cfg = cfg || {};
  const query = typeof cfg.query === 'string'
    ? cfg.query.trim().replace(/^\?/, '')
    : qs(cfg.query).replace(/^\?/, '');
  return {
    title: cfg.timelineTitle || cfg.title || DEFAULT_TITLE,
    query: query,
    imageUrl: /^\/images\/share\/[a-z]+\.png$/.test(cfg.imageUrl || '')
      ? timelineImage(cfg.imageUrl) : cfg.imageUrl || timelineImage(DEFAULT_IMG)
  };
}

module.exports = { DEFAULT_TITLE, DEFAULT_IMG, qs, sdkAtLeast, enable, setMenu, watchExpiry, timelineImage, message, timeline };
