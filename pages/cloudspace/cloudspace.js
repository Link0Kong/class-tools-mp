// pages/cloudspace/cloudspace.js —— 文件传输 · 临时云空间（2026-11-12 与网页端同步）
//
// 语义：同账号跨设备自动共享同一云空间（无需房间码/链接/配对）；上传/下载/删除/清空；
//       文件自上传完成起保留 72 小时；任意大小，8MiB 分片上传。
// 后端：ECS drop 服务 v2.2（契约 web/drop/CONTRACT.md），API/纯逻辑见 utils/cloudspace.js。
//
// 说明：
//   * 上传来源用 wx.chooseMessageFile（从微信聊天选择文件）；大文件逐片读取（FileSystemManager.readFile
//     的 position/length）→ ArrayBuffer 原始 POST，避免整文件读入内存；
//   * 下载：wx.downloadFile → openDocument（文档）→ 失败则 shareFileMessage（发回聊天）→ 再失败提示；
//   * 后端地址只从 utils/cloud-config.js 的 dropBase 读取（HTTPS，需加入微信后台
//     request + downloadFile 合法域名）；未配置服务地址时不发请求，页面提示「未配置服务地址」。
const identity = require('../../utils/identity.js');
const cloudspace = require('../../utils/cloudspace.js');
const share = require('../../utils/share.js');
const util = require('../../utils/util.js');

const POLL_MS = 5000;

