'use strict';
const canvas = require('./canvas.js');
const sharecard = require('./sharecard.js');
const util = require('./util.js');
const resultshare = require('./resultshare.js');
const share = require('./share.js');
const identity = require('./identity.js');

// 图片分享：优先调起微信原生「发送给朋友 / 保存到相册」；旧基础库/低版本降级保存相册。
function showImage(path, entrancePath) {
  path = String(path || '');
  if (!path) { util.toast('预览图还没生成，请稍候'); return; }
  if (path.indexOf('/images/') === 0) { util.toast('预览图生成失败，请稍后重试'); return; }
  if (typeof wx.showShareImageMenu === 'function' && share.sdkAtLeast(2, 14)) {
    const options = share.sdkAtLeast(3, 2) ? { needShowEntrance: !!entrancePath } : {};
    if (options.needShowEntrance) options.entrancePath = entrancePath;
    wx.showShareImageMenu({
      path, ...options,
      fail: function (err) {
        const msg = String((err && err.errMsg) || '');
        if (/cancel/i.test(msg)) return;
        previewImage(path);
      }
    });
    return;
  }
  previewImage(path);
}

function previewImage(path) {
  if (typeof wx.previewImage === 'function') wx.previewImage({ urls: [path], current: path });
  else util.toast('当前微信无法发送图片，可保存后发送');
}

function saveImage(path) {
  wx.saveImageToPhotosAlbum({
    filePath: path,
    success: function () { util.toast('已保存到相册'); },
    fail: function (err) {
      const msg = String((err && err.errMsg) || '');
      if (/cancel/i.test(msg)) return;
      if (/auth|denied|deny/i.test(msg)) {
        wx.showModal({
          title: '需要相册权限',
          content: '请在设置中允许「保存到相册」后再分享图片。',
          confirmText: '去设置',
          success: function (r) { if (r && r.confirm && wx.openSetting) wx.openSetting(); }
        });
        return;
      }
      util.toast('图片保存失败');
    }
  });
}

function finishLater(fn, ms) {
  return new Promise(function (resolve) {
    let done = false;
    const timer = setTimeout(function () { if (!done) { done = true; resolve(null); } }, ms);
    try {
      fn(function (p) {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve(p || null);
      }, () => !done);
    } catch (e) { if (!done) { done = true; clearTimeout(timer); resolve(null); } }
  });
}

// 小程序同一页面并行导出多张 canvas 时，部分基础库/开发者工具会只成功一张；
// 所有 canvas 导出在这里串行排队，避免卡片封面与长图互相干扰。
let canvasChain = Promise.resolve();
function enqueue(fn) {
  const run = function () { return fn(); };
  const p = canvasChain.then(run, run);
  canvasChain = p.then(function () {}, function () {});
  return p;
}

function renderCard(page, canvasId, view, square, needed) {
  return enqueue(function () {
    if (needed && !needed()) return null;
    return finishLater(function (done) {
      sharecard.render(page, canvasId || 'shareCanvas', view, square).then(done).catch(function () { done(null); });
    }, 3000);
  });
}

function renderPoster(page, selector, opt, needed) {
  return enqueue(function () {
    if (needed && !needed()) return null;
    return finishLater(function (done, active) {
      let sel = String(selector || '#card');
      if (sel.charAt(0) !== '#' && sel.charAt(0) !== '.') sel = '#' + sel;
      const stillNeeded = () => active() && (!needed || needed());
      const job = typeof opt === 'function'
        ? canvas.exportDrawing(page, sel, opt, stillNeeded)
        : canvas.exportCard(page, sel, opt, stillNeeded);
      job.then(done, () => done(null));
    }, 8000);
  });
}

function setResult(page, entry, field, value) {
  if (page._dead || page._shareEntry !== entry) return;
  entry.data[field] = value || '';
  entry.data[field === 'sharePoster' ? 'sharePosterPending' : 'shareCardPending'] = false;
  page.setData(entry.data);
  if (field === 'shareImg') {
    if (entry.snapshot) resultshare.refresh(page, entry);
    if (entry.opts.onCover) entry.opts.onCover();
  }
}

function prepare(page, opts, show) {
  if (!opts || page._dead || (!opts.view && !opts.posterOpt && !opts.cardDraw)) return null;
  let entry = page._shareEntry;
  if (!entry || (opts.key ? entry.opts.key !== opts.key : entry.opts !== opts)) {
    entry = { opts, jobs: {}, data: {
      shareTitle: opts.title || '班级动态', shareImg: '', sharePoster: '',
      sharePosterPending: false, shareCardPending: false, shareHasPoster: !!opts.posterOpt,
      shareFallback: opts.fallback || sharecard.fallback(opts.view)
    } };
    page._shareEntry = entry;
    if (opts.result) {
      entry.snapshot = opts.result;
      entry.revision = identity.revision();
    }
    if (entry.snapshot) resultshare.refresh(page, entry);
  }
  const needed = () => !page._dead && page._shareEntry === entry;
  function run(field, pending, render) {
    if (entry.data[field] || entry.jobs[field]) return;
    entry.data[pending] = true;
    entry.jobs[field] = render().then(path => {
      delete entry.jobs[field];
      setResult(page, entry, field, path);
      return path;
    });
  }
  run('shareImg', 'shareCardPending', () => opts.cardDraw
    ? renderPoster(page, opts.cardCanvas || 'shareCanvas', opts.cardDraw, needed)
    : renderCard(page, opts.cardCanvas, opts.view, false, needed));
  if (show && opts.posterOpt) {
    run('sharePoster', 'sharePosterPending', () => renderPoster(page, opts.posterCanvas || 'card', opts.posterOpt, needed));
  }
  page.setData(Object.assign({}, entry.data, show ? { shareSheet: true } : {}));
  if (entry.snapshot) {
    if (show) resultshare.prepare(page, entry);
    if (!entry.timeline && !entry.jobs.timeline) {
      entry.jobs.timeline = renderCard(page, opts.cardCanvas, opts.view, true, needed).then(path => {
        delete entry.jobs.timeline;
        entry.timeline = path;
      });
    }
  }
  return entry;
}

