'use strict';

const { ID, PAGE } = require('../../utils/resultshare.js');
const identity = require('../../utils/identity.js');
const cloud = require('../../utils/cloud.js');
const share = require('../../utils/share.js');
const sharecard = require('../../utils/sharecard.js');
const shareflow = require('../../utils/shareflow.js');
const util = require('../../utils/util.js');

Page({
  data: { state: 'loading', error: '', result: null, canVerify: false, copied: false, shareReady: false },
  onLoad(options) { this._id = String((options || {}).rs || ''); },
  onShow() {
    this._shareHidden = false;
    this._syncShare();
    if (!this._canShare()) this.load();
  },
  onReady() {
    this._shareCanvasReady = true;
    this._paintShareCover();
  },
  onHide() {
    this._shareHidden = true;
    share.watchExpiry(this);
  },
  onUnload() {
    this._dead = true;
    share.watchExpiry(this);
  },
  _canShare() {
    return this.data.state === 'data' && this.data.result && ID.test(this._id) &&
      this._revision === identity.revision() && this._expiry > Date.now();
  },
  _syncShare() {
    if (this._dead || this._shareHidden) return;
    const ready = !!this._canShare();
    this.setData({ shareReady: ready });
    share.setMenu(this, ready);
    share.watchExpiry(this, ready && this._expiry, () => this._syncShare());
  },
  _paintShareCover() {
    const cover = this._cover;
    if (!this._shareCanvasReady || !cover || cover.rendered) return;
    cover.rendered = true;
    const needed = () => !this._dead && this._cover === cover && !!this._canShare();
    shareflow.renderCard(this, 'shareCanvas', cover.view, false, needed).then(path => { cover.friend = path; });
    shareflow.renderCard(this, 'shareCanvas', cover.view, true, needed).then(path => { cover.square = path; });
  },
  verify() {
    if (!ID.test(this._id)) return;
    if (identity.has()) identity.clear();
    wx.reLaunch({ url: '/pages/identity/identity?resultShare=' + this._id });
  },
  load() {
    if (this._loading) return;
    if (!ID.test(this._id)) {
      this.setData({ state: 'error', error: '分享入口无效' });
      return;
    }
    if (!identity.has()) { this.verify(); return; }
    this._loading = true;
    this._cover = null;
    this.setData({ state: 'loading', result: null, canVerify: false, copied: false, shareReady: false });
    this._syncShare();
    const revision = identity.revision();
    cloud.resultShareGet(this._id).then(response => {
      if (this._dead || revision !== identity.revision()) return;
      const data = response && response.data || {};
      if (data.ok && data.snapshot) {
        this._revision = identity.revision();
        this._expiry = Date.parse(data.expiresAt);
        this._cover = { view: sharecard.buildResultView(data.snapshot) };
        this.setData({ state: 'data', result: data.snapshot }, () => {
          this._syncShare();
          this._paintShareCover();
        });
        return;
      }
      if (response.error === 'http401') { this.verify(); return; }
      const code = data.error || response.error;
      const denied = ['forbidden', 'http403'].includes(code);
      const errors = { missing: '分享内容不存在', expired: '分享内容已过期' };
      this.setData({ state: 'error', canVerify: denied, error: denied ? '当前身份无法查看此内容' : errors[code] || '暂时无法读取分享内容' });
    }).catch(() => {
      if (!this._dead && revision === identity.revision()) {
        this.setData({ state: 'error', error: '暂时无法读取分享内容' });
      }
    }).finally(() => { this._loading = false; });
  },
  copyTask() {
    const result = this.data.result;
    if (this.data.copied || !result || !Array.isArray(result.taskSteps) || this._revision !== identity.revision()) return;
    const task = require('../../utils/task.js');
    const item = task.upsert(task.emptyItem({
      title: result.title, steps: result.taskSteps.map(text => ({ text, done: false, note: '' }))
    }));
    if (!item) { util.toast('无法保存任务'); return; }
    this.setData({ copied: true });
    util.toast('已保存为我的任务');
  },
  openProof() {
    const proof = this.data.result && this.data.result.proof;
    if (proof) wx.navigateTo({ url: '/pages/drawrec/drawrec?id=' + encodeURIComponent(proof) });
  },
  onShareAppMessage() {
    if (!this._canShare()) return;
    const cover = this._cover;
    return share.message({
      path: PAGE, query: { rs: this._id }, title: this.data.result.title,
      imageUrl: cover && (cover.friend || sharecard.fallback(cover.view))
    });
  },
  onShareTimeline() {
    if (!this._canShare()) return;
    const cover = this._cover;
    return share.timeline({
      query: { rs: this._id }, title: this.data.result.title,
      imageUrl: cover && (cover.square || share.timelineImage(sharecard.fallback(cover.view)))
    });
  }
});