Page({
  data: {
    loading: true,
    err: '',
    files: [],
    ups: [],
    count: 0,
    bytesText: '0 B',
    expired: 0,
    uploading: 0,
    converting: {}
  },

  onLoad: function () {
    this._sessionId = '';
    this._since = 0;
    this._pollTimer = 0;
    this._dead = false;
    this._visible = false;
    this._account = '';
    this._refreshIng = false;
    this._opened = {};
    try { this._opened = JSON.parse(wx.getStorageSync('zq_mp_file_opened_v1') || '{}') || {}; } catch (e) { this._opened = {}; }
  },

  _saveOpened: function () {
    try {
      var keys = Object.keys(this._opened);
      if (keys.length > 500) {
        var trimmed = {};
        keys.slice(-500).forEach(function (k) { trimmed[k] = this._opened[k]; }, this);
        this._opened = trimmed;
      }
      wx.setStorageSync('zq_mp_file_opened_v1', JSON.stringify(this._opened));
    } catch (e) {}
  },

  onShow: function () {
    share.enable();
    this._visible = true;
    const account = identity.sid();
    if (this._account !== account) {
      this._account = account;
      this.resetSession();
    }
    if (!identity.ensure()) return;
    this._dead = false;
    if (!this._sessionId) this.boot();
    else this.refresh(true);
    this.startPoll();
  },

  onHide: function () { this._visible = false; this.stopPoll(); },
  onUnload: function () { this._dead = true; this._visible = false; this.stopPoll(); },
  onPullDownRefresh: function () {
    var that = this;
    this.refresh(true).then(function () { try { wx.stopPullDownRefresh(); } catch (e) {} });
  },

  onShareAppMessage: function () {
    return share.message({
      title: '班级工具｜文件传输 · 临时云空间，同账号跨设备',
      path: '/pages/cloudspace/cloudspace',
      imageUrl: '/images/share/default.png'
    });
  },
  onShareTimeline: function () {
    return share.timeline({
      title: '班级工具｜文件传输 · 临时云空间，文件保留 3 天',
      imageUrl: '/images/share/default.png'
    });
  },

  // ---------------------------------------------------------------- 云空间连接
  resetSession: function () {
    this.stopPoll();
    this._sessionId = '';
    this._since = 0;
    this._refreshIng = false;
    this._refreshAgain = false;
    this.setData({ files: [], ups: [], count: 0, bytesText: '0 B', expired: 0, converting: {} });
  },

  boot: function () {
    var that = this;
    var account = this._account;
    this.setData({ loading: true, err: '' });
    cloudspace.mine().then(function (r) {
      if (that._dead || identity.sid() !== account) return null;
      if (r && !r.ok) {
        that.setData({ loading: false, err: cloudspace.failText(r, '云空间连接失败') });
        return null;
      }
      if (r && r.ok && r.session) return r.session;
      return cloudspace.open().then(function (r2) {
        if (!r2 || !r2.ok || !r2.session) {
          that.setData({ loading: false, err: cloudspace.failText(r2, '云空间连接失败') });
          return null;
        }
        return r2.session;
      });
    }).catch(function () {
      that.setData({ loading: false, err: '云空间服务不可达' });
      return null;
    }).then(function (sess) {
      if (!sess || that._dead || identity.sid() !== account) return;
      that._sessionId = String(sess.id || '');
      that._since = 0;
      that.startPoll();
      that.refresh(true);
    });
  },

  refresh: function (force) {
    var that = this;
    if (!this._sessionId) return Promise.resolve(false);
    if (this._refreshIng) {
      this._refreshAgain = this._refreshAgain || !!force;
      return Promise.resolve(false);
    }
    var session = this._sessionId;
    var account = this._account;
    this._refreshIng = true;
    return cloudspace.state(session, force ? 0 : (this._since || 0), true).then(function (r) {
      if (that._dead || identity.sid() !== account || that._sessionId !== session) return false;
      if (!r || !r.ok) {
        if (r && (r.status === 403 || r.status === 404)) {
          that.resetSession();
          if (that._visible) that.boot();
          return false;
        }
        if (r && r.dropReason === 'token') that.setData({ files: [], count: 0, bytesText: '0 B' });
        that.setData({ loading: false, err: cloudspace.failText(r, '连接中断') });
        that._pollFail = (that._pollFail || 0) + 1;
        return false;
      }
      if (r.session) that._sessionId = String(r.session.id || that._sessionId);
      that._pollFail = 0;
      /* v2.5：文件列表以服务端 files（会话状态）为准；事件只用来触发「收到新文件」刷新提示 */
      var view = cloudspace.respView(r, Date.now());
      var opened = that._opened || {};
      view.files = view.files.map(function (f) {
        var n = {};
        Object.keys(f).forEach(function (k) { n[k] = f[k]; });
        n.opened = !!opened[String(f.id)];
        return n;
      });
      var cur = Number(r.cursor);
      if (isFinite(cur) && cur > (that._since || 0)) that._since = cur;
      that.setData({
        loading: false, err: '',
        files: view.files, count: view.count, bytesText: view.bytesText, expired: view.expired
      });
      that.startPoll();
      return true;
    }).catch(function () {
      if (!that._dead && identity.sid() === account && that._sessionId === session) {
        that._pollFail = (that._pollFail || 0) + 1;
        that.setData({ loading: false, err: '网络不可用，稍后重试' });
      }
      return false;
    }).then(function (ok) {
      if (that._sessionId === session && that._account === account) {
        that._refreshIng = false;
        if (that._refreshAgain && that._visible) {
          that._refreshAgain = false;
          that.refresh(true);
        }
      }
      return ok;
    });
  },

  startPoll: function () {
    var that = this;
    this.stopPoll();
    if (!this._visible) return;
    // 2026-11-30（审计 mp-15）：轮询失败按 5s→10s→20s→30s 退避（请求超时已降到 15s），
    // 成功刷新会重新走这里复位为 5s；页面隐藏/销毁立即停止。
    var schedule = function (ms) {
      that._pollTimer = setTimeout(function tick() {
        that._pollTimer = 0;
        if (that._dead || !that._visible) return;
        that.refresh(false).then(function () {
          if (that._dead || !that._visible || that._pollTimer) return;   // 成功刷新已 restartPoll
          var fails = that._pollFail || 0;
          schedule(fails ? Math.min(30000, POLL_MS * Math.pow(2, Math.min(3, fails))) : POLL_MS);
        });
      }, ms);
    };
    schedule(POLL_MS);
  },
  stopPoll: function () {
    if (this._pollTimer) { clearTimeout(this._pollTimer); this._pollTimer = 0; }
  },

  onRefreshTap: function () {
    if (this._sessionId) this.refresh(true);
    else this.boot();
  },

  retry: function () { this.boot(); },

  // ---------------------------------------------------------------- 上传
  chooseFiles: function () {
    var that = this;
    if (!this._sessionId) {
      util.toast('云空间连接中，请稍后再选');
      return;
    }
    if (!wx.chooseMessageFile) {
      util.toast('当前微信版本不支持选择文件');
      return;
    }
    wx.chooseMessageFile({
      count: 9,
      type: 'all',
      success: function (res) {
        var list = (res && res.tempFiles) || [];
        list.forEach(function (f) { that.uploadOne(f); });
      },
      fail: function () { /* 用户取消 */ }
    });
  },

  uploadOne: function (file) {
    var that = this;
    var name = cloudspace.safeName(file && file.name);
    var size = Number(file && file.size) || 0;
    var path = String((file && file.path) || '');
    if (!size || !path) { util.toast('文件读取失败'); return; }
    var plan = cloudspace.chunkPlan(size);
    var item = {
      id: 'u' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
      name: name, size: size, sizeText: cloudspace.fmtSize(size),
      pct: 0, sent: 0, state: 'init', stateText: '准备上传…'
    };
    this.pushUp(item);
    cloudspace.initUpload(this._sessionId, name, size, file.type || 'application/octet-stream', plan.totalChunks).then(function (r) {
      if (!r || !r.ok) { that.updateUp(item.id, { state: 'err', stateText: (r && r.reason) || '初始化失败' }); return; }
      var uploadId = String(r.uploadId || '');
      var cs = Number(r.chunkSize) || cloudspace.CHUNK;
      var seq = Promise.resolve(true);
      plan.chunks.forEach(function (c) {
        seq = seq.then(function () {
          if (!uploadId) return false;
          that.updateUp(item.id, { state: 'up', stateText: '上传中…', pct: Math.min(99, Math.round((c.start / size) * 100)) });
          return that.readChunk(path, c.start, c.size, cs).then(function (buf) {
            return cloudspace.chunkUpload(uploadId, c.index, buf);
          }).then(function (rr) {
            if (!rr || !rr.ok) throw new Error((rr && rr.reason) || '分片上传失败');
            var pct = Math.min(99, Math.round((c.end / size) * 100));
            that.updateUp(item.id, { sent: c.end, pct: pct, stateText: '上传中…' });
            return true;
          });
        });
      });
      seq.then(function () {
        return cloudspace.finishUpload(that._sessionId, uploadId);
      }).then(function (rr) {
        if (!rr || !rr.ok) throw new Error((rr && rr.reason) || '完成上传失败');
        that.updateUp(item.id, { state: 'done', stateText: '已上传', pct: 100, sent: size });
        util.toast('已上传：' + name);
        that.refresh(true);
      }).catch(function (e) {
        that.updateUp(item.id, { state: 'err', stateText: (e && e.message) || '上传失败' });
      });
    }).catch(function () {
      that.updateUp(item.id, { state: 'err', stateText: '网络不可用' });
    });
  },

  // 逐片读取：position/length（不把整个大文件读进内存）
  readChunk: function (path, start, len, cs) {
    return new Promise(function (resolve, reject) {
      try {
        wx.getFileSystemManager().readFile({
          filePath: path,
          position: start,
          length: len,
          success: function (r) { resolve(r.data); },
          fail: function () { reject(new Error('读取文件失败')); }
        });
      } catch (e) { reject(new Error('读取文件失败')); }
    });
  },

  pushUp: function (item) {
    var ups = this.data.ups.concat([item]);
    this.setData({ ups: ups, uploading: ups.length });
  },
  updateUp: function (id, patch) {
    var ups = this.data.ups.map(function (u) {
      if (u.id !== id) return u;
      var n = {};
      Object.keys(u).forEach(function (k) { n[k] = u[k]; });
      Object.keys(patch || {}).forEach(function (k) { n[k] = patch[k]; });
      return n;
    });
    var uploading = ups.filter(function (u) { return u.state === 'up' || u.state === 'init'; }).length;
    this.setData({ ups: ups, uploading: uploading });
  },

  // ---------------------------------------------------------------- 下载 / 删除 / 清空
  conversionAction: function (e) {
    const id = String(e.currentTarget.dataset.id || '');
    const file = this.data.files.find(function (row) { return row.id === id; });
    if (!file || !file.conversionAction || this.data.converting[id]) return;
    const session = this._sessionId;
    const account = this._account;
    const act = () => {
      if (identity.sid() !== account || this._sessionId !== session
          || !this.data.files.some(function (row) { return row.id === id; })
          || this.data.converting[id]) return;
      if (file.conversion && file.conversion.status === 'ready') {
        wx.navigateTo({ url: '/pages/ppt/pptdl/pptdl?fileId=' + encodeURIComponent(id) +
          '&sessionId=' + encodeURIComponent(session) });
        return;
      }
      const retry = file.conversion && file.conversion.status === 'failed' ? file.conversion.attempt : null;
      this.setData({ converting: Object.assign({}, this.data.converting, { [id]: true }) });
      cloudspace.submitConversion(session, id, retry).then((r) => {
        if (this._dead || identity.sid() !== account || this._sessionId !== session) return;
        if (!r.ok) util.toast(cloudspace.failText(r, '提交转换失败'));
        this.refresh(true).then(() => {
          if (!this._dead && identity.sid() === account && this._sessionId === session) {
            const converting = Object.assign({}, this.data.converting);
            delete converting[id];
            this.setData({ converting: converting });
          }
        });
      });
    };
    if (e.currentTarget.dataset.more && typeof wx.showActionSheet === 'function') {
      wx.showActionSheet({ itemList: [file.conversionAction], success: act });
    } else act();
  },

  download: function (e) {
    var id = String((e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.id) || '');
    var f = null;
    this.data.files.forEach(function (x) { if (String(x.id) === id) f = x; });
    if (!f || !f.url) { util.toast('文件不存在或已过期'); return; }
    var that = this;
    wx.showLoading({ title: '下载中…', mask: true });
    wx.downloadFile({
      url: f.url,
      success: function (res) {
        try { wx.hideLoading(); } catch (e2) {}
        if (!res || res.statusCode !== 200) { util.toast('下载失败'); return; }
        that._opened[String(f.id)] = Date.now();
        that._saveOpened();
        that.setData({ files: that.data.files.map(function (x) {
          if (String(x.id) !== String(f.id)) return x;
          var n = {}; Object.keys(x).forEach(function (k) { n[k] = x[k]; }); n.opened = true; return n;
        }) });
        that.openDownloaded(res.tempFilePath, f);
      },
      fail: function () {
        try { wx.hideLoading(); } catch (e2) {}
        util.toast('下载失败，请检查网络或域名配置');
      }
    });
  },

  openDownloaded: function (filePath, f) {
    var that = this;
    var isImage = f && f.mime && f.mime.indexOf('image/') === 0;
    if (isImage) {
      wx.previewImage({
        urls: [f.url],
        fail: function () { that.shareDownloaded(filePath, f); }
      });
      return;
    }
    if (wx.openDocument) {
      wx.openDocument({
        filePath: filePath,
        showMenu: true,
        fail: function () { that.shareDownloaded(filePath, f); }
      });
      return;
    }
    this.shareDownloaded(filePath, f);
  },

  shareDownloaded: function (filePath, f) {
    var that = this;
    if (wx.shareFileMessage) {
      wx.shareFileMessage({
        filePath: filePath,
        fileName: (f && f.name) || '文件',
        success: function () {},
        fail: function () {
          util.toast('已下载：' + ((f && f.name) || '文件'));
        }
      });
      return;
    }
    util.toast('已下载：' + ((f && f.name) || '文件'));
  },

  del: function (e) {
    var that = this;
    var id = String((e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.id) || '');
    if (!id || !this._sessionId) return;
    wx.showModal({
      title: '删除文件',
      content: '删除后不可恢复，确定删除这个文件？',
      success: function (r) {
        if (!r || !r.confirm) return;
        cloudspace.deleteFile(id, that._sessionId).then(function (rr) {
          if (!rr || !rr.ok) { util.toast(cloudspace.failText(rr, '删除失败')); that.refresh(true); return; }
          if (rr.deleted === false) { util.toast('该文件已不存在（可能已过期或在其他端删除）'); that.refresh(true); return; }
          util.toast('已删除');
          that.refresh(true);
        }).catch(function () { util.toast('网络不可用'); });
      }
    });
  },

  clearSpace: function () {
    var that = this;
    if (!this._sessionId) return;
    wx.showModal({
      title: '清空云空间',
      content: '将立即删除全部文件，且不可恢复。确定清空？',
      success: function (r) {
        if (!r || !r.confirm) return;
        cloudspace.closeSpace(that._sessionId).then(function (rr) {
          if (!rr || rr.ok === false) {
            /* 删除失败：不假装已清空（以前无论如何都提示「已清空」，文件其实还在） */
            util.toast(cloudspace.failText(rr, '清空失败'));
            that.refresh(true);
            return;
          }
          that.resetSession();
          util.toast('云空间已清空');
          that.boot();
        }).catch(function () { util.toast('网络不可用，清空未完成'); });
      }
    });
  }
});