function resultOptions(opts) {
  if (!opts) return null;
  const result = resultshare.from(opts);
  const key = JSON.stringify([identity.revision(), sharecard.signature(opts.view), Object.assign({}, result, { foot: '', rec: '' })]);
  return Object.assign({}, opts, { result, key });
}

function open(page, opts) {
  if (page && page.data.shareSheet && (!opts || !opts.key)) return;
  return prepare(page, page && page.shareResult ? resultOptions(opts) : opts, true);
}

function close(page) {
  if (page._shareEntry && !page._shareEntry.opts.key) {
    invalidate(page);
    return;
  }
  page.setData({ shareSheet: false });
  if (page.refreshShareMenu) page.refreshShareMenu();
}

function invalidate(page) {
  page._shareEntry = null;
  page.setData({ shareImg: '', sharePoster: '', shareFallback: '', shareSheet: false });
  if (page._managedShareMenu) resultshare.refresh(page, null);
}

function retry(page) {
  if (page._shareEntry) prepare(page, page._shareEntry.opts, true);
}

function fullImage(page) {
  return page.data.shareHasPoster ? page.data.sharePoster : page.data.shareImg;
}

function shareImage(page, entrancePath) {
  const path = fullImage(page);
  if (path) showImage(path, entrancePath || resultshare.path(page._shareEntry));
  else retry(page);
}

// 给 Page 注入分享弹层需要的 data 与三个方法；页面只需实现 _shareOpenOpts()。
function install(def) {
  def = def || {};
  def.data = Object.assign({
    shareSheet: false,
    shareImg: '',
    sharePoster: '',
    shareTitle: '',
  }, def.data || {});
  if (def.shareResult) {
    const load = def.onLoad, show = def.onShow, hide = def.onHide;
    function currentEntry(page) {
      const entry = page._shareEntry;
      if (!entry || page._sharingRedirect) return null;
      if (entry.revision !== identity.revision()) { invalidate(page); return null; }
      if (page.data.shareSheet) return entry;
      const opts = resultOptions(page._shareOpenOpts(true));
      if (opts && entry.opts.key === opts.key) return entry;
      invalidate(page);
      return null;
    }
    def.onLoad = function (options) {
      this._managedShareMenu = true;
      share.setMenu(this, false);
      if (options && options.rs !== undefined) {
        this._sharingRedirect = true;
        wx.redirectTo({ url: resultshare.PAGE + '?rs=' + encodeURIComponent(String(options.rs).slice(0, 32)) });
        return;
      }
      if (load) load.apply(this, arguments);
    };
    def.onShow = function () {
      this._managedShareMenu = true;
      this._shareHidden = false;
      if (this._sharingRedirect) return;
      if (show) show.apply(this, arguments);
      resultshare.refresh(this, currentEntry(this));
    };
    def.onHide = function () {
      this._shareHidden = true;
      share.watchExpiry(this);
      if (!this._sharingRedirect && hide) hide.apply(this, arguments);
    };
    def.onShareAppMessage = function () { return resultshare.message(currentEntry(this)); };
    def.onShareTimeline = function () { return resultshare.timeline(currentEntry(this)); };
    def.refreshShareMenu = function () { resultshare.refresh(this, currentEntry(this)); };
  }
  const unload = def.onUnload;
  def.onUnload = function () {
    if (!this._sharingRedirect && unload) unload.apply(this, arguments);
    this._dead = true;
    share.watchExpiry(this);
    this._shareEntry = null;
  };
  if (!def.retryShare) def.retryShare = function () { retry(this); };
  def.saveShare = function () {
    const path = fullImage(this);
    if (path) saveImage(path);
  };
  if (typeof def._shareOpenOpts !== 'function') def._shareOpenOpts = function () { return {}; };
  if (typeof def.openShare !== 'function') def.openShare = function () { open(this, this._shareOpenOpts()); };
  if (typeof def.closeShare !== 'function') def.closeShare = function () { close(this); };
  if (typeof def.shareImage !== 'function') def.shareImage = function () { shareImage(this); };
  return def;
}

module.exports = {
  open: open, prepare, invalidate, retry,
  close: close,
  showImage: showImage,
  saveImage: saveImage,
  renderCard: renderCard,
  renderPoster: renderPoster,
  shareImage: shareImage,
  install: install
};
